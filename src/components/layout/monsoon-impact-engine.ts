/**
 * 4torm Monsoon atmosphere engine: 2000x entry, 10x wave phase, 4x moving highlights; five highlights with shorter respawn.
 * Renders 14 sine routes on a transparent Canvas with five moving highlights.
 * No transition between two separate backgrounds: one continuous simulation phase.
 */
export type ImpactPreset = 'reference' | 'strong' | 'impact' | 'extreme';
export type MotionConfig = {
  preset?: ImpactPreset;
  /** Multiplier for entrance speed (defaults to 2000x). */
  boost?: number;
  /** Final waveform phase speed multiplier (10x by default). Does not change sine amplitude. */
  settleSpeed?: number;
  /** Independent horizontal travel multiplier of the five moving highlights (4x by default). */
  trailSettleSpeed?: number;
  /** Entrance duration in real milliseconds. */
  settleMs?: number;
  /** Contrast of active field. */
  intensity?: number;
  /** Temporal afterimages during the high-speed entrance, 0..1. */
  echo?: number;
  reading?: boolean;
  frozen?: () => boolean;
  /** 0 = original fixed layout, 0..1 = controlled per-entry variation. */
  variation?: number;
  /** 0 = a fresh seed each replay, nonzero = repeatable entry. */
  seed?: number;
};
export const IMPACT_PRESETS: Record<ImpactPreset, {
  boost: number; settleMs: number; tauMs: number;
  exponent: number; revealMs: number; echo: number;
}> = {
  reference: { boost: 420, settleMs: 2800, tauMs: 170, exponent: 1.9, revealMs: 820, echo: 0 },
  strong:    { boost: 2000, settleMs: 2350, tauMs: 260, exponent: 1.5, revealMs: 350, echo: .42 },
  impact:    { boost: 3000, settleMs: 2500, tauMs: 320, exponent: 1.55, revealMs: 270, echo: .68 },
  extreme:   { boost: 4500, settleMs: 2750, tauMs: 350, exponent: 1.65, revealMs: 225, echo: .85 },
};
const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const smooth = (v: number) => { const x = clamp(v); return x*x*(3-2*x); };
interface Highlight { route: number; head: number; span: number; }
export type ImpactSnapshot = { elapsedMs:number; speed:number; reveal:number; phase:number; trailVelocity:number; preset:ImpactPreset; seed:number; variation:number };

export class MonsoonImpactEngine {
  private ctx: CanvasRenderingContext2D;
  private canvas: HTMLCanvasElement;
  private reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  private settings: Required<MotionConfig>;
  private nowFrame = 0;
  private lastDraw = 0;
  private elapsedMs = 0;
  private simulatedMs = 0;
  private w = 1;
  private h = 1;
  private paused = false;
  private disposed = false;
  private nextMetric = 0;
  private trails: Highlight[] = [];
  private notify?: (x:ImpactSnapshot) => void;
  private initialPhase = 0;
  private routePhase = Array<number>(14).fill(0);
  private routeAmplitude = Array<number>(14).fill(1);
  private activeSeed = 1;
  private rng = 1;
  private random() {
    // Xorshift32: local deterministic randomness, never used per animation frame.
    let x = this.rng | 0;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.rng = x | 0;
    return (this.rng >>> 0) / 0x100000000;
  }

  constructor(canvas:HTMLCanvasElement, options:MotionConfig = {}, notify?: (x:ImpactSnapshot)=>void) {
    const ctx = canvas.getContext('2d', {alpha:true});
    if (!ctx) throw new Error('Canvas 2D unavailable');
    this.canvas = canvas;
    this.ctx = ctx;
    this.settings = {
      preset: options.preset ?? 'strong', boost: options.boost ?? 0,
      settleSpeed: options.settleSpeed ?? 10,
      trailSettleSpeed: options.trailSettleSpeed ?? 4,
      settleMs: options.settleMs ?? 0,
      intensity: options.intensity ?? 1, echo: options.echo ?? -1,
      reading: options.reading ?? false,
      frozen: options.frozen ?? (()=>false),
      variation: options.variation ?? .7,
      seed: options.seed ?? 0,
    };
    this.notify = notify;
    this.resetState();
    window.addEventListener('resize', this.resize);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.reduced.addEventListener('change', this.onVisibility);
    this.resize();
    this.resume();
  }
  private get profile() {
    const p = IMPACT_PRESETS[this.settings.preset];
    return { ...p,
      boost: this.settings.boost > 0 ? this.settings.boost : p.boost,
      settleMs: this.settings.settleMs > 0 ? this.settings.settleMs : p.settleMs,
      echo: this.settings.echo >= 0 ? this.settings.echo : p.echo,
    };
  }
  private inverseWeight(ms:number) {
    const p = this.profile;
    if (p.boost <= this.settings.settleSpeed || p.settleMs <= 0 || ms >= p.settleMs) return 0;
    const f = Math.pow(1 + Math.max(0,ms)/p.tauMs, -p.exponent);
    const end = Math.pow(1 + p.settleMs/p.tauMs, -p.exponent);
    return clamp((f-end)/(1-end));
  }
  speedAt(ms:number) {
    const p = this.profile;
    const endSpeed = Math.max(0.1, this.settings.settleSpeed);
    return endSpeed + (p.boost-endSpeed)*this.inverseWeight(ms);
  }
  private visibility(ms:number) {
    const p = this.profile;
    if (p.revealMs === 0) return 1;
    // Don't hide the very motion we're trying to show: legible by ~200ms.
    return .012 + .988*smooth((ms - 8)/Math.max(1,p.revealMs - 8));
  }
  private point(route:number, t:number, phase:number) {
    return {
      x: t*this.w,
      y: this.h*(.06 + route*.075 + Math.sin(t*5.4 + route*.42 + phase + this.initialPhase + this.routePhase[route])
        * .065 * this.routeAmplitude[route] - t*.08),
    };
  }
  private curve(route:number, phase:number) {
    const c = this.ctx;
    c.beginPath();
    for (let i=0;i<=80;i++) {
      const p=this.point(route,i/80,phase);
      if (!i) c.moveTo(p.x,p.y); else c.lineTo(p.x,p.y);
    }
    c.stroke();
  }
  /** Returns normalized horizontal speed of highlights in screen-widths/second. */
  private trailVelocity(ms:number) {
    const w = this.inverseWeight(ms);
    // Cap fast segment travel independently of phase, preventing strobing respawns.
    // IMPORTANT: this is independent from the 14 curves' phase speed.
    // 10x waveform motion + 4x moving highlights is the requested balance.
    const settled = .083 * Math.max(0.1, this.settings.trailSettleSpeed);
    return settled + (1.433 - settled)*Math.pow(w, .55);
  }
  private advance(dt:number, speed:number) {
    // Advance only the wave phase clock with phase speed.
    // The highlight positions use their own dedicated travel velocity below.
    this.simulatedMs += dt*speed;
    const step = this.trailVelocity(this.elapsedMs) * dt/1000;
    for (const trail of this.trails) {
      trail.head += step;
      if (trail.head > 1.43) {
        // Re-enter from just outside the left edge after ~0.42–0.60 s at 4x.
        // Previously head -= 1.87 produced ~1.33 s of offscreen travel.
        trail.head = -(0.14 + this.random() * 0.06);
        const occupied = new Set(this.trails.filter(x=>x!==trail).map(x=>x.route));
        const available = Array.from({length:14},(_,i)=>i).filter(x=>!occupied.has(x));
        trail.route = available[Math.floor(this.random()*available.length)];
        trail.span = .24+this.random()*.1;
      }
    }
  }
  private draw() {
    const c=this.ctx;
    c.clearRect(0,0,this.w,this.h);
    const reduced=this.reduced.matches;
    const t=this.elapsedMs;
    const phase=this.simulatedMs*.00001; // ORIGINAL phase coefficient
    const waveWeight=reduced?0:this.inverseWeight(t);
    const reveal=reduced?1:this.visibility(t);
    const reader=this.settings.reading?.57:1;
    const intensity=clamp(this.settings.intensity,.3,2.1)*reader;
    const echo=this.profile.echo;
    c.lineJoin='round';c.lineCap='round';

    // Optional very short-lived history of SAME lines (not extra random routes).
    // The phase offset approximates snapshots from previous frames, increasing
    // velocity legibility without changing the 14-line composition.
    if (!reduced && echo>0 && waveWeight>.006) {
      const speed=this.speedAt(t);
      const lagPhase=Math.min(speed*.00001*16, .42);
      for (let k=2;k>=1;k--) {
        c.lineWidth=.9;
        c.strokeStyle=`rgba(135,187,218,${clamp(.087*echo*reveal*waveWeight*intensity/k)})`;
        for (let route=0;route<14;route++) this.curve(route, phase - lagPhase*k);
      }
    }

    // 14 ORIGINAL curves, unchanged in shape and route count.
    c.lineWidth=.7;
    c.strokeStyle=`rgba(157,188,209,${clamp((.16 + .14*waveWeight)*reveal*intensity)})`;
    for (let route=0;route<14;route++) this.curve(route,phase);
    if (reduced) return;

    // Five highlights. The profile is deliberately asymmetric: clear moving
    // front, soft rear. During entry it runs at 1.433 screen-widths/s,
    // then settles to .083 * trailSettleSpeed independently of waveform speed.
    const alphaScale = clamp(intensity, 0, 1.8)*reveal;
    for (const h of this.trails) {
      const left=h.head-h.span;
      for(let i=0;i<34;i++) {
        const a=left+i*h.span/34;
        const b=left+(i+1)*h.span/34;
        if (b<0||a>1) continue;
        const t0=clamp(a),t1=clamp(b);
        const p=this.point(h.route,t0,phase);
        const q=this.point(h.route,t1,phase);
        // Brightest near moving head, never a hard line-end.
        const s=(i+.5)/34;
        const shape=Math.pow(Math.sin(Math.PI*s),1.25) * (.52+.48*s);
        const edge=smooth((h.head+.12)/.25) * smooth((1.34-h.head)/.25);
        c.strokeStyle=`rgba(201,231,248,${clamp((.46+.22*waveWeight)*shape*edge*alphaScale)})`;
        c.lineWidth=1.05 + .65*waveWeight;
        c.beginPath();c.moveTo(p.x,p.y);c.lineTo(q.x,q.y);c.stroke();
      }
    }
  }
  private tick=(now:number)=>{
    this.nowFrame=0;
    if(this.disposed||this.paused||document.hidden||this.reduced.matches)return;
    if(this.settings.frozen()){
      this.lastDraw=now;
    } else {
      // Smooth high-speed stage, low-cost 30fps settled state.
      const frameStep=this.elapsedMs < this.profile.settleMs ? 1000/60 : 1000/30;
      if(!this.lastDraw || now-this.lastDraw>=frameStep-1.5) {
        const dt=this.lastDraw?Math.min(now-this.lastDraw,50):0;
        this.lastDraw=now;
        // Keep the unique integrated simulation clock continuous.
        const midpoint=this.elapsedMs + dt/2;
        const speed=this.speedAt(midpoint);
        this.elapsedMs+=dt;
        this.advance(dt,speed);
        this.draw();
        if(this.notify && now>=this.nextMetric){this.notify(this.snapshot());this.nextMetric=now+80;}
      }
    }
    this.nowFrame=requestAnimationFrame(this.tick);
  };
  private resetState(){
    this.elapsedMs=0;
    this.simulatedMs=0;
    this.lastDraw=0;
    this.nextMetric=0;
    const variation = clamp(this.settings.variation, 0, 1);
    // Fresh seed on each workspace entry unless a seed is explicitly pinned.
    this.activeSeed = (this.settings.seed >>> 0) || ((Math.random()*0xffffffff) >>> 0) || 1;
    this.rng = this.activeSeed | 0;
    // The strongest source of image variation: enter at a different phase
    // of the SAME sine field, rather than regenerating unrelated paths.
    this.initialPhase = variation > 0 ? this.random() * Math.PI * 2 : 0;
    this.routePhase = Array.from({length:14}, () => (this.random()*2-1) * .18 * variation);
    this.routeAmplitude = Array.from({length:14}, () => 1 + (this.random()*2-1) * .055 * variation);
    if (variation === 0) {
      this.trails=[
        {route:1,head:.30,span:.3}, {route:4,head:.73,span:.29},
        {route:6,head:.53,span:.28}, {route:9,head:.08,span:.31},
        {route:12,head:-.12,span:.32},
      ];
    } else {
      const routes = Array.from({length:14}, (_,i)=>i);
      // Unique highlight routes; only their starting positions vary.
      for (let i=routes.length-1;i>0;i--) {
        const j=Math.floor(this.random()*(i+1));
        [routes[i],routes[j]]=[routes[j],routes[i]];
      }
      this.trails=[0,1,2,3,4].map((i)=>({
        route: routes[i],
        head: [-.12,.08,.28,.51,.73][i] + (this.random()-.5)*.36*variation,
        span: .26 + this.random()*.08,
      }));
    }
  }
  private resize=()=>{
    const bounds=this.canvas.getBoundingClientRect();
    this.w=Math.max(1,bounds.width||innerWidth);
    this.h=Math.max(1,bounds.height||innerHeight);
    const dpr=Math.min(devicePixelRatio||1,1.5);
    this.canvas.width=Math.round(this.w*dpr);
    this.canvas.height=Math.round(this.h*dpr);
    this.ctx.setTransform(dpr,0,0,dpr,0,0);
    this.draw();
  };
  private onVisibility=()=>{
    cancelAnimationFrame(this.nowFrame);this.nowFrame=0;this.lastDraw=0;
    this.draw();
    this.resume();
  };
  private resume(){
    if(this.nowFrame||this.paused||this.disposed||document.hidden||this.reduced.matches)return;
    this.nowFrame=requestAnimationFrame(this.tick);
  }
  replay(){this.resetState();this.draw();this.resume();}
  setOptions(config:MotionConfig){
    const presetChanged=config.preset!==undefined&&config.preset!==this.settings.preset;
    const randomChanged=(config.variation!==undefined&&config.variation!==this.settings.variation)
      ||(config.seed!==undefined&&config.seed!==this.settings.seed);
    this.settings={...this.settings,...config};
    if(presetChanged || randomChanged) this.replay(); else this.draw();
  }
  setPaused(x:boolean){this.paused=x;cancelAnimationFrame(this.nowFrame);this.nowFrame=0;this.lastDraw=0;if(!x)this.resume();}
  snapshot():ImpactSnapshot{
    return {elapsedMs:Math.round(this.elapsedMs), speed:+this.speedAt(this.elapsedMs).toFixed(1),
      reveal:+this.visibility(this.elapsedMs).toFixed(2),phase:+(this.simulatedMs*.00001).toFixed(2),
      trailVelocity:+this.trailVelocity(this.elapsedMs).toFixed(2),preset:this.settings.preset,
      seed:this.activeSeed,variation:this.settings.variation};
  }
  destroy(){this.disposed=true;cancelAnimationFrame(this.nowFrame);window.removeEventListener('resize',this.resize);
    document.removeEventListener('visibilitychange',this.onVisibility);this.reduced.removeEventListener('change',this.onVisibility);}
}
