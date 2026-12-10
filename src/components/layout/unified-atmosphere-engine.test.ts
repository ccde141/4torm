import assert from 'node:assert/strict';
import test from 'node:test';
import { mountUnifiedAtmosphere } from './unified-atmosphere-engine';

test('console is mirrored and interrupted morphs preserve their current geometry', () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, value });
  };
  let frame: ((time: number) => void) | undefined;
  const media = { matches: false, addEventListener() {}, removeEventListener() {} };
  const listeners = { addEventListener() {}, removeEventListener() {} };
  const paths: number[][] = [];
  const spans: number[][] = [];
  let horizontal: number[] = [];
  let path: number[] = [];
  const context = new Proxy({
    createRadialGradient() { return { addColorStop() {} }; },
    createLinearGradient() { return { addColorStop() {} }; },
    beginPath() { path = []; horizontal = []; },
    moveTo(x: number, y: number) { path.push(y); horizontal.push(x); },
    lineTo(x: number, y: number) { path.push(y); horizontal.push(x); },
    stroke() { if (path.length === 87) { paths.push([...path]); spans.push([horizontal[0], horizontal[86]]); } },
  }, { get(target, key) { return Reflect.get(target, key) ?? (() => {}); } });
  install('window', { ...listeners, matchMedia: () => media, devicePixelRatio: 1 });
  install('document', { ...listeners, hidden: false });
  install('requestAnimationFrame', (callback: (time: number) => void) => { frame = callback; return 1; });
  install('cancelAnimationFrame', () => { frame = undefined; });
  const canvas = { getContext: () => context, getBoundingClientRect: () => ({ width: 1400, height: 900 }) };
  let engine: ReturnType<typeof mountUnifiedAtmosphere> | undefined;
  try {
    engine = mountUnifiedAtmosphere(canvas as unknown as HTMLCanvasElement, {
      scene: 'console', durationMs: 1700, braking: 1, impact: .35,
    });
    const rails = paths.slice(0, 14);
    assert.equal(rails.length, 14);
    for (let lane = 0; lane < 14; lane++) for (let point = 0; point < 87; point++) {
      assert.ok(Math.abs(rails[lane][point] - rails[lane][86 - point]) < 1e-8);
      assert.ok(Math.abs(rails[lane][point] + rails[13 - lane][point] - 900) < 1e-8);
      if (lane > 0) assert.ok(rails[lane][point] > rails[lane - 1][point]);
    }
    engine.setScene('monsoon');
    for (let time = 100; time <= 500; time += 50) frame?.(time);
    const before = engine.snapshot();
    assert.ok(before.shape > 0 && before.shape < 1);
    engine.setScene('monsoon');
    assert.deepEqual(engine.snapshot(), before);
    engine.setScene('console');
    assert.equal(engine.snapshot().shape, before.shape);
    assert.equal(engine.snapshot().phase, before.phase);
    for (let time = 550; time <= 2400; time += 50) frame?.(time);
    assert.equal(engine.snapshot().shape, 0);
    assert.equal(engine.snapshot().morphing, false);
    assert.equal(engine.snapshot().signals, 5);
    engine.setScene('convection');
    for (let time = 2450; time <= 2900; time += 50) frame?.(time);
    const midway = engine.snapshot();
    assert.ok(midway.convection > 0 && midway.convection < 1);
    const painted = paths.slice(-14);
    engine.setScene('convection');
    assert.deepEqual(engine.snapshot(), midway);
    engine.setScene('monsoon');
    assert.equal(engine.snapshot().convection, midway.convection);
    const interrupted = paths.slice(-14);
    assert.deepEqual(interrupted, painted);
    engine.setScene('convection');
    for (let time = 2950; time <= 4900; time += 50) frame?.(time);
    assert.equal(engine.snapshot().convection, 1);
    assert.equal(engine.snapshot().shape, 0);
    assert.equal(engine.snapshot().morphing, false);
    const shear = paths.slice(-14);
    for (let lane = 1; lane < 14; lane++) for (let point = 0; point < 87; point++) {
      assert.ok(shear[lane][point] > shear[lane - 1][point]);
    }
    // Two sidebars occupy 800px: bends belong to the remaining conversation pane.
    engine.setOptions({ convectionRegion: { left: 800 / 1400, width: 600 / 1400 } });
    assert.deepEqual(paths.slice(-14), shear, 'layout updates start from the current geometry');
    for (let time = 4950; time <= 5900; time += 50) frame?.(time);
    const centered = paths.slice(-14);
    for (const lane of [3, 10]) {
      const rail = centered[lane];
      const halfway = (rail[0] + rail[86]) / 2;
      const closest = rail.reduce((best, y, i) => Math.abs(y - halfway) < Math.abs(rail[best] - halfway) ? i : best, 0);
      const localCenter = (closest / 86 * 1400 - 800) / 600;
      assert.ok(Math.abs(localCenter - (lane < 7 ? .44 : .56)) < .025, `lane ${lane}: ${localCenter}`);
    }
    assert.equal(engine.snapshot().morphing, false, 'layout changes do not restart the scene morph');
    engine.setScene('cyclone');
    for (let time = 5950; time <= 6400; time += 50) frame?.(time);
    const entering = engine.snapshot();
    assert.equal(entering.convection, +(1 - midway.convection).toFixed(4));
    assert.equal(entering.transitionSpeed, midway.transitionSpeed);
    assert.equal(entering.impactPulse, midway.impactPulse);
    assert.equal(entering.boostedWaveSpeed, midway.boostedWaveSpeed);
    frame?.(6450);
    const curling = paths.slice(-14);
    for (const ends of spans.slice(-14)) assert.deepEqual(ends, [0, 1400]);
    assert.notDeepEqual(curling, centered);
    engine.setScene('monsoon');
    assert.deepEqual(paths.slice(-14), curling);
    assert.equal(engine.snapshot().transitionSpeed, 1);
    media.matches = true;
    engine.setScene('cyclone');
    for (const ends of spans.slice(-14)) assert.deepEqual(ends, [0, 1400]);
    assert.equal(engine.snapshot().morphing, false);
    engine.setScene('monsoon');
    assert.equal(engine.snapshot().shape, 1);
    assert.equal(engine.snapshot().morphing, false);
  } finally {
    engine?.destroy();
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
