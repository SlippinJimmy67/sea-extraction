/**
 * OWNER: polish5. Saltwake's score, composed in code (no samples, nothing to license). D minor / Aeolian, 80 BPM,
 * nylon-string plucks, a soft saw pad, a reed lead (concertina / whistle colour) and frame drums.
 *
 *  - menu   : the theme. 16 bars, the melody over Dm F C Dm | Bb F Gm A (48 s loop).
 *  - calm   : sailing layer. Pad + sparse plucked arpeggios + bass over Dm Bb F C | Dm Gm Bb A (48 s loop).
 *  - combat : drums + driving low ostinato + tremolo on the same 16 bars, sample-aligned with `calm` so the player
 *             crossfades them on the combat state without a seam.
 *  - extract: 5 s sting (minor → D major resolve, bell) when a trip is banked.
 *  - raid   : 4 s alarm stinger (timpani + diminished brass stab).
 *
 * Every piece is deterministic (seeded) and rendered offline (worker in the browser, node in tools/).
 */
import { type Stereo, stereo, rng, hz, pluck, padVoice, leadVoice, bell, drum, noiseHit, mixIn, mixInLoop, reverb, addStereo, master, Biquad } from './dsp';

export type PieceId = 'menu' | 'calm' | 'combat' | 'extract' | 'raid';
export const MUSIC_SR = 22050;
const BPM = 80; const BEAT = 60 / BPM; const BAR = BEAT * 4;
export const LOOP_SEC = BAR * 16;

type Chord = number[]; // [bass, t1, t2, t3] (MIDI)
const C_: Record<string, Chord> = {
  Dm: [50, 57, 62, 65], Bb: [46, 58, 62, 65], F: [41, 57, 60, 65], C: [48, 55, 60, 64],
  Gm: [43, 58, 62, 67], A: [45, 57, 61, 64], Dmaj: [50, 57, 62, 66],
};
const GAME_PROG = ['Dm', 'Bb', 'F', 'C', 'Dm', 'Gm', 'Bb', 'A'];
const MENU_PROG = ['Dm', 'F', 'C', 'Dm', 'Bb', 'F', 'Gm', 'A'];

const at = (sec: number, sr: number) => Math.round(sec * sr);

function padBed(bus: Stereo, prog: string[], r: () => number, vol: number, cutoff: number): void {
  const sr = bus.sr;
  prog.forEach((name, ci) => {
    const ch = C_[name]; const t0 = ci * BAR * 2;
    ch.slice(1).forEach((m, k) => mixInLoop(bus, padVoice(hz(m), BAR * 2 - 0.4, sr, r, cutoff, 1.4, 1.2), at(t0, sr), vol, (k - 1) * 0.5));
  });
}

function bassLine(bus: Stereo, prog: string[], vol: number, everyBeat: number[]): void {
  const sr = bus.sr;
  prog.forEach((name, ci) => {
    const f = hz(C_[name][0] - 12 < 36 ? C_[name][0] : C_[name][0] - 12);
    for (let bar = 0; bar < 2; bar++) for (const b of everyBeat) {
      const len = 1.6; const n = new Float32Array(Math.ceil((len + 0.6) * sr));
      for (let i = 0; i < n.length; i++) { const t = i / sr; n[i] = (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t)) * Math.min(1, t / 0.02) * Math.exp(-t / 0.9); }
      mixInLoop(bus, n, at(ci * BAR * 2 + bar * BAR + b * BEAT, sr), vol, 0);
    }
  });
}

function arpeggio(bus: Stereo, prog: string[], r: () => number, vol: number, pattern: (number | null)[], bright: number): void {
  const sr = bus.sr;
  prog.forEach((name, ci) => {
    const ch = C_[name]; const tones = [ch[1], ch[2], ch[3], ch[1] + 12, ch[2] + 12];
    for (let bar = 0; bar < 2; bar++) pattern.forEach((p, k) => {
      if (p === null) return;
      const t = ci * BAR * 2 + bar * BAR + k * BEAT / 2 + (r() - 0.5) * 0.012; // humanised
      const v = vol * (k % 4 === 0 ? 1 : 0.72) * (0.85 + r() * 0.3);
      mixInLoop(bus, pluck(hz(tones[p] + 12), 2.4, sr, r, bright, 0.9965), at(t, sr), v, (p - 2) * 0.25);
    });
  });
}

/** 48 s sailing bed. */
function calm(): Stereo {
  const r = rng(11); const bus = stereo(LOOP_SEC, MUSIC_SR);
  padBed(bus, GAME_PROG, r, 0.16, 650);
  bassLine(bus, GAME_PROG, 0.32, [0]);
  arpeggio(bus, GAME_PROG, r, 0.3, [0, null, 2, 1, null, 3, 2, null], 0.35);
  // A few high bell drops, like rigging in the wind.
  for (const [bar, m] of [[3, 81], [7, 77], [11, 81], [15, 76]] as const) mixInLoop(bus, bell(hz(m), 3.5, MUSIC_SR, 0.5), at(bar * BAR + BEAT * 2.5, MUSIC_SR), 0.18, 0.4);
  addStereo(bus, reverb(bus, 0.86, 0.4, 0.35, 0, true), 1, true);
  return master(bus, 0.7);
}

/** 48 s combat layer (plays over `calm`). */
function combat(): Stereo {
  const r = rng(23); const bus = stereo(LOOP_SEC, MUSIC_SR); const sr = MUSIC_SR;
  const lowTom = drum(sr, r, 130, 52, 0.7, 0.3); const hiTom = drum(sr, r, 210, 120, 0.4, 0.45);
  const rim = noiseHit(sr, r, 2400, 1.6, 0.18, 0.035); const shaker = noiseHit(sr, r, 7000, 0.9, 0.08, 0.018, 'hp');
  for (let bar = 0; bar < 16; bar++) {
    const b0 = bar * BAR;
    // Frame drum pattern (8ths): X . . X . X . .  with a fill every 4th bar.
    const hits = bar % 4 === 3 ? [0, 3, 5, 6, 7] : [0, 3, 5];
    for (const k of hits) mixInLoop(bus, k >= 6 ? hiTom : lowTom, at(b0 + k * BEAT / 2, sr), k === 0 ? 0.9 : 0.62, k >= 6 ? 0.3 : -0.1);
    for (const k of [2, 6]) mixInLoop(bus, rim, at(b0 + k * BEAT / 2, sr), 0.32, 0.2);
    for (let k = 0; k < 16; k++) mixInLoop(bus, shaker, at(b0 + k * BEAT / 4, sr), k % 4 === 0 ? 0.13 : 0.07, -0.35);
  }
  // Low ostinato (8ths): root root fifth root ... through a dark filter.
  GAME_PROG.forEach((name, ci) => {
    const root = C_[name][0] - 12; const pat = [0, 0, 7, 0, 0, 12, 7, 0];
    for (let bar = 0; bar < 2; bar++) pat.forEach((iv, k) => {
      const f = hz(root + iv); const len = BEAT / 2 * 0.9; const n = new Float32Array(Math.ceil((len + 0.1) * sr));
      const lp = new Biquad(sr, 'lp', 520, 1.2); let ph = 0;
      for (let i = 0; i < n.length; i++) { const t = i / sr; ph += f / sr; ph -= Math.floor(ph); n[i] = lp.run(ph * 2 - 1) * Math.min(1, t / 0.006) * (t < len ? 1 : Math.exp(-(t - len) / 0.02)); }
      mixInLoop(bus, n, at(ci * BAR * 2 + bar * BAR + k * BEAT / 2, sr), k === 0 ? 0.5 : 0.36, 0);
    });
    // Tremolo strings on the chord's 3rd + 5th, an octave up.
    for (const [m, pan] of [[C_[name][2] + 12, -0.4], [C_[name][3] + 12, 0.4]] as const) {
      const v = padVoice(hz(m), BAR * 2 - 0.2, sr, r, 2200, 0.3, 0.4, 0.003);
      for (let i = 0; i < v.length; i++) v[i] *= 0.6 + 0.4 * Math.sin(2 * Math.PI * (BPM / 60 * 4) * (i / sr));
      mixInLoop(bus, v, at(ci * BAR * 2, sr), 0.09, pan);
    }
  });
  addStereo(bus, reverb(bus, 0.78, 0.45, 0.2, 0, true), 1, true);
  return master(bus, 0.75);
}

/** 48 s menu theme. */
function menu(): Stereo {
  const r = rng(5); const bus = stereo(LOOP_SEC, MUSIC_SR); const sr = MUSIC_SR;
  padBed(bus, MENU_PROG, r, 0.15, 800);
  bassLine(bus, MENU_PROG, 0.3, [0, 2.5]);
  arpeggio(bus, MENU_PROG, r, 0.24, [0, 2, 3, 2, 1, 2, 3, null], 0.45);
  // Melody (MIDI, start beat, beats).
  const mel: [number, number, number][] = [
    [69, 0, 1.5], [67, 1.5, 0.5], [65, 2, 1], [64, 3, 1], [62, 4, 3],
    [72, 8, 1.5], [69, 9.5, 0.5], [72, 10, 1], [74, 11, 1], [72, 12, 2], [69, 14, 2],
    [67, 16, 1.5], [69, 17.5, 0.5], [67, 18, 1], [64, 19, 1], [60, 20, 2], [64, 22, 2],
    [65, 24, 1], [64, 25, 1], [62, 26, 2], [62, 28, 3.5],
    [74, 32, 1.5], [72, 33.5, 0.5], [70, 34, 1], [69, 35, 1], [70, 36, 2], [65, 38, 2],
    [69, 40, 1.5], [67, 41.5, 0.5], [65, 42, 1], [67, 43, 1], [69, 44, 3],
    [70, 48, 1], [69, 49, 1], [67, 50, 1], [65, 51, 1], [67, 52, 2], [62, 54, 2],
    [64, 56, 1], [65, 57, 1], [64, 58, 1], [61, 59, 1], [64, 60, 3.5],
  ];
  const lead = stereo(LOOP_SEC, sr);
  for (const [m, b, d] of mel) mixInLoop(lead, leadVoice(hz(m), d * BEAT * 0.92, sr, 0.3, 0.007), at(b * BEAT, sr), 0.34, 0.1);
  addStereo(bus, lead, 1, true);
  addStereo(bus, reverb(bus, 0.88, 0.35, 0.4, 0, true), 1, true);
  return master(bus, 0.72);
}

/** Trip banked: a plucked strum resolving to D major under a bell. */
function extract(): Stereo {
  const r = rng(31); const sr = MUSIC_SR; const bus = stereo(5.5, sr);
  [50, 57, 62, 66, 69, 74].forEach((m, k) => mixIn(bus, pluck(hz(m), 4, sr, r, 0.55, 0.9975), at(0.05 + k * 0.045, sr), 0.4, (k - 2.5) * 0.15));
  [62, 66, 69].forEach((m, k) => mixIn(bus, padVoice(hz(m), 2.2, sr, r, 1100, 0.5, 1.2), 0, 0.15, (k - 1) * 0.4));
  mixIn(bus, bell(hz(86), 4, sr, 0.8), at(0.3, sr), 0.3, 0.3);
  mixIn(bus, bell(hz(81), 4, sr, 0.8), at(0.62, sr), 0.24, -0.3);
  for (const [m, t, d] of [[74, 0.3, 0.28], [78, 0.62, 0.28], [81, 0.95, 1.6]] as const) mixIn(bus, leadVoice(hz(m), d, sr, 0.2, 0.006), at(t, sr), 0.22, 0);
  addStereo(bus, reverb(bus, 0.85, 0.3, 0.35, 0), 1);
  return master(bus, 0.75);
}

/** Raid alarm: timpani + a diminished brass stab that swells and chokes. */
function raid(): Stereo {
  const r = rng(47); const sr = MUSIC_SR; const bus = stereo(4.5, sr);
  const timp = drum(sr, r, 90, 42, 2.2, 0.25, 1.2);
  mixIn(bus, timp, 0, 0.9, -0.1); mixIn(bus, timp, at(0.42, sr), 0.6, 0.1); mixIn(bus, timp, at(1.3, sr), 1, 0);
  for (const [t0, len] of [[0, 0.32], [1.3, 2.4]] as const) {
    for (const m of [38, 50, 53, 56, 62]) {
      const n = new Float32Array(Math.ceil((len + 0.8) * sr)); const lp = new Biquad(sr, 'lp', 400, 0.9); let ph = r();
      for (let i = 0; i < n.length; i++) {
        const t = i / sr; ph += hz(m) * (1 + 0.003 * Math.sin(t * 31)) / sr; ph -= Math.floor(ph);
        lp.set('lp', 300 + 2600 * Math.exp(-t / 0.35) * Math.min(1, t / 0.04) + 500 * Math.min(1, t / len), 0.9);
        n[i] = lp.run(ph * 2 - 1) * Math.min(1, t / 0.02) * (t < len ? 1 : Math.exp(-(t - len) / 0.15));
      }
      mixIn(bus, n, at(t0, sr), 0.2, (m % 3 - 1) * 0.3);
    }
  }
  const trem = padVoice(hz(80), 2.4, sr, r, 3000, 0.4, 0.6, 0.002);
  for (let i = 0; i < trem.length; i++) trem[i] *= 0.5 + 0.5 * Math.sin(2 * Math.PI * 9 * (i / sr));
  mixIn(bus, trem, at(1.3, sr), 0.08, 0.3);
  addStereo(bus, reverb(bus, 0.8, 0.4, 0.3, 0), 1);
  return master(bus, 0.8);
}

export function composePiece(id: PieceId): Stereo {
  switch (id) { case 'menu': return menu(); case 'calm': return calm(); case 'combat': return combat(); case 'extract': return extract(); case 'raid': return raid(); }
}
