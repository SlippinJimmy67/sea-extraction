/**
 * OWNER: polish5. Procedural one-shots and loops (rendered offline once, then played as AudioBuffers):
 *  - pirate barks without words: formant grunts and finger whistles per bark type (alert, reload, flank, hit, dying,
 *    plus a 'mutter' for lost / give-up), 3-4 variants each, pitch and vowel vary by variant;
 *  - the raid horn (big two-tone air horn, beating detuned reeds) and the patrol boat's hail horn;
 *  - crafting loop (saw strokes, hammer on metal, grinder sparks), boat hull slaps, UI ticks (panel open / close,
 *    tab, buy, craft), magazine reloads for the SMG and the AR.
 */
import { rng, mono, Biquad, OnePole, noiseHit, fades, masterMono } from './dsp';

export type BarkKind = 'alert' | 'reload' | 'flank' | 'hit' | 'dying' | 'mutter';
export const BARK_KINDS: BarkKind[] = ['alert', 'reload', 'flank', 'hit', 'dying', 'mutter'];
export const BARK_VARIANTS = 4;
export type SfxId =
  | `bark_${BarkKind}_${number}` | 'raid_horn' | 'patrol_horn' | 'craft_loop' | `hull_${number}`
  | 'ui_open' | 'ui_close' | 'ui_tab' | 'ui_buy' | 'ui_craft' | 'reload_smg' | 'reload_ar';

const VOWELS: Record<string, [number, number, number]> = { a: [760, 1250, 2550], u: [620, 1050, 2400], e: [520, 1750, 2500], o: [500, 900, 2450], i: [380, 2000, 2650] };

/** A voiced grunt: glottal saw through three formant band-passes, pitch contour f(t), vowel morph v0→v1. */
function grunt(sr: number, r: () => number, sec: number, f: (t: number) => number, v0: string, v1: string, amp: (t: number) => number, breath = 0.15, rasp = 0.2): Float32Array {
  const out = mono(sec, sr); let ph = 0;
  const F = [new Biquad(sr, 'bp', 700, 6), new Biquad(sr, 'bp', 1200, 8), new Biquad(sr, 'bp', 2500, 10)];
  const src = new OnePole(sr, 3200); const nz = new Biquad(sr, 'bp', 1500, 0.7); const jl = new OnePole(sr, 25);
  const A = VOWELS[v0], B = VOWELS[v1];
  for (let i = 0; i < out.length; i++) {
    const t = i / sr; const k = Math.min(1, t / sec);
    if ((i & 63) === 0) F.forEach((b, j) => b.set('bp', A[j] + (B[j] - A[j]) * k, [5, 7, 9][j]));
    const jit = 1 + jl.run((r() - 0.5) * 2) * rasp * 0.25; // smoothed (slow) pitch roughness, not white FM
    ph += f(t) * jit / sr; ph -= Math.floor(ph);
    const glott = src.run(ph < 0.6 ? Math.sin(Math.PI * ph / 0.6) : -0.4); // Rosenberg-ish pulse
    const n = nz.run(r() * 2 - 1);
    const x = glott + n * breath;
    const s = F[0].run(x) * 1.0 + F[1].run(x) * 0.6 + F[2].run(x) * 0.25;
    out[i] = s * amp(t);
  }
  return fades(masterMono(out, 0.85), sr, 0.006, 0.04);
}

/** Two-finger whistle: a breathy sine with pitch glides. Segments: [f0, f1, dur]. */
function whistle(sr: number, r: () => number, segs: [number, number, number][], gap = 0.05): Float32Array {
  const total = segs.reduce((a, s) => a + s[2] + gap, 0.05); const out = mono(total, sr);
  const air = new Biquad(sr, 'bp', 2600, 2); let ph = 0; let t0 = 0;
  for (const [f0, f1, d] of segs) {
    const a = Math.round(t0 * sr), n = Math.round(d * sr);
    for (let i = 0; i < n && a + i < out.length; i++) {
      const u = i / n; const f = f0 * Math.pow(f1 / f0, u < 0.15 ? 0 : (u - 0.15) / 0.85) * (1 + 0.004 * Math.sin(i / sr * 2 * Math.PI * 7));
      ph += f / sr; ph -= Math.floor(ph);
      const env = Math.min(1, u / 0.06) * Math.min(1, (1 - u) / 0.12);
      out[a + i] += (Math.sin(2 * Math.PI * ph) * 0.8 + air.run(r() * 2 - 1) * 0.25) * env;
    }
    t0 += d + gap;
  }
  return fades(masterMono(out, 0.7), sr, 0.004, 0.03);
}

function bark(kind: BarkKind, v: number, sr: number): Float32Array {
  const r = rng(1000 + v * 17 + kind.length * 131);
  const f0 = [118, 104, 132, 96][v % 4]; // four different throats
  switch (kind) {
    case 'alert': // a sharp "Hey!" / "Oi!" or a rising whistle
      if (v % 2 === 1) return whistle(sr, r, v === 1 ? [[1700, 2900, 0.16], [2900, 2100, 0.3]] : [[2000, 2600, 0.12], [2000, 2700, 0.14]]);
      return grunt(sr, r, 0.42, (t) => f0 * (1.5 + 0.5 * Math.min(1, t / 0.12)) * (t > 0.25 ? 1 - (t - 0.25) * 1.2 : 1), v === 0 ? 'e' : 'o', v === 0 ? 'a' : 'i',
        (t) => Math.min(1, t / 0.02) * Math.exp(-Math.max(0, t - 0.18) / 0.09), 0.2, 0.4);
    case 'reload': // a low, busy "hm-hmh" under the breath
      return grunt(sr, r, 0.55, (t) => f0 * (t < 0.22 ? 1.05 : 0.92), 'u', 'o',
        (t) => (t < 0.2 ? Math.min(1, t / 0.03) : t < 0.27 ? 0.15 : Math.min(1, (t - 0.27) / 0.03)) * Math.exp(-Math.max(0, t - 0.35) / 0.08) * 0.8, 0.35, 0.3);
    case 'flank': // signal whistle: three short chirps / a long-short-long
      return whistle(sr, r, v % 2 === 0 ? [[2300, 2500, 0.09], [2300, 2500, 0.09], [2300, 2900, 0.22]] : [[1900, 2400, 0.25], [2400, 2400, 0.08], [2400, 1900, 0.25]], 0.06);
    case 'hit': // "Ugh!" — hard onset, falling pitch, choked
      return grunt(sr, r, 0.3, (t) => f0 * 1.7 * Math.exp(-t * 2.2), v % 2 ? 'a' : 'u', 'u',
        (t) => Math.min(1, t / 0.008) * Math.exp(-t / 0.11), 0.3, 0.9);
    case 'dying': // long falling groan with breath, fading out
      return grunt(sr, r, 1.25, (t) => f0 * (1.35 - 0.5 * t) * (1 + 0.03 * Math.sin(t * 22)), 'a', 'o',
        (t) => Math.min(1, t / 0.05) * Math.exp(-t / 0.5) * (1 - 0.3 * Math.max(0, Math.sin(t * 9))), 0.22, 1.2);
    case 'mutter': // "Hmph." — a dismissive exhale-grunt
      return grunt(sr, r, 0.4, (t) => f0 * (1.1 - 0.4 * t), 'u', 'u', (t) => Math.min(1, t / 0.03) * Math.exp(-t / 0.12) * 0.7, 0.6, 0.4);
  }
}

/** Air horn: detuned sawtooth reeds (beating), formant body, slow attack, release thump. */
function horn(sr: number, notes: [number, number, number][], sec: number, bright = 1400): Float32Array {
  const out = mono(sec, sr); const r = rng(77);
  for (const [f, t0, len] of notes) {
    const a = Math.round(t0 * sr); const n = Math.round((len + 0.4) * sr); const ph = [r(), r(), r()];
    const body = new Biquad(sr, 'lp', bright, 1.4); const reson = new Biquad(sr, 'peak', 520, 2, 6);
    for (let i = 0; i < n && a + i < out.length; i++) {
      const t = i / sr; const bend = 1 - 0.035 * Math.exp(-t / 0.12); let s = 0;
      for (let k = 0; k < 3; k++) { ph[k] += f * bend * (1 + (k - 1) * 0.0045) / sr; ph[k] -= Math.floor(ph[k]); s += ph[k] * 2 - 1; }
      const env = Math.min(1, t / 0.09) * (t < len ? 1 : Math.exp(-(t - len) / 0.07));
      out[a + i] += reson.run(body.run(s / 3)) * env;
    }
  }
  return fades(masterMono(out, 0.9), sr, 0.01, 0.1);
}

/** 6 s crafting loop: saw strokes, hammer tinks on metal, short grinder spark showers. */
function craftLoop(sr: number): Float32Array {
  const sec = 6; const out = mono(sec, sr); const r = rng(5);
  // Saw: band-passed noise, amplitude per stroke, pitch of the band rising on the push.
  const bp = new Biquad(sr, 'bp', 3000, 1.8);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr; const ph = (t * 1.9) % 1; const active = t < 2.6;
    bp.set('bp', 2200 + 1600 * ph, 1.8);
    out[i] += active ? bp.run(r() * 2 - 1) * Math.pow(Math.sin(Math.PI * ph), 2) * 0.45 : 0;
  }
  // Hammer: struck metal partials + a wood thud.
  for (const t0 of [2.9, 3.35, 3.8, 4.4, 4.85]) {
    const a = Math.round(t0 * sr); const f = 1350 + r() * 160;
    for (let i = 0; i < sr * 0.5 && a + i < out.length; i++) {
      const t = i / sr; let s = 0;
      for (const [m, g, d] of [[1, 1, 0.14], [2.71, 0.5, 0.08], [5.2, 0.3, 0.04]] as const) s += g * Math.sin(2 * Math.PI * f * m * t) * Math.exp(-t / d);
      s += Math.sin(2 * Math.PI * 140 * t) * Math.exp(-t / 0.03) * 1.2;
      out[a + i] += s * 0.55;
    }
  }
  // Grinder sparks: crackle of random clicks through a high-pass, swelling.
  const hp = new Biquad(sr, 'hp', 4500, 0.7);
  for (let i = Math.round(5.1 * sr); i < out.length; i++) {
    const t = i / sr - 5.1; const env = Math.sin(Math.PI * Math.min(1, t / 0.85));
    const click = r() < 0.02 ? (r() * 2 - 1) * 3 : 0;
    out[i] += hp.run(click + (r() * 2 - 1) * 0.15) * env * 0.5;
  }
  return masterMono(out, 0.7);
}

/** A wave slapping the hull: a hollow low thump + a short wash of spray. */
function hullSlap(v: number, sr: number): Float32Array {
  const r = rng(300 + v); const sec = 0.7; const out = mono(sec, sr);
  const f = [95, 120, 80, 140][v % 4]; const low = new Biquad(sr, 'bp', f * 2, 1.5);
  const spray = new Biquad(sr, 'hp', 2500, 0.6);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const thump = Math.sin(2 * Math.PI * f * t * (1 - 0.2 * t)) * Math.exp(-t / 0.07) + low.run(r() * 2 - 1) * Math.exp(-t / 0.05) * 0.6;
    const wash = spray.run(r() * 2 - 1) * Math.exp(-Math.max(0, t - 0.04) / 0.18) * Math.min(1, t / 0.04) * 0.35;
    out[i] = thump + wash;
  }
  return fades(masterMono(out, 0.8), sr, 0.002, 0.05);
}

function click(sr: number, r: () => number, f: number, dec: number, vol = 1): Float32Array { const n = noiseHit(sr, r, f, 3, dec * 6, dec); for (let i = 0; i < n.length; i++) n[i] *= vol; return n; }
function addAt(dst: Float32Array, src: Float32Array, t: number, sr: number, g = 1): void { const a = Math.round(t * sr); for (let i = 0; i < src.length && a + i < dst.length; i++) dst[a + i] += src[i] * g; }
function tone(sr: number, f: number, sec: number, dec: number): Float32Array { const o = mono(sec, sr); for (let i = 0; i < o.length; i++) o[i] = Math.sin(2 * Math.PI * f * i / sr) * Math.exp(-(i / sr) / dec); return o; }

function ui(id: 'ui_open' | 'ui_close' | 'ui_tab' | 'ui_buy' | 'ui_craft', sr: number): Float32Array {
  const r = rng(id.length * 7 + 3);
  switch (id) {
    case 'ui_open': { // canvas flap + wood knock
      const o = mono(0.35, sr); const w = noiseHit(sr, r, 900, 0.7, 0.25, 0.06);
      for (let i = 0; i < w.length; i++) w[i] *= Math.min(1, i / (sr * 0.03));
      addAt(o, w, 0, sr, 0.5); addAt(o, click(sr, r, 650, 0.012, 1.2), 0.07, sr); addAt(o, tone(sr, 220, 0.2, 0.05), 0.07, sr, 0.4);
      return fades(masterMono(o, 0.6), sr);
    }
    case 'ui_close': { const o = mono(0.25, sr); addAt(o, click(sr, r, 500, 0.012, 1.2), 0, sr); addAt(o, tone(sr, 170, 0.2, 0.04), 0, sr, 0.45); addAt(o, noiseHit(sr, r, 700, 0.7, 0.15, 0.04), 0.02, sr, 0.3); return fades(masterMono(o, 0.55), sr); }
    case 'ui_tab': { const o = mono(0.12, sr); addAt(o, click(sr, r, 2200, 0.006), 0, sr); addAt(o, tone(sr, 1300, 0.1, 0.02), 0, sr, 0.25); return fades(masterMono(o, 0.45), sr); }
    case 'ui_buy': { // coin clink + latch
      const o = mono(0.6, sr); addAt(o, click(sr, r, 800, 0.015, 1), 0, sr);
      for (const [t, f] of [[0.05, 2350], [0.13, 3100]] as const) { const p = mono(0.45, sr); for (let i = 0; i < p.length; i++) { const tt = i / sr; p[i] = (Math.sin(2 * Math.PI * f * tt) + 0.4 * Math.sin(2 * Math.PI * f * 2.7 * tt)) * Math.exp(-tt / 0.12); } addAt(o, p, t, sr, 0.5); }
      return fades(masterMono(o, 0.6), sr);
    }
    case 'ui_craft': { // ratchet: quick train of clicks
      const o = mono(0.4, sr); for (let k = 0; k < 6; k++) addAt(o, click(sr, r, 2600 - k * 120, 0.005), k * 0.045, sr, 1 - k * 0.08);
      addAt(o, tone(sr, 330, 0.25, 0.06), 0.27, sr, 0.35); return fades(masterMono(o, 0.6), sr);
    }
  }
}

/** Magazine reload foley: release, mag out (slide + clatter), mag in (seat), charging handle pull + slam. */
function magReload(kind: 'smg' | 'ar', sr: number): Float32Array {
  const r = rng(kind === 'smg' ? 61 : 67); const sec = kind === 'smg' ? 2.3 : 2.5; const o = mono(sec, sr);
  const metal = (t: number, f: number, g: number) => { addAt(o, click(sr, r, f, 0.01, 1), t, sr, g); const p = tone(sr, f * 0.62, 0.12, 0.025); addAt(o, p, t, sr, g * 0.25); };
  const slide = (t: number, d: number, f: number, g: number) => { const s = noiseHit(sr, r, f, 1.2, d, d); for (let i = 0; i < s.length; i++) s[i] *= Math.sin(Math.PI * i / s.length); addAt(o, s, t, sr, g); };
  const k = kind === 'smg' ? 0.92 : 1;
  metal(0.12 * k, 2400, 0.7);               // release button
  slide(0.18 * k, 0.16, 1500, 0.5);         // mag slides out
  metal(0.36 * k, 1100, 0.45);              // clear of the well
  slide(0.95 * k, 0.12, 1800, 0.45);        // new mag in
  metal(1.1 * k, 900, 1.0); metal(1.13 * k, 1900, 0.6); // seat
  slide(1.62 * k, 0.09, 2400, 0.4);         // handle pull
  metal(1.7 * k, 1500, 0.8);
  metal(1.86 * k, 1200, 1.1); metal(1.875 * k, 2600, 0.5); // forward slam
  return fades(masterMono(o, 0.8), sr);
}

export function renderSfx(id: SfxId, sr: number): Float32Array {
  if (id.startsWith('bark_')) { const [, kind, v] = id.split('_'); return bark(kind as BarkKind, +v, sr); }
  if (id.startsWith('hull_')) return hullSlap(+id.slice(5), sr);
  switch (id) {
    case 'raid_horn': return horn(sr, [[110, 0, 1.4], [138.6, 0, 1.4], [110, 1.75, 1.4], [138.6, 1.75, 1.4], [98, 3.5, 2.2], [123.5, 3.5, 2.2]], 6.3, 1600);
    case 'patrol_horn': return horn(sr, [[155, 0, 0.55], [196, 0, 0.55], [155, 0.75, 1.1], [196, 0.75, 1.1]], 2.4, 1100);
    case 'craft_loop': return craftLoop(sr);
    case 'reload_smg': return magReload('smg', sr);
    case 'reload_ar': return magReload('ar', sr);
    default: return ui(id as 'ui_open', sr);
  }
}

export function allSfxIds(): SfxId[] {
  const ids: SfxId[] = [];
  for (const k of BARK_KINDS) for (let v = 0; v < BARK_VARIANTS; v++) ids.push(`bark_${k}_${v}`);
  for (let v = 0; v < 4; v++) ids.push(`hull_${v}`);
  ids.push('raid_horn', 'patrol_horn', 'craft_loop', 'ui_open', 'ui_close', 'ui_tab', 'ui_buy', 'ui_craft', 'reload_smg', 'reload_ar');
  return ids;
}
