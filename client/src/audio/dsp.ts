/**
 * OWNER: polish5. Tiny offline DSP kit: everything Saltwake's procedural audio is built from (music, barks, horns,
 * foley). Pure functions over Float32Arrays, no WebAudio, so the same code renders in the browser (on first audio
 * unlock) and in node (`tools/assets/audio-render.ts` writes WAVs for review).
 */

export interface Stereo { L: Float32Array; R: Float32Array; sr: number; }

export function stereo(sec: number, sr: number): Stereo { const n = Math.ceil(sec * sr); return { L: new Float32Array(n), R: new Float32Array(n), sr }; }
export function mono(sec: number, sr: number): Float32Array { return new Float32Array(Math.ceil(sec * sr)); }

/** Seeded PRNG (mulberry32) so a render is identical every run. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** MIDI note → Hz. */
export const hz = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);

/** RBJ biquad (direct form I), per-sample. */
export class Biquad {
  private b0 = 1; private b1 = 0; private b2 = 0; private a1 = 0; private a2 = 0;
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  constructor(private sr: number, type: 'lp' | 'hp' | 'bp' | 'peak' | 'lowshelf' | 'highshelf' = 'lp', f = 1000, q = 0.707, gainDb = 0) { this.set(type, f, q, gainDb); }
  set(type: 'lp' | 'hp' | 'bp' | 'peak' | 'lowshelf' | 'highshelf', f: number, q = 0.707, gainDb = 0): this {
    const w = 2 * Math.PI * Math.min(f, this.sr * 0.45) / this.sr; const cw = Math.cos(w), sw = Math.sin(w); const al = sw / (2 * q);
    const A = Math.pow(10, gainDb / 40);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    switch (type) {
      case 'lp': b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
      case 'hp': b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
      case 'bp': b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break;
      case 'peak': b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A; break;
      case 'lowshelf': { const s = 2 * Math.sqrt(A) * al; b0 = A * ((A + 1) - (A - 1) * cw + s); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - s); a0 = (A + 1) + (A - 1) * cw + s; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s; break; }
      default: { const s = 2 * Math.sqrt(A) * al; b0 = A * ((A + 1) + (A - 1) * cw + s); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - s); a0 = (A + 1) - (A - 1) * cw + s; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s; }
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
    return this;
  }
  run(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
  process(buf: Float32Array, from = 0, to = buf.length): Float32Array { for (let i = from; i < to; i++) buf[i] = this.run(buf[i]); return buf; }
}

/** One-pole lowpass (cheap smoothing / tone). */
export class OnePole { private y = 0; private a: number; constructor(sr: number, f: number) { this.a = 1 - Math.exp(-2 * Math.PI * f / sr); } set(sr: number, f: number): void { this.a = 1 - Math.exp(-2 * Math.PI * f / sr); } run(x: number): number { this.y += this.a * (x - this.y); return this.y; } }

/** Attack / hold / exponential release envelope value at time t (s) for a note of length `len`. */
export function adsr(t: number, len: number, a: number, d: number, s: number, r: number): number {
  if (t < 0) return 0;
  if (t < a) return t / a;
  if (t < a + d) return 1 - (1 - s) * ((t - a) / d);
  if (t < len) return s;
  const k = t - len; return k > r * 6 ? 0 : s * Math.exp(-k / r);
}

/** Add a mono signal into a stereo bus at sample offset `at`, with gain and equal-power pan (-1..1). */
export function mixIn(dst: Stereo, src: Float32Array, at: number, gain = 1, pan = 0): void {
  const gl = gain * Math.cos((pan + 1) * Math.PI / 4), gr = gain * Math.sin((pan + 1) * Math.PI / 4);
  const n = Math.min(src.length, dst.L.length - at);
  for (let i = Math.max(0, -at); i < n; i++) { dst.L[at + i] += src[i] * gl; dst.R[at + i] += src[i] * gr; }
}
/** Same, but wraps around the end (for seamless loops: a note ringing past the loop point continues at the start). */
export function mixInLoop(dst: Stereo, src: Float32Array, at: number, gain = 1, pan = 0): void {
  const gl = gain * Math.cos((pan + 1) * Math.PI / 4), gr = gain * Math.sin((pan + 1) * Math.PI / 4);
  const N = dst.L.length;
  for (let i = 0; i < src.length; i++) { const j = (at + i) % N; dst.L[j] += src[i] * gl; dst.R[j] += src[i] * gr; }
}

/** Karplus-Strong plucked string (nylon-ish guitar / harp). */
export function pluck(f: number, sec: number, sr: number, r: () => number, bright = 0.5, decay = 0.996): Float32Array {
  const out = mono(sec, sr);
  const N = Math.max(2, Math.round(sr / f)); const line = new Float32Array(N);
  const lp = new OnePole(sr, 1200 + bright * 5000);
  for (let i = 0; i < N; i++) line[i] = lp.run(r() * 2 - 1);
  let idx = 0; let prev = 0;
  const damp = 0.5 - 0.1 * (1 - bright);
  for (let i = 0; i < out.length; i++) {
    const cur = line[idx]; const nxt = line[(idx + 1) % N];
    const v = decay * ((1 - damp) * cur + damp * nxt);
    line[idx] = v; idx = (idx + 1) % N;
    out[i] = cur; prev = cur;
  }
  void prev;
  // soft attack click removal + fade tail
  const fade = Math.floor(sr * 0.003); for (let i = 0; i < fade && i < out.length; i++) out[i] *= i / fade;
  const tail = Math.floor(sr * 0.05); for (let i = 0; i < tail; i++) out[out.length - 1 - i] *= i / tail;
  return out;
}

/** Detuned saw pad voice through a lowpass, with an ADSR. */
export function padVoice(f: number, len: number, sr: number, r: () => number, cutoff = 900, a = 1.2, rel = 1.4, detune = 0.004): Float32Array {
  const sec = len + rel * 4; const out = mono(sec, sr);
  const ph = [r(), r(), r()]; const df = [1 - detune, 1, 1 + detune * 1.3];
  const f1 = new Biquad(sr, 'lp', cutoff, 0.6), f2 = new Biquad(sr, 'lp', cutoff * 1.4, 0.5);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr; let s = 0;
    for (let k = 0; k < 3; k++) { ph[k] += f * df[k] / sr; ph[k] -= Math.floor(ph[k]); s += ph[k] * 2 - 1; }
    out[i] = f2.run(f1.run(s / 3)) * adsr(t, len, a, 0.5, 0.85, rel);
  }
  return out;
}

/** Soft additive voice (whistle / flute / concertina-ish reed when `reed` > 0) with vibrato. */
export function leadVoice(f: number, len: number, sr: number, reed = 0.25, vib = 0.006, a = 0.06, rel = 0.25): Float32Array {
  const sec = len + rel * 5; const out = mono(sec, sr); let ph = 0;
  const amps = [1, 0.35 * reed + 0.08, 0.5 * reed, 0.2 * reed, 0.25 * reed, 0.08 * reed];
  for (let i = 0; i < out.length; i++) {
    const t = i / sr; const v = 1 + vib * Math.sin(2 * Math.PI * 5.2 * t) * Math.min(1, t / 0.35);
    ph += f * v / sr; ph -= Math.floor(ph);
    let s = 0; for (let k = 0; k < amps.length; k++) s += amps[k] * Math.sin(2 * Math.PI * ph * (k + 1));
    out[i] = s * 0.6 * adsr(t, len, a, 0.15, 0.8, rel);
  }
  return out;
}

/** Struck bell / glass partials (inharmonic), exponential decay. */
export function bell(f: number, sec: number, sr: number, vol = 1): Float32Array {
  const out = mono(sec, sr); const parts: [number, number, number][] = [[1, 1, 2.2], [2.0, 0.5, 1.4], [2.76, 0.4, 1.0], [5.4, 0.2, 0.5], [8.93, 0.1, 0.3]];
  for (let i = 0; i < out.length; i++) {
    const t = i / sr; let s = 0;
    for (const [m, a, d] of parts) s += a * Math.sin(2 * Math.PI * f * m * t) * Math.exp(-t / d);
    out[i] = s * vol * Math.min(1, t / 0.002) * 0.4;
  }
  return out;
}

/** Hand drum / tom: pitched sine sweep + filtered noise skin. */
export function drum(sr: number, r: () => number, f0 = 120, f1 = 55, sec = 0.6, noise = 0.35, tone = 1): Float32Array {
  const out = mono(sec, sr); let ph = 0; const bp = new Biquad(sr, 'bp', 900, 0.8);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr; const f = f1 + (f0 - f1) * Math.exp(-t / 0.05);
    ph += f / sr; const body = Math.sin(2 * Math.PI * ph) * Math.exp(-t / (sec * 0.35)) * tone;
    const skin = bp.run(r() * 2 - 1) * Math.exp(-t / 0.03) * noise;
    out[i] = (body + skin) * 0.9;
  }
  return out;
}

/** Noise burst through a band-pass with exponential decay (rims, shakers, foley). */
export function noiseHit(sr: number, r: () => number, f: number, q: number, sec: number, dec: number, type: 'bp' | 'hp' | 'lp' = 'bp'): Float32Array {
  const out = mono(sec, sr); const b = new Biquad(sr, type, f, q);
  for (let i = 0; i < out.length; i++) out[i] = b.run(r() * 2 - 1) * Math.exp(-(i / sr) / dec);
  return out;
}

/** Plain Freeverb-style stereo reverb (8 combs + 4 allpasses per side), returns a wet copy. */
export function reverb(src: Stereo, room = 0.82, damp = 0.35, wet = 0.3, extraSec = 2.5, wrap = false): Stereo {
  const sr = src.sr; const scale = sr / 44100;
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((n) => Math.round(n * scale));
  const alls = [556, 441, 341, 225].map((n) => Math.round(n * scale));
  const n = src.L.length; const N = wrap ? n : n + Math.ceil(extraSec * sr);
  const out = { L: new Float32Array(N), R: new Float32Array(N), sr };
  for (const [side, spread] of [[0, 0], [1, 23]] as const) {
    const inp = side === 0 ? src.L : src.R; const o = side === 0 ? out.L : out.R;
    const cb = combs.map((c) => ({ buf: new Float32Array(c + spread), i: 0, store: 0 }));
    const ab = alls.map((c) => ({ buf: new Float32Array(c + spread), i: 0 }));
    // Wrapped (looping) material: run the input twice so the tail of the loop bleeds into its head.
    const passes = wrap ? 2 : 1;
    for (let p = 0; p < passes; p++) {
      for (let i = 0; i < N; i++) {
        const x = (i < n ? inp[i] : 0) * 0.015; let acc = 0;
        for (const c of cb) { const y = c.buf[c.i]; c.store = y * (1 - damp) + c.store * damp; c.buf[c.i] = x + c.store * room; c.i = (c.i + 1) % c.buf.length; acc += y; }
        for (const a of ab) { const b = a.buf[a.i]; const y = -acc + b; a.buf[a.i] = acc + b * 0.5; a.i = (a.i + 1) % a.buf.length; acc = y; }
        if (p === passes - 1) o[i] = acc * wet * 3;
      }
    }
  }
  return out;
}

/** dst += src (lengths may differ; extra src is dropped unless `wrap`). */
export function addStereo(dst: Stereo, src: Stereo, gain = 1, wrap = false): void {
  const N = dst.L.length;
  for (let i = 0; i < src.L.length; i++) { if (i >= N && !wrap) break; const j = i % N; dst.L[j] += src.L[i] * gain; dst.R[j] += src.R[i] * gain; }
}

/** Normalise to a peak, with a gentle tanh soft clip above it. */
export function master(s: Stereo, peak = 0.8): Stereo {
  let m = 1e-9; for (let i = 0; i < s.L.length; i++) m = Math.max(m, Math.abs(s.L[i]), Math.abs(s.R[i]));
  const g = peak / m;
  for (let i = 0; i < s.L.length; i++) { s.L[i] = Math.tanh(s.L[i] * g * 1.1) / 1.1; s.R[i] = Math.tanh(s.R[i] * g * 1.1) / 1.1; }
  return s;
}
export function masterMono(s: Float32Array, peak = 0.8): Float32Array {
  let m = 1e-9; for (let i = 0; i < s.length; i++) m = Math.max(m, Math.abs(s[i]));
  const g = peak / m; for (let i = 0; i < s.length; i++) s[i] *= g; return s;
}
/** Fade the head and tail (avoid clicks on one-shots). */
export function fades(s: Float32Array, sr: number, inS = 0.004, outS = 0.03): Float32Array {
  const a = Math.floor(inS * sr), b = Math.floor(outS * sr);
  for (let i = 0; i < a && i < s.length; i++) s[i] *= i / a;
  for (let i = 0; i < b && i < s.length; i++) s[s.length - 1 - i] *= i / b;
  return s;
}
