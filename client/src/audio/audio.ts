/**
 * OWNER: integration. Audio v1 (WebAudio).
 *  - One AudioContext (the loader's), created and resumed on the first user gesture (browsers refuse earlier).
 *  - Master gain (settings volume) → destination. Listener follows the camera every frame.
 *  - Ambient beds: waves (louder near a shoreline, quieter in open water), wind (height + boat speed).
 *  - Seagulls now and then when an island is close; footsteps by surface (game calls footstep() on gait events);
 *    boat engine loops per boat pitched by throttle/speed; raft paddle strokes; water-entry splashes; UI clicks.
 *  - Everything in the world is positional (HRTF-less equal-power panner with inverse distance falloff).
 */
import type * as THREE from 'three';
import { getAudioBuffer, getAudioContext } from '../assets/loader';
import type { AssetKey } from '../assets/manifest';
import { sampleHeight } from '@shared/world';

export type Surface = 'sand' | 'rock' | 'wood' | 'water';
const STEP_KEYS: Record<Surface, AssetKey[]> = {
  sand: ['sfx_step_sand_1', 'sfx_step_sand_2', 'sfx_step_sand_3'],
  rock: ['sfx_step_rock_1', 'sfx_step_rock_2', 'sfx_step_rock_3'],
  wood: ['sfx_step_wood_1', 'sfx_step_wood_2', 'sfx_step_wood_3'],
  water: ['sfx_impact_water'],
};
const ENGINE_KEY: Record<string, AssetKey | null> = {
  raft: null, skiff: 'sfx_engine_outboard_loop', trawler: 'sfx_engine_diesel_loop', runner: 'sfx_engine_runner_loop', tug: 'sfx_engine_diesel_loop',
};

interface Engine { src: AudioBufferSourceNode | null; gain: GainNode; pan: PannerNode; seen: boolean; paddleT: number; loading: boolean; }

class AudioSystem {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private buffers = new Map<AssetKey, AudioBuffer>();
  private volume = 0.8;
  private waves: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private wind: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private engines = new Map<number, Engine>();
  private shoreT = 0; private shoreDist = 200;
  private gullT = 6;
  private camPos = { x: 0, y: 0, z: 0 };
  private boatSpeed = 0;

  constructor() {
    if (typeof window === 'undefined') return;
    const unlock = () => { this.start(); };
    addEventListener('pointerdown', unlock, { capture: true });
    addEventListener('keydown', unlock, { capture: true });
  }

  /** Create/resume the context (must run inside a user gesture). */
  private start(): void {
    if (!this.ctx) {
      this.ctx = getAudioContext();
      this.master = this.ctx.createGain(); this.master.gain.value = this.volume; this.master.connect(this.ctx.destination);
      for (const k of ['amb_waves_loop', 'amb_wind_loop', 'sfx_ui_click', 'sfx_ui_hover', 'sfx_splash_big', 'sfx_paddle', 'amb_seagulls_1', 'amb_seagulls_2',
        'sfx_engine_outboard_loop', 'sfx_engine_diesel_loop', 'sfx_engine_runner_loop', ...Object.values(STEP_KEYS).flat()] as AssetKey[]) this.buf(k);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  private buf(key: AssetKey): AudioBuffer | null {
    const b = this.buffers.get(key); if (b) return b;
    if (!this.ctx || this.buffers.has(key)) return null;
    getAudioBuffer(key, this.ctx).then((ab) => this.buffers.set(key, ab), (e) => console.warn('[audio]', key, e));
    return null;
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
  }

  private panner(x: number, y: number, z: number, ref = 4, max = 140): PannerNode {
    const ctx = this.ctx!;
    const p = ctx.createPanner(); p.panningModel = 'equalpower'; p.distanceModel = 'inverse'; p.refDistance = ref; p.maxDistance = max; p.rolloffFactor = 1.1;
    p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z;
    return p;
  }

  /** One-shot sample, positional when pos is given. */
  play(key: AssetKey, opts: { pos?: { x: number; y: number; z: number }; vol?: number; rate?: number; ref?: number; maxDist?: number; delay?: number } = {}): void {
    if (!this.ctx || !this.master || this.ctx.state !== 'running') return;
    const b = this.buf(key); if (!b) return;
    let d = 0;
    if (opts.pos) { d = Math.hypot(opts.pos.x - this.camPos.x, opts.pos.y - this.camPos.y, opts.pos.z - this.camPos.z); if (d > (opts.maxDist ?? 120)) return; }
    const src = this.ctx.createBufferSource(); src.buffer = b; src.playbackRate.value = opts.rate ?? 1;
    const g = this.ctx.createGain(); g.gain.value = opts.vol ?? 1;
    let head: AudioNode = src;
    // Distant sounds lose their highs (gunfire across the water: a dull thump, the way you find a fight).
    if (d > 60) { const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.max(500, 9000 - d * 22); src.connect(lp); head = lp; }
    head.connect(g);
    if (opts.pos) { const p = this.panner(opts.pos.x, opts.pos.y, opts.pos.z, opts.ref ?? 3, Math.max(140, opts.maxDist ?? 140)); g.connect(p); p.connect(this.master); }
    else g.connect(this.master);
    src.start(this.ctx.currentTime + (opts.delay ?? 0));
  }

  /** Gunshot: positional, audible far away (low-passed with distance, delayed by the speed of sound). */
  shot(key: AssetKey, pos: { x: number; y: number; z: number }, local: boolean): void {
    const d = Math.hypot(pos.x - this.camPos.x, pos.y - this.camPos.y, pos.z - this.camPos.z);
    if (local) this.play(key, { vol: 0.9, rate: 0.96 + Math.random() * 0.08 });
    else this.play(key, { pos, vol: 1.3, ref: 10, maxDist: 900, rate: 0.95 + Math.random() * 0.1, delay: Math.min(1.5, d / 343) });
  }

  /** Supersonic crack of a bullet passing close by (synthesised: a filtered noise snap). */
  crack(intensity = 1): void {
    if (!this.ctx || !this.master || this.ctx.state !== 'running') return;
    const ctx = this.ctx; const n = Math.floor(ctx.sampleRate * 0.06);
    const b = ctx.createBuffer(1, n, ctx.sampleRate); const d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (n * 0.12));
    const src = ctx.createBufferSource(); src.buffer = b;
    const bp = ctx.createBiquadFilter(); bp.type = 'highpass'; bp.frequency.value = 1800;
    const g = ctx.createGain(); g.gain.value = 0.55 * intensity;
    const pan = ctx.createStereoPanner(); pan.pan.value = (Math.random() - 0.5) * 1.2;
    src.connect(bp); bp.connect(g); g.connect(pan); pan.connect(this.master); src.start();
  }

  // ───────────── feel3: synthesised combat foley (no sample needed, positional) ─────────────
  private noiseBuf: AudioBuffer | null = null;
  private noise(): AudioBuffer {
    const ctx = this.ctx!;
    if (!this.noiseBuf) { const n = ctx.sampleRate; const b = ctx.createBuffer(1, n, ctx.sampleRate); const d = b.getChannelData(0); for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1; this.noiseBuf = b; }
    return this.noiseBuf;
  }
  private out(pos: { x: number; y: number; z: number } | undefined, ref = 1.5, max = 40): AudioNode | null {
    if (!this.ctx || !this.master || this.ctx.state !== 'running') return null;
    if (pos && Math.hypot(pos.x - this.camPos.x, pos.y - this.camPos.y, pos.z - this.camPos.z) > max) return null;
    if (!pos) return this.master;
    const p = this.panner(pos.x, pos.y, pos.z, ref, max); p.connect(this.master); return p;
  }
  /** Metallic ping: a few inharmonic partials with fast decay. */
  private ping(dst: AudioNode, t: number, f: number, vol: number, dec: number): void {
    const ctx = this.ctx!;
    for (const [m, a] of [[1, 1], [2.76, 0.5], [5.4, 0.25], [8.9, 0.12]] as const) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f * m;
      const g = ctx.createGain(); g.gain.setValueAtTime(vol * a, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dec / Math.sqrt(m));
      o.connect(g); g.connect(dst); o.start(t); o.stop(t + dec + 0.05);
    }
  }
  private thud(dst: AudioNode, t: number, freq: number, vol: number, dur: number, q = 1): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource(); src.buffer = this.noise(); src.playbackRate.value = 0.7 + Math.random() * 0.6;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = q;
    const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bp); bp.connect(g); g.connect(dst); src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.02);
  }
  /** A spent case landing: brass tinkles on hard ground / wood, a plastic shell thocks, sand just patters. */
  shell(pos: { x: number; y: number; z: number }, kind: 'brass' | 'rifle' | 'shell', surface: string, vol = 1): void {
    const dst = this.out(pos, 1.2, 30); if (!dst) return;
    const t = this.ctx!.currentTime;
    const soft = surface === 'sand' || surface === 'water';
    if (kind === 'shell') { this.thud(dst, t, soft ? 500 : 900, 0.35 * vol, 0.08, 2); return; }
    if (soft) { this.thud(dst, t, 2600, 0.12 * vol, 0.04, 1.5); return; }
    const f = (kind === 'rifle' ? 2300 : 3100) * (0.92 + Math.random() * 0.16);
    this.ping(dst, t, f, 0.11 * vol, 0.32);
    this.ping(dst, t + 0.09 + Math.random() * 0.05, f * 1.04, 0.05 * vol, 0.2);
  }
  /** Bolt worked: two dry metal clacks. */
  bolt(pos?: { x: number; y: number; z: number }): void {
    const dst = this.out(pos, 2, 40); if (!dst) return;
    const t = this.ctx!.currentTime;
    this.thud(dst, t, 1800, 0.5, 0.05, 3); this.ping(dst, t, 1400, 0.05, 0.06);
    this.thud(dst, t + 0.17, 2200, 0.55, 0.05, 3); this.ping(dst, t + 0.17, 1700, 0.06, 0.07);
  }
  /** Kill confirmed: a low thump under a two-note metallic ring (distinct from the hit marker). */
  killConfirm(): void {
    const dst = this.out(undefined); if (!dst) return;
    const t = this.ctx!.currentTime;
    this.thud(dst, t, 160, 0.9, 0.18, 0.8);
    this.ping(dst, t + 0.02, 880, 0.22, 0.5); this.ping(dst, t + 0.11, 1320, 0.18, 0.6);
  }
  /** Headshot: a bright tink on top of the hit marker. */
  headTink(): void {
    const dst = this.out(undefined); if (!dst) return;
    this.ping(dst, this.ctx!.currentTime, 2600, 0.16, 0.25);
  }

  /** Preload combat sounds (call once a game starts). */
  warmCombat(keys: AssetKey[]): void { for (const k of keys) this.buf(k); }
  /** [bots] Output for synthesized positional cues (pirate whistles / horns); null until audio is unlocked. */
  get synthOut(): { ctx: AudioContext; master: GainNode } | null { return this.ctx && this.master && this.ctx.state === 'running' ? { ctx: this.ctx, master: this.master } : null; }

  ui(kind: 'click' | 'hover'): void { this.play(kind === 'click' ? 'sfx_ui_click' : 'sfx_ui_hover', { vol: kind === 'click' ? 0.6 : 0.25 }); }

  footstep(pos: { x: number; y: number; z: number }, surface: Surface, loud: number): void {
    const keys = STEP_KEYS[surface];
    this.play(keys[(Math.random() * keys.length) | 0], { pos, vol: (surface === 'water' ? 0.25 : 0.55) * loud, rate: 0.92 + Math.random() * 0.16, ref: 2 });
  }

  splash(pos: { x: number; y: number; z: number }, big = 1): void { this.play('sfx_splash_big', { pos, vol: 0.7 * big, rate: 1.1 - 0.2 * big, ref: 4 }); }

  /** Call every frame for each visible boat; boats not reported in a frame fall silent. */
  boat(id: number, type: string, pos: { x: number; y: number; z: number }, throttle: number, speed: number, maxSpeed: number, local: boolean, dt: number): void {
    if (local) this.boatSpeed = speed;
    if (!this.ctx || !this.master || this.ctx.state !== 'running') return;
    let e = this.engines.get(id);
    if (!e) {
      const gain = this.ctx.createGain(); gain.gain.value = 0;
      const pan = this.panner(pos.x, pos.y, pos.z, 6, 220); gain.connect(pan); pan.connect(this.master);
      e = { src: null, gain, pan, seen: true, paddleT: 0, loading: false }; this.engines.set(id, e);
    }
    e.seen = true;
    const t = this.ctx.currentTime;
    e.pan.positionX.setTargetAtTime(pos.x, t, 0.03); e.pan.positionY.setTargetAtTime(pos.y, t, 0.03); e.pan.positionZ.setTargetAtTime(pos.z, t, 0.03);
    const key = ENGINE_KEY[type];
    if (key) {
      if (!e.src) {
        const b = this.buf(key);
        if (b) { const src = this.ctx.createBufferSource(); src.buffer = b; src.loop = true; src.connect(e.gain); src.start(t, Math.random() * b.duration); e.src = src; }
      }
      const thr = Math.abs(throttle); const sp = Math.min(1.2, speed / Math.max(1, maxSpeed));
      if (e.src) e.src.playbackRate.setTargetAtTime(0.62 + 0.45 * thr + 0.35 * sp, t, 0.12);
      e.gain.gain.setTargetAtTime((0.16 + 0.5 * thr + 0.15 * sp) * (local ? 0.75 : 1), t, 0.15);
    } else {
      // Raft: paddle strokes while rowing.
      e.paddleT -= dt;
      if (Math.abs(throttle) > 0.15 && e.paddleT <= 0) {
        e.paddleT = 1.5 - 0.5 * Math.abs(throttle);
        this.play('sfx_paddle', { pos, vol: 0.55, rate: 0.9 + Math.random() * 0.2, ref: 3 });
      }
    }
  }

  update(dt: number, camera: THREE.Camera, game: unknown): void {
    const p = camera.position; this.camPos.x = p.x; this.camPos.y = p.y; this.camPos.z = p.z;
    if (!this.ctx || !this.master || this.ctx.state !== 'running') return;
    const ctx = this.ctx; const t = ctx.currentTime; const L = ctx.listener;
    const m = camera.matrixWorld.elements; // forward = -Z column, up = Y column
    if (L.positionX) {
      L.positionX.setTargetAtTime(p.x, t, 0.02); L.positionY.setTargetAtTime(p.y, t, 0.02); L.positionZ.setTargetAtTime(p.z, t, 0.02);
      L.forwardX.setTargetAtTime(-m[8], t, 0.02); L.forwardY.setTargetAtTime(-m[9], t, 0.02); L.forwardZ.setTargetAtTime(-m[10], t, 0.02);
      L.upX.setTargetAtTime(m[4], t, 0.02); L.upY.setTargetAtTime(m[5], t, 0.02); L.upZ.setTargetAtTime(m[6], t, 0.02);
    }
    // Ambient loops.
    const loop = (key: AssetKey) => {
      const b = this.buf(key); if (!b) return null;
      const src = ctx.createBufferSource(); src.buffer = b; src.loop = true;
      const gain = ctx.createGain(); gain.gain.value = 0; src.connect(gain); gain.connect(this.master!); src.start(t, Math.random() * b.duration);
      return { src, gain };
    };
    this.waves ??= loop('amb_waves_loop');
    this.wind ??= loop('amb_wind_loop');
    this.shoreT -= dt;
    if (this.shoreT <= 0 && (window as { __worldReady?: boolean }).__worldReady) { this.shoreT = 0.5; this.shoreDist = nearestShore(p.x, p.z); }
    const near = 1 - Math.min(1, this.shoreDist / 140);
    const under = p.y < 0 ? 0.25 : 1;
    this.waves?.gain.gain.setTargetAtTime((0.22 + 0.55 * near * near) * under, t, 0.6);
    const windAmt = 0.12 + Math.min(0.35, Math.max(0, p.y - 4) * 0.006) + Math.min(0.35, this.boatSpeed * 0.025);
    this.wind?.gain.gain.setTargetAtTime(windAmt * under, t, 0.5);
    this.wind?.src.playbackRate.setTargetAtTime(0.9 + Math.min(0.3, this.boatSpeed * 0.02), t, 0.5);
    if (!game) this.boatSpeed *= Math.exp(-dt);
    // Seagulls over nearby islands.
    this.gullT -= dt;
    if (this.gullT <= 0) {
      this.gullT = 9 + Math.random() * 14;
      if (this.shoreDist < 160) {
        const a = Math.random() * Math.PI * 2, r = 25 + Math.random() * 40;
        this.play(Math.random() < 0.5 ? 'amb_seagulls_1' : 'amb_seagulls_2', { pos: { x: p.x + Math.cos(a) * r, y: p.y + 18 + Math.random() * 12, z: p.z + Math.sin(a) * r }, vol: 0.5, ref: 20 });
      }
    }
    // Silence engines of boats that weren't reported this frame.
    for (const [id, e] of this.engines) {
      if (e.seen) { e.seen = false; continue; }
      e.src?.stop(); e.src?.disconnect(); e.gain.disconnect(); e.pan.disconnect(); this.engines.delete(id);
    }
  }
}

/** Rough distance (m) from (x,z) to the nearest dry land, by ring sampling (0 on land). */
function nearestShore(x: number, z: number): number {
  if (sampleHeight(x, z) > 0) return 0;
  for (const r of [8, 18, 32, 50, 75, 105, 140, 190]) {
    for (let k = 0; k < 16; k++) { const a = (k / 16) * Math.PI * 2; if (sampleHeight(x + Math.cos(a) * r, z + Math.sin(a) * r) > 0) return r; }
  }
  return 260;
}

export const audio = new AudioSystem();
