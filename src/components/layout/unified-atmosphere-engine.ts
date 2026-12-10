import { CONVECTION_ATMOSPHERE, convectionAtmosphereY } from '../../convection/atmosphere';
import { cycloneRail } from '../../cyclone/atmosphere';
import { TRADEWIND_ATMOSPHERE, tradewindAtmosphereY } from '../../tradewind/atmosphere';
import { TIDE_ATMOSPHERE, tideAtmosphereY } from '../../tide/atmosphere';

export type AtmosphereScene = 'console' | 'monsoon' | 'convection' | 'cyclone' | 'tradewind' | 'tide';
export type MorphOptions = {
  scene?: AtmosphereScene;
  durationMs?: number;
  braking?: number;
  intensity?: number;
  lineOpacity?: number;
  convectionRegion?: { left: number; width: number };
  showCorrespondence?: boolean;
  reading?: boolean;
  impact?: number;
  isFrozen?: () => boolean;
};
export type MorphSnapshot = {
  scene: AtmosphereScene;
  shape: number;
  convection: number;
  tradewind: number;
  tide: number;
  morphing: boolean;
  signals: number;
  phase: number;
  transitionSpeed: number;
  impactPulse: number;
  boostedWaveSpeed: number;
};
export type MorphHandle = {
  setScene(scene: AtmosphereScene): void;
  setOptions(options: Partial<MorphOptions>): void;
  snapshot(): MorphSnapshot;
  destroy(): void;
};

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (value: number) => { const t = clamp(value); return t * t * (3 - 2 * t); };

function inverseBrake(u: number, strength: number): number {
  const t = clamp(u), k = clamp(strength, 0.15, 5.5), power = 1.4;
  return 1 - Math.pow((1 - t) / (1 + k * t), power);
}
function inverseBrakeVelocity(u: number, strength: number): number {
  const t = clamp(u), k = clamp(strength, 0.15, 5.5), power = 1.4;
  return Math.pow((1 - t) / (1 + k * t), power - 1) / (1 + k * t) ** 2;
}

const N = 14;
const WAVE_NORMAL = 10;
const TRAIL_NORMAL = 0.083 * 4;
const CONSOLE_TRAIL = 0.205;
const ENTRY_WAVE_BOOST = 2000;
type Shock = { age: number; duration: number; direction: number };
type Point = { x: number; y: number };
type Signal = { route: number; head: number; span: number; intensity: number };

function monsoonPoint(route: number, t: number, width: number, height: number, phase: number): Point {
  return { x: t * width, y: height * (0.06 + route * 0.075 + Math.sin(t * 5.4 + route * 0.42 + phase) * 0.065 - t * 0.08) };
}

const anchors = [0, 0.13, 0.24, 0.38, 0.62, 0.76, 0.87, 1];
const guideProfile = [0, 0, 0.24, 1, 1, 0.24, 0, 0];
function guideLevels(route: number): number[] {
  const level = 0.06 + route * 0.88 / (N - 1);
  return guideProfile.map(value => (0.5 - level) * 0.22 * value);
}
const GUIDE_LEVELS = Array.from({ length: N }, (_, route) => guideLevels(route));
function offsetLinear(t: number, levels: number[]): number {
  t = clamp(t);
  for (let i = 1; i < anchors.length; i++) if (t <= anchors[i]) {
    const u = (t - anchors[i - 1]) / (anchors[i] - anchors[i - 1]);
    return lerp(levels[i - 1], levels[i], u);
  }
  return levels[levels.length - 1];
}
function consolePoint(route: number, t: number, width: number, height: number): Point {
  const values = GUIDE_LEVELS[route];
  const d = 0.009;
  const bend = (offsetLinear(t - d, values) + 2 * offsetLinear(t, values) + offsetLinear(t + d, values)) / 4;
  return { x: t * width, y: height * (0.06 + route * 0.88 / (N - 1) + bend) };
}

export function mountUnifiedAtmosphere(canvas: HTMLCanvasElement, input: MorphOptions = {}): MorphHandle {
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) throw Error('Canvas 2D unavailable');
  const c = ctx;
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  let settings: Required<MorphOptions> = {
    scene: 'console', durationMs: 1050, braking: 2.3, intensity: 1, lineOpacity: 1, impact: 1.1, showCorrespondence: false,
    reading: false, convectionRegion: { left: 0, width: 1 }, ...input,
    isFrozen: input.isFrozen ?? (() => false),
  };
  let target = settings.scene === 'monsoon' ? 1 : 0;
  let shape = target, from = shape, morphAge = 0;
  let convection = settings.scene === 'convection' ? 1 : 0;
  let fromConvection = convection, targetConvection = convection;
  let cyclone = settings.scene === 'cyclone' ? 1 : 0;
  let cycloneTravelSeconds = 0;
  const cycloneRails = Array.from({ length: N }, (_, route) => cycloneRail(route, 0));
  let fromCyclone = cyclone, targetCyclone = cyclone;
  let tradewind = settings.scene === 'tradewind' ? 1 : 0;
  let fromTradewind = tradewind, targetTradewind = tradewind;
  let tide = settings.scene === 'tide' ? 1 : 0;
  let fromTide = tide, targetTide = tide;
  let readingScale = settings.reading ? 0.62 : 1;
  let region = { ...settings.convectionRegion };
  const morphing = () =>
    target !== shape || targetConvection !== convection || targetCyclone !== cyclone
    || targetTradewind !== tradewind || targetTide !== tide;

  let width = 1, height = 1, dpr = 1, frame = 0, prior = 0, disposed = false, simulatedMs = 0, ambientMs = 0;
  let lastDraw = 0;
  const shocks: Shock[] = [];
  let currentWaveSpeed = WAVE_NORMAL;
  const signals: Signal[] = [
    { route: 1, head: 0.46, span: 0.25, intensity: 1 },
    { route: 4, head: 0.80, span: 0.29, intensity: 0.87 },
    { route: 7, head: 0.28, span: 0.26, intensity: 0.95 },
    { route: 10, head: 0.12, span: 0.31, intensity: 0.9 },
    { route: 12, head: 0.65, span: 0.26, intensity: 0.8 },
  ];
  const entryScenes: AtmosphereScene[] = ['console', 'monsoon', 'convection', 'cyclone', 'tradewind', 'tide'];
  const rand = (a: number, b: number) => a + Math.random() * (b - a);

  function resize() {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(1, rect.width || innerWidth);
    height = Math.max(1, rect.height || innerHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    render();
  }
  function shockEnvelope(shock: Shock): number {
    const u = clamp(shock.age / shock.duration);
    return (1 - Math.exp(-u / 0.042)) * Math.exp(-u / 0.44) * Math.pow(1 - u, 0.70);
  }
  function overallPulse(): number {
    return Math.min(1.8, shocks.reduce((v, s) => v + shockEnvelope(s), 0));
  }
  function shockShift(t: number): number {
    if (settings.impact <= 0.001) return 0;
    let y = 0;
    let totalEnvelope = 0;
    for (const s of shocks) {
      const u = clamp(s.age / s.duration);
      const envelope = shockEnvelope(s);
      totalEnvelope += envelope;
      const advance = (1 - Math.exp(-u * 8.0)) * 0.78;
      y += s.direction * 0.205 * height * settings.impact * envelope *
        Math.sin(t * 4.9 - s.direction * advance * 5.2 + 0.35);
    }
    return y / Math.max(1, totalEnvelope);
  }
  function point(route: number, t: number): Point {
    const phase = simulatedMs * 0.00001;
    const a = consolePoint(route, t, width, height);
    const b = monsoonPoint(route, t, width, height, phase);
    const baseWeight = 1 - shape - convection - cyclone - tradewind - tide;
    const railY = a.y * baseWeight
      + b.y * shape
      + height * convectionAtmosphereY(route, (t - region.left) / region.width) * convection
      + height * tradewindAtmosphereY(route, t, phase) * tradewind
      + height * tideAtmosphereY(route, t, phase) * tide
      + shockShift(t);
    if (cyclone === 0) return { x: t * width, y: railY };
    return { x: t * width, y: railY + cyclone * height * cycloneRails[route].y(t) };
  }
  function routePath(route: number) {
    c.beginPath();
    for (let i = 0; i <= 86; i++) {
      const p = point(route, i / 86);
      if (i === 0) c.moveTo(p.x, p.y); else c.lineTo(p.x, p.y);
    }
  }
  function railHighlight(route: number, head: number, strength: number, span: number) {
    if (strength <= 0.002) return;
    const start = head - span, end = head + span;
    const gradient = c.createLinearGradient(width * start, 0, width * end, 0);
    gradient.addColorStop(0, 'rgba(202,232,249,0)');
    gradient.addColorStop(0.65, `rgba(202,232,249,${(0.52 * strength).toFixed(4)})`);
    gradient.addColorStop(1, 'rgba(202,232,249,0)');
    c.beginPath();
    for (let i = 0; i <= 36; i++) {
      const p = point(route, lerp(start, end, i / 36));
      if (i === 0) c.moveTo(p.x, p.y); else c.lineTo(p.x, p.y);
    }
    c.strokeStyle = gradient; c.lineWidth = 5.2; c.globalAlpha = 0.14; c.stroke();
    c.lineWidth = 1.5; c.globalAlpha = 1; c.stroke();
  }
  function render() {
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, width, height);
    c.lineCap = 'round'; c.lineJoin = 'round';
    const intensity = clamp(settings.intensity, 0.4, 1.8) * readingScale;
    const reduced = media.matches;
    const pulse = overallPulse() * settings.impact;
    for (let route = 0; route < N; route++) {
      const shearAlpha = (route === 6 || route === 7 ? 0.16 : route % 3 === 0 ? 0.15 : 0.115) * CONVECTION_ATMOSPHERE.intensity;
      const tradewindAlpha = (route >= 4 && route <= 9 ? 0.215 : 0.165) * TRADEWIND_ATMOSPHERE.intensity;
      const tideAlpha = (0.11 + (route / (N - 1)) * 0.15) * TIDE_ATMOSPHERE.intensity;
      const rail = cycloneRails[route];
      const material = 0.205
        + (shearAlpha - 0.205) * convection
        + (0.32 * rail.fade - 0.205) * cyclone
        + (tradewindAlpha - 0.205) * tradewind
        + (tideAlpha - 0.205) * tide;
      const alpha = material * intensity * (1 + 0.85 * pulse) * clamp(settings.lineOpacity, 0, 2);
      c.lineWidth = (0.7 + 0.28 * cyclone + 0.08 * tide) * (1 + 0.28 * pulse);
      c.strokeStyle = `rgba(157,188,209,${clamp(alpha).toFixed(4)})`;
      routePath(route); c.stroke();
    }
    if (reduced) return;
    for (let i = 0; i < signals.length; i++) {
      const s = signals[i];
      const activeExtra = shape + 0.85 * tradewind + 0.45 * tide;
      const presence = i < 3 ? 1 - cyclone : clamp(activeExtra);
      if (presence <= 0.001) continue;
      const start = s.head - s.span;
      for (let k = 0; k < 34; k++) {
        const t0 = clamp(start + s.span * k / 34);
        const t1 = clamp(start + s.span * (k + 1) / 34);
        if (t1 <= 0 || t0 >= 1 || t1 <= t0) continue;
        const progress = (k + 0.5) / 34;
        const envelope = Math.pow(Math.sin(Math.PI * progress), 1.25) * (0.52 + 0.48 * progress);
        const entry = smooth((s.head + 0.12) / 0.25);
        const exit = smooth((1.34 - s.head) / 0.25);
        const alpha = envelope * entry * exit * presence * intensity * s.intensity * (1 + 0.78 * pulse) *
          lerp(1, CONVECTION_ATMOSPHERE.intensity, convection);
        if (alpha < 0.001) continue;
        const p = point(s.route, t0), q = point(s.route, t1);
        c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(q.x, q.y);
        c.lineWidth = 1.05 + 0.55 * pulse;
        c.strokeStyle = `rgba(201,231,248,${clamp(alpha * 0.42).toFixed(4)})`; c.stroke();
      }
    }
    if (cyclone > 0) {
      for (const [route, rail] of cycloneRails.entries()) {
        if (rail.head === null) continue;
        const tail = rail.head - 0.24;
        const left = Math.max(0, tail), right = Math.min(1, rail.head);
        if (right <= left) continue;
        const gradient = c.createLinearGradient(tail * width, 0, rail.head * width, 0);
        gradient.addColorStop(0, 'rgba(202,234,248,0)');
        gradient.addColorStop(0.66, `rgba(202,234,248,${clamp(0.48 * rail.fade * cyclone * intensity)})`);
        gradient.addColorStop(1, 'rgba(202,234,248,0)');
        c.strokeStyle = gradient;
        c.lineWidth = 1.3;
        c.beginPath();
        for (let i = 0; i <= 24; i++) {
          const p = point(route, lerp(left, right, i / 24));
          if (i === 0) c.moveTo(p.x, p.y); else c.lineTo(p.x, p.y);
        }
        c.stroke();
      }
    }
    if (convection > 0.001) {
      const cycle = (ambientMs / 1000) % 5.6;
      const response = (offset: number) => {
        const u = (cycle - offset) / 1.6;
        return u <= 0 || u >= 1 ? 0 : Math.sin(Math.PI * u) ** 1.6;
      };
      const gain = intensity * CONVECTION_ATMOSPHERE.intensity * convection;
      railHighlight(6, region.left + region.width * CONVECTION_ATMOSPHERE.cutCenters[0], response(0.35) * 0.82 * gain, 0.085 * region.width);
    }
    if (settings.showCorrespondence) {
      for (const r of [1, 4, 7, 10, 12]) {
        const p = point(r, 0.48);
        c.beginPath(); c.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
        c.fillStyle = 'rgba(244,233,174,0.9)'; c.fill();
      }
    }
  }
  function step(now: number) {
    frame = 0;
    if (disposed || document.hidden) return;
    if (media.matches) { render(); return; }
    const elapsed = prior ? clamp(now - prior, 0, 65) : 0;
    prior = now;
    if (!settings.isFrozen()) {
      if (cyclone === 1 && !morphing()) {
        cycloneTravelSeconds += elapsed / 1000;
      }
      const follow = 1 - Math.exp(-elapsed / 85);
      region = { left: lerp(region.left, settings.convectionRegion.left, follow),
        width: lerp(region.width, settings.convectionRegion.width, follow) };
      const readingFollow = 1 - Math.exp(-elapsed / 420);
      readingScale = lerp(readingScale, settings.reading ? 0.62 : 1, readingFollow);

      let booster = 0;
      for (const shock of shocks) {
        const u = clamp(shock.age / shock.duration);
        const inverse = Math.pow((1 - u) / (1 + 12 * u), 1.75);
        booster = Math.max(booster, inverse);
      }
      currentWaveSpeed = WAVE_NORMAL + (ENTRY_WAVE_BOOST - WAVE_NORMAL) * booster * clamp(settings.impact, 0, 1.65);
      simulatedMs += elapsed * currentWaveSpeed; ambientMs += elapsed;
      if (cyclone > 0 || targetCyclone > 0) {
        const waveSeconds = simulatedMs / (1000 * WAVE_NORMAL);
        for (let route = 0; route < N; route++) {
          cycloneRails[route] = cycloneRail(route, waveSeconds, cycloneTravelSeconds, ambientMs / 1000);
        }
      }
      for (const shock of shocks) shock.age += elapsed;
      for (let i = shocks.length - 1; i >= 0; i--)
        if (shocks[i].age >= shocks[i].duration) shocks.splice(i, 1);
      if (morphing()) {
        morphAge += elapsed;
        const elapsedFraction = morphAge / Math.max(1, settings.durationMs);
        const progress = inverseBrake(elapsedFraction, settings.braking);
        shape = lerp(from, target, progress);
        cyclone = lerp(fromCyclone, targetCyclone, progress);
        convection = lerp(fromConvection, targetConvection, progress);
        tradewind = lerp(fromTradewind, targetTradewind, progress);
        tide = lerp(fromTide, targetTide, progress);
        if (morphAge >= settings.durationMs) {
          shape = target; convection = targetConvection; cyclone = targetCyclone;
          tradewind = targetTradewind; tide = targetTide;
        }
      }
      const consoleWeight = Math.max(0, 1 - shape - convection - tradewind - tide);
      const velocity = CONSOLE_TRAIL * consoleWeight
        + TRAIL_NORMAL * shape
        + CONVECTION_ATMOSPHERE.trailSpeed * convection
        + TRADEWIND_ATMOSPHERE.trailSpeed * tradewind
        + TIDE_ATMOSPHERE.trailSpeed * tide;
      for (const s of signals) {
        s.head += velocity * elapsed / 1000;
        if (s.head > 1.39) {
          s.head = -rand(0.14, 0.21);
          if (!morphing()) {
            const occupied = signals.filter(x => x !== s).map(x => x.route);
            const available = Array.from({ length: N }, (_, i) => i).filter(i => !occupied.includes(i));
            s.route = available[Math.floor(Math.random() * available.length)];
          }
          s.span = rand(0.25, 0.34);
        }
      }
    }
    const interval = morphing() ? 1000 / 60 : 1000 / 30;
    if (!lastDraw || now - lastDraw >= interval - 1) { render(); lastDraw = now; }
    frame = requestAnimationFrame(step);
  }
  function setScene(scene: AtmosphereScene) {
    if (!entryScenes.includes(scene)) return;
    if (settings.scene === scene) return;
    settings = { ...settings, scene };

    fromCyclone = cyclone; targetCyclone = scene === 'cyclone' ? 1 : 0;
    from = shape; target = scene === 'monsoon' ? 1 : 0;
    fromConvection = convection; targetConvection = scene === 'convection' ? 1 : 0;
    fromTradewind = tradewind; targetTradewind = scene === 'tradewind' ? 1 : 0;
    fromTide = tide; targetTide = scene === 'tide' ? 1 : 0;
    morphAge = 0;
    if (!media.matches && settings.impact > 0) {
      shocks.push({ age: 0, duration: Math.max(1, settings.durationMs), direction: scene === 'console' ? -1 : 1 });
      if (shocks.length > 3) shocks.shift();
    }
    if (media.matches) {
      cyclone = targetCyclone; fromCyclone = cyclone;
      shape = target; from = shape;
      convection = targetConvection; fromConvection = convection;
      tradewind = targetTradewind; fromTradewind = tradewind;
      tide = targetTide; fromTide = tide;
      shocks.length = 0;
    }
    render();
  }
  function setOptions(next: Partial<MorphOptions>) {
    const { scene, ...rest } = next;
    settings = { ...settings, ...rest, isFrozen: rest.isFrozen ?? settings.isFrozen };
    if (rest.reading !== undefined && media.matches) readingScale = rest.reading ? 0.62 : 1;
    if (rest.convectionRegion && (media.matches || convection <= 0.001)) region = { ...rest.convectionRegion };
    if (scene !== undefined) setScene(scene); else render();
  }
  function snapshot(): MorphSnapshot {
    return {
      scene: settings.scene,
      shape: +shape.toFixed(4),
      convection: +convection.toFixed(4),
      tradewind: +tradewind.toFixed(4),
      tide: +tide.toFixed(4),
      morphing: morphing(),
      signals: signals.length,
      phase: +(simulatedMs * 0.00001).toFixed(3),
      impactPulse: +overallPulse().toFixed(3),
      boostedWaveSpeed: +currentWaveSpeed.toFixed(1),
      transitionSpeed: +(morphing()
        ? inverseBrakeVelocity(morphAge / Math.max(1, settings.durationMs), settings.braking) : 0).toFixed(3),
    };
  }
  function onVisibility() {
    prior = 0; cancelAnimationFrame(frame); frame = 0;
    if (media.matches) {
      cyclone = targetCyclone; fromCyclone = cyclone;
      shape = target; from = shape;
      convection = targetConvection; fromConvection = convection;
      tradewind = targetTradewind; fromTradewind = tradewind;
      tide = targetTide; fromTide = tide;
      region = { ...settings.convectionRegion };
      morphAge = 0; shocks.length = 0;
    }
    render();
    if (!document.hidden && !media.matches) frame = requestAnimationFrame(step);
  }
  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', onVisibility);
  media.addEventListener('change', onVisibility);
  resize(); render();
  if (!document.hidden && !media.matches) frame = requestAnimationFrame(step);
  return {
    setScene, setOptions, snapshot,
    destroy() {
      disposed = true; cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
      media.removeEventListener('change', onVisibility);
    },
  };
}
