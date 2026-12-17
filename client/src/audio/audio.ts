/**
 * OWNER: integration. Audio v1 (WebAudio).
 *  - One AudioContext (the loader's), created and resumed on the first user gesture (browsers refuse earlier).
 *  - Master gain (settings volume) → destination. Listener follows the camera every frame.
 *  - Ambient beds: waves (louder near a shoreline, quieter in open water), wind (height + boat speed).
 *  - Seagulls now and then when an island is close; footsteps by surface (game calls footstep() on gait events);
 *    boat engine loops per boat pitched by throttle/speed; raft paddle strokes; water-entry splashes; UI clicks.
 *  - Everything in the world is positional (HRTF-less equal-power panner with inverse distance falloff).
 * polish5:
 *  - Buses: master ← music / sfx (world, ambience, UI) / voice (pirate barks). `setVolumes` drives them (settings).
 *  - Reverb zones: `setReverbZone('open' | 'interior' | 'cave')` (exported; the cave worker calls it when the
 *    listener enters / leaves the Hollow). Procedural impulse responses, crossfaded sends; caves also muffle the sea.
 *  - Music (procedural score, compose.ts, rendered in a worker): menu theme; in game a calm sailing layer with rests,
 *    plus a sample-aligned combat layer crossfaded on a combat "heat" (shots near you, your fire, hits); stings for
 *    extraction and raid alarms (they duck the loops).
 *  - Gunshots: 3 variants per weapon (pitch / EQ / transient layer) with ±5 % jitter; far shots are low-passed,
 *    delayed by the speed of sound and followed by a slap-back echo off the islands, so a fight at 300 m sounds
 *    distant and you can find it. Your own shots get a short outdoor slap.
 *  - Procedural one-shots (sfxSynth.ts): pirate barks (grunts / whistles per bark type), raid horn, patrol hail horn,
 *    crafting loop, hull slaps, panel UI sounds, SMG / AR magazine reloads.
 */
import type * as THREE from 'three';
import { getAudioBuffer, getAudioContext } from '../assets/loader';
import type { AssetKey } from '../assets/manifest';
import { sampleHeight } from '@shared/world';
import type { PieceId } from './compose';
import { BARK_VARIANTS, type BarkKind, type SfxId } from './sfxSynth';

export type ReverbZone = 'open' | 'interior' | 'cave';
export interface Volumes { master: number; music: number; sfx: number; voice: number; }
type Pos = { x: number; y: number; z: number };
/** Gunshot variants: playback-rate offset + EQ colour (low thump / bright crack). */
const SHOT_VARIANTS: { rate: number; low: number; high: number }[] = [{ rate: 1, low: 0, high: 0 }, { rate: 0.95, low: 4, high: -2 }, { rate: 1.05, low: -2, high: 3 }];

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

interface Eq { type: BiquadFilterType; f: number; gain: number; }
interface PlayOpts { pos?: Pos; vol?: number; rate?: number; ref?: number; maxDist?: number; delay?: number; eq?: Eq[]; bus?: AudioNode; }

interface Engine { src: AudioBufferSourceNode | null; gain: GainNode; pan: PannerNode; seen: boolean; paddleT: number; loading: boolean; }

class AudioSystem {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private buffers = new Map<AssetKey, AudioBuffer>();
  private volume = 0.8;
  // polish5: buses, reverb, procedural buffers, music state.
  private bus: { music: GainNode; sfx: GainNode; voice: GainNode; amb: GainNode; ambLp: BiquadFilterNode } | null = null;
  private vols: Volumes = { master: 0.8, music: 0.6, sfx: 1, voice: 1 };
  private verb: { room: ConvolverNode; cave: ConvolverNode; roomG: GainNode; caveG: GainNode; send: GainNode } | null = null;
  private zone: ReverbZone = 'open';
  private synth = new Map<string, AudioBuffer>();
  private synthPending = new Set<string>();
  private worker: Worker | null = null;
  private musicMode: 'off' | 'menu' | 'game' = 'off';
  private music: { menu?: { src: AudioBufferSourceNode; g: GainNode }; calm?: { src: AudioBufferSourceNode; g: GainNode }; combat?: { src: AudioBufferSourceNode; g: GainNode }; duck: GainNode } | null = null;
  private heat = 0; private inCombat = false; private calmT = 0; private calmOn = true;
  private lastVar = new Map<string, number>();
  private lastBark = new Map<string, number>();
  private craft: { src: AudioBufferSourceNode; g: GainNode; p: PannerNode } | null = null;
  private slapT = 0;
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
      this.initBuses();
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

  setVolume(v: number): void { this.setVolumes({ ...this.vols, master: v }); }
  /** polish5: master / music / sfx / voice (0..1 each). */
  setVolumes(v: Volumes): void {
    const c = (x: number) => Math.max(0, Math.min(1, x));
    this.vols = { master: c(v.master), music: c(v.music), sfx: c(v.sfx), voice: c(v.voice) }; this.volume = this.vols.master;
    if (!this.ctx || !this.master || !this.bus) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.vols.master, t, 0.05);
    this.bus.music.gain.setTargetAtTime(this.vols.music * 0.55, t, 0.05);
    this.bus.sfx.gain.setTargetAtTime(this.vols.sfx, t, 0.05);
    this.bus.voice.gain.setTargetAtTime(this.vols.voice, t, 0.05);
  }

  private panner(x: number, y: number, z: number, ref = 4, max = 140): PannerNode {
    const ctx = this.ctx!;
    const p = ctx.createPanner(); p.panningModel = 'equalpower'; p.distanceModel = 'inverse'; p.refDistance = ref; p.maxDistance = max; p.rolloffFactor = 1.1;
    p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z;
    return p;
  }

  /** One-shot sample, positional when pos is given. */
  play(key: AssetKey, opts: PlayOpts = {}): void {
    if (!this.ctx || !this.master || this.ctx.state !== 'running') return;
    const b = this.buf(key); if (!b) return;
    this.playBuffer(b, opts);
  }

  /** polish5: play any buffer (sample or procedural) with the shared routing: distance low-pass, EQ, bus, panner. */
  private playBuffer(b: AudioBuffer, opts: PlayOpts): void {
    if (!this.ctx || !this.master || !this.bus) return;
    let d = 0;
    if (opts.pos) { d = Math.hypot(opts.pos.x - this.camPos.x, opts.pos.y - this.camPos.y, opts.pos.z - this.camPos.z); if (d > (opts.maxDist ?? 120)) return; }
    const src = this.ctx.createBufferSource(); src.buffer = b; src.playbackRate.value = opts.rate ?? 1;
    const g = this.ctx.createGain(); g.gain.value = opts.vol ?? 1;
    let head: AudioNode = src;
    // Distant sounds lose their highs (gunfire across the water: a dull thump, the way you find a fight).
    if (d > 60) { const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.max(500, 9000 - d * 22); src.connect(lp); head = lp; }
    for (const e of opts.eq ?? []) { if (!e.gain) continue; const f = this.ctx.createBiquadFilter(); f.type = e.type; f.frequency.value = e.f; f.gain.value = e.gain; head.connect(f); head = f; }
    head.connect(g);
    const dst = opts.bus ?? this.bus!.sfx;
    if (opts.pos) { const p = this.panner(opts.pos.x, opts.pos.y, opts.pos.z, opts.ref ?? 3, Math.max(140, opts.maxDist ?? 140)); g.connect(p); p.connect(dst); }
    else g.connect(dst);
    src.start(this.ctx.currentTime + (opts.delay ?? 0));
  }

  /** Gunshot: positional, audible far away (low-passed with distance, delayed by the speed of sound). */
  shot(key: AssetKey, pos: { x: number; y: number; z: number }, local: boolean): void {
    const d = Math.hypot(pos.x - this.camPos.x, pos.y - this.camPos.y, pos.z - this.camPos.z);
    // polish5: variant (never the same twice running) + ±5 % jitter + EQ colour.
    const last = this.lastVar.get(key) ?? 0; const vi = (last + 1 + ((Math.random() * 2) | 0)) % SHOT_VARIANTS.length; this.lastVar.set(key, vi);
    const V = SHOT_VARIANTS[vi]; const rate = V.rate * (0.95 + Math.random() * 0.1);
    const eq: Eq[] = [{ type: 'lowshelf', f: 180, gain: V.low }, { type: 'highshelf', f: 2800, gain: V.high }];
    this.combatPing(local ? 0.45 : d < 150 ? 0.12 + 0.3 * (1 - d / 150) : 0);
    if (local) {
      this.play(key, { vol: 0.9, rate, eq });
      // Outdoor slap-back off the nearest shore / structures (short, dark), longer in caves (the reverb carries it).
      if (this.zone === 'open') this.play(key, { vol: 0.12, rate: rate * 0.97, delay: 0.16 + Math.min(0.45, this.shoreDist / 400), eq: [{ type: 'lowpass', f: 1400, gain: 1 }, { type: 'highshelf', f: 2000, gain: -8 }] });
      return;
    }
    const delay = Math.min(2.6, d / 343);
    this.play(key, { pos, vol: 1.3, ref: 10, maxDist: 900, rate, delay, eq });
    // Distant fights: a rolling echo after the direct sound (low-passed harder with distance), the way you hear
    // gunfire across water. Not positional in pan (echo comes off the islands), quieter, and later.
    if (d > 45) {
      const far = Math.min(1, (d - 45) / 300); const g = 0.32 * Math.max(0.15, 1 - d / 900);
      const lp: Eq = { type: 'lowpass', f: 1800 - far * 1300, gain: 1 };
      this.play(key, { vol: g, rate: rate * 0.94, delay: delay + 0.35 + far * 0.6 + Math.random() * 0.15, eq: [lp, { type: 'lowshelf', f: 200, gain: 4 }] });
      if (d > 140) this.play(key, { vol: g * 0.5, rate: rate * 0.9, delay: delay + 1.0 + far * 0.9 + Math.random() * 0.25, eq: [{ type: 'lowpass', f: 700, gain: 1 }] });
    }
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
    src.connect(bp); bp.connect(g); g.connect(pan); pan.connect(this.bus!.sfx); src.start();
    this.combatPing(0.5 * intensity); // polish5: rounds snapping past = combat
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
    if (!pos) return this.bus!.sfx;
    const p = this.panner(pos.x, pos.y, pos.z, ref, max); p.connect(this.bus!.sfx); return p;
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
  get synthOut(): { ctx: AudioContext; master: GainNode } | null { return this.ctx && this.bus && this.ctx.state === 'running' ? { ctx: this.ctx, master: this.bus.voice } : null; }


  // ───────────── polish5: buses, reverb zones, procedural buffers ─────────────
  private initBuses(): void {
    const ctx = this.ctx!; const m = this.master!;
    const g = (v: number, to: AudioNode) => { const n = ctx.createGain(); n.gain.value = v; n.connect(to); return n; };
    const sfx = g(this.vols.sfx, m); const voice = g(this.vols.voice, m); const music = g(this.vols.music * 0.55, m);
    const ambLp = ctx.createBiquadFilter(); ambLp.type = 'lowpass'; ambLp.frequency.value = 20000; ambLp.connect(sfx);
    const amb = g(1, ambLp);
    this.bus = { music, sfx, voice, amb, ambLp };
    // Reverb sends: world sfx + voices feed both convolvers; their returns fade with the zone.
    const send = ctx.createGain(); send.gain.value = 1; sfx.connect(send); voice.connect(send);
    const room = ctx.createConvolver(); room.buffer = this.impulse(0.8, 2400, 0.5);
    const cave = ctx.createConvolver(); cave.buffer = this.impulse(3.2, 1500, 0.25);
    const roomG = g(0, m), caveG = g(0, m); send.connect(room); send.connect(cave); room.connect(roomG); cave.connect(caveG);
    this.verb = { room, cave, roomG, caveG, send };
    this.applyZone();
    try {
      this.worker = new Worker(new URL('./synthWorker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev: MessageEvent<{ id: string; sr: number; chans?: Float32Array[]; error?: string }>) => {
        const { id, sr, chans, error } = ev.data; this.synthPending.delete(id);
        if (error || !chans) { console.warn('[audio] synth', id, error); return; }
        const b = ctx.createBuffer(chans.length, chans[0].length, sr); chans.forEach((c, i) => b.copyToChannel(c as Float32Array<ArrayBuffer>, i));
        this.synth.set(id, b);
      };
      this.worker.onerror = (e) => { console.warn('[audio] synth worker failed', e.message); this.worker = null; };
    } catch (e) { console.warn('[audio] no synth worker', e); }
    // Menu theme first, then the rest of the score and the one-shots in the background.
    this.need('music:menu');
    for (const id of ['calm', 'combat', 'extract', 'raid']) this.need(`music:${id}`);
    for (const id of ['patrol_horn', 'raid_horn', 'ui_open', 'ui_close', 'ui_tab', 'ui_buy', 'ui_craft', 'reload_smg', 'reload_ar', 'craft_loop', 'hull_0', 'hull_1', 'hull_2', 'hull_3']) this.need(`sfx:${id}`);
    for (const k of ['alert', 'reload', 'flank', 'hit', 'dying', 'mutter']) for (let v = 0; v < BARK_VARIANTS; v++) this.need(`sfx:bark_${k}_${v}`);
    this.setVolumes(this.vols);
  }

  /** Exponentially decaying stereo noise, low-passed (darker = longer cave), as a convolution impulse. */
  private impulse(sec: number, lp: number, early: number): AudioBuffer {
    const ctx = this.ctx!; const sr = ctx.sampleRate; const n = Math.floor(sec * sr); const b = ctx.createBuffer(2, n, sr);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c); let y = 0; const a = 1 - Math.exp(-2 * Math.PI * lp / sr);
      for (let i = 0; i < n; i++) {
        const t = i / sr; y += a * ((Math.random() * 2 - 1) - y);
        const er = t < 0.08 && Math.random() < 0.004 ? (Math.random() * 2 - 1) * early * 4 : 0; // sparse early reflections
        d[i] = (y + er) * Math.exp(-t * 6.9 / sec) * Math.min(1, t / 0.006);
      }
    }
    return b;
  }

  /** Ask the worker for a procedural buffer ('music:<piece>' or 'sfx:<id>'). */
  private need(key: string): AudioBuffer | null {
    const b = this.synth.get(key); if (b) return b;
    if (!this.worker || this.synthPending.has(key) || !this.ctx) return null;
    this.synthPending.add(key);
    const [kind, id] = key.split(':') as ['music' | 'sfx', string];
    this.worker.postMessage({ kind, id, sr: this.ctx.sampleRate });
    return null;
  }

  setReverbZone(kind: ReverbZone): void { if (kind === this.zone) return; this.zone = kind; this.applyZone(); }
  private applyZone(): void {
    if (!this.ctx || !this.verb || !this.bus) return;
    const t = this.ctx.currentTime; const z = this.zone;
    this.verb.roomG.gain.setTargetAtTime(z === 'interior' ? 0.35 : z === 'open' ? 0.04 : 0, t, 0.4);
    this.verb.caveG.gain.setTargetAtTime(z === 'cave' ? 0.5 : 0, t, 0.6);
    // In a cave the sea and wind outside are muffled.
    this.bus.ambLp.frequency.setTargetAtTime(z === 'cave' ? 500 : z === 'interior' ? 2500 : 20000, t, 0.6);
  }

  private procedural(id: SfxId | `music:${PieceId}`, opts: PlayOpts): boolean {
    if (!this.ctx || !this.bus || this.ctx.state !== 'running') return false;
    const key = id.startsWith('music:') ? id : `sfx:${id}`;
    const b = this.need(key); if (!b) return false;
    this.playBuffer(b, opts); return true;
  }

  // ───────────── polish5: combat heat + music ─────────────
  /** Something combat-ish happened near the listener (0..1). */
  combatPing(x: number): void { if (x > 0) this.heat = Math.min(1.5, this.heat + x); }
  /** Music context: menu theme, in-game layers, or nothing. */
  setMusic(mode: 'off' | 'menu' | 'game'): void {
    if (mode === this.musicMode) return;
    this.musicMode = mode; this.heat = 0; this.craftLoop(null); this.inCombat = false; this.calmT = 0; this.calmOn = true;
    this.stopMusic();
  }
  private stopMusic(): void {
    if (!this.music || !this.ctx) return;
    const t = this.ctx.currentTime; const m = this.music; this.music = null;
    for (const l of [m.menu, m.calm, m.combat]) if (l) { l.g.gain.setTargetAtTime(0, t, 0.6); l.src.stop(t + 3.5); }
    setTimeout(() => m.duck.disconnect(), 4000);
  }
  /** Extraction / raid stings: play over the music, ducking the loops for a few seconds. */
  sting(kind: 'extract' | 'raid'): void {
    if (!this.ctx || !this.bus) return;
    if (!this.procedural(`music:${kind}`, { vol: kind === 'raid' ? 1.1 : 1, bus: this.bus.music })) return;
    if (this.music) { const t = this.ctx.currentTime; const d = this.music.duck.gain; d.cancelScheduledValues(t); d.setTargetAtTime(0.25, t, 0.15); d.setTargetAtTime(1, t + (kind === 'raid' ? 4 : 5), 1.2); }
  }
  private tickMusic(dt: number): void {
    const ctx = this.ctx!; const t = ctx.currentTime;
    this.heat = Math.max(0, this.heat - dt / 14);
    if (!this.inCombat && this.heat > 0.4) this.inCombat = true;
    else if (this.inCombat && this.heat < 0.08) this.inCombat = false;
    if (this.musicMode === 'off') return;
    if (!this.music) { const duck = ctx.createGain(); duck.connect(this.bus!.music); this.music = { duck }; }
    const M = this.music;
    const loop = (id: PieceId, when: number): { src: AudioBufferSourceNode; g: GainNode } | undefined => {
      const b = this.need(`music:${id}`); if (!b) return undefined;
      const src = ctx.createBufferSource(); src.buffer = b; src.loop = true; const g = ctx.createGain(); g.gain.value = 0;
      src.connect(g); g.connect(M.duck); src.start(when); return { src, g };
    };
    if (this.musicMode === 'menu') {
      M.menu ??= loop('menu', t + 0.05);
      M.menu?.g.gain.setTargetAtTime(0.9, t, 1.2);
      return;
    }
    // Game: calm + combat start together (sample aligned), the calm bed rests now and then.
    if (!M.calm || !M.combat) {
      const bc = this.need('music:calm'), bk = this.need('music:combat');
      if (bc && bk) { const when = t + 0.1; M.calm = loop('calm', when); M.combat = loop('combat', when); }
      return;
    }
    this.calmT += dt;
    if (this.calmOn && this.calmT > 100) { this.calmOn = false; this.calmT = 0; }
    else if (!this.calmOn && this.calmT > 70 + (Math.random() < dt ? 20 : 0)) { this.calmOn = true; this.calmT = 0; }
    const calmLv = this.inCombat ? 0.55 : this.calmOn ? 0.5 : 0;
    M.calm.g.gain.setTargetAtTime(calmLv, t, this.inCombat ? 0.8 : 3.5);
    M.combat.g.gain.setTargetAtTime(this.inCombat ? 0.85 : 0, t, this.inCombat ? 0.6 : 3);
  }

  // ───────────── polish5: voices, horns, foley ─────────────
  /** A pirate bark without words (grunt / whistle), positional, on the voice bus. */
  bark(kind: BarkKind, pos: Pos, seed = 0): void {
    if (!this.bus) return;
    const k = `${kind}:${seed}`; const last = this.lastBark.get(k) ?? -1;
    let v = Math.floor(Math.random() * BARK_VARIANTS); if (v === last) v = (v + 1) % BARK_VARIANTS; this.lastBark.set(k, v);
    const rate = (kind.startsWith('alert') || kind === 'flank' ? 1 : 0.94 + ((seed * 7) % 5) * 0.03) * (0.97 + Math.random() * 0.06);
    this.procedural(`bark_${kind}_${v}`, { pos, vol: kind === 'dying' ? 0.9 : 1, ref: 4, maxDist: kind === 'alert' || kind === 'flank' ? 160 : 90, rate, bus: this.bus.voice });
  }
  /** Patrol boat hail: two blasts of a small boat's air horn, audible far across the water. */
  patrolHorn(pos: Pos): void { this.procedural('patrol_horn', { pos, vol: 1.4, ref: 25, maxDist: 500 }); this.combatPing(0.25); }
  /** Base raid alarm: the big horn at the base + the raid stinger on the music bus. */
  raidHorn(pos: Pos | null): void {
    if (pos) this.procedural('raid_horn', { pos, vol: 1.6, ref: 35, maxDist: 700 }); else this.procedural('raid_horn', { vol: 0.7 });
    this.sting('raid'); this.combatPing(0.6);
  }
  /** Panel UI: open / close / tab / buy / craft. */
  uiSfx(kind: 'open' | 'close' | 'tab' | 'buy' | 'craft'): void { this.procedural(`ui_${kind}`, { vol: kind === 'tab' ? 0.5 : 0.7 }); }
  /** Reload sound: magazine foley for SMG / AR (synthesised), the weapon's sample otherwise. */
  reload(cls: string, key: AssetKey, pos?: Pos): void {
    const id = cls === 'smg' ? 'reload_smg' : cls === 'assault' ? 'reload_ar' : null;
    if (id && this.procedural(id, pos ? { pos, vol: 0.9, ref: 3 } : { vol: 0.8 })) return;
    this.play(key, pos ? { pos, vol: 0.8, ref: 3 } : { vol: 0.75 });
  }
  /** Crafting at the bench: a looping saw / hammer / sparks bed at `pos` (null stops it). */
  craftLoop(pos: Pos | null): void {
    if (!this.ctx || !this.bus || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    if (!pos) { if (this.craft) { const c = this.craft; this.craft = null; c.g.gain.setTargetAtTime(0, t, 0.2); c.src.stop(t + 1.2); } return; }
    if (!this.craft) {
      const b = this.need('sfx:craft_loop'); if (!b) return;
      const src = this.ctx.createBufferSource(); src.buffer = b; src.loop = true;
      const g = this.ctx.createGain(); g.gain.value = 0; const p = this.panner(pos.x, pos.y + 1, pos.z, 2.5, 40);
      src.connect(g); g.connect(p); p.connect(this.bus.sfx); src.start(t, Math.random() * b.duration);
      g.gain.setTargetAtTime(0.8, t, 0.3); this.craft = { src, g, p };
    }
    this.craft.p.positionX.value = pos.x; this.craft.p.positionY.value = pos.y + 1; this.craft.p.positionZ.value = pos.z;
  }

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
    // polish5: waves slapping the hull of the boat you are on (faster and harder with speed).
    if (local) {
      this.slapT -= dt;
      if (this.slapT <= 0) {
        const k = Math.min(1, speed / Math.max(4, maxSpeed));
        this.slapT = 1.9 - 1.3 * k + Math.random() * (0.9 - 0.5 * k);
        this.procedural(`hull_${(Math.random() * 4) | 0}`, { pos: { x: pos.x, y: pos.y - 0.3, z: pos.z }, vol: 0.35 + 0.55 * k, rate: 0.9 + Math.random() * 0.2, ref: 3 });
      }
    }
    let e = this.engines.get(id);
    if (!e) {
      const gain = this.ctx.createGain(); gain.gain.value = 0;
      const pan = this.panner(pos.x, pos.y, pos.z, 6, 220); gain.connect(pan); pan.connect(this.bus!.sfx);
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
    this.tickMusic(dt); // polish5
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
      const gain = ctx.createGain(); gain.gain.value = 0; src.connect(gain); gain.connect(this.bus!.amb); src.start(t, Math.random() * b.duration);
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
/** polish5: reverb zone hook for the cave worker (call on entering / leaving the Hollow and interiors). */
export function setReverbZone(kind: ReverbZone): void { audio.setReverbZone(kind); }
if (typeof window !== 'undefined') (window as unknown as { __audio?: AudioSystem }).__audio = audio; // polish5: debugging / tests
