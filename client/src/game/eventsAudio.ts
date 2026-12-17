/**
 * OWNER: events worker (events6). Procedural sounds for world events, rendered once on first use with the shared
 * synth helpers (client/src/audio/dsp.ts): a radio squelch + crackle under every announcement, a short music sting per
 * event kind, distant thunder for squall lightning. Played on the shared AudioContext at the player's volume settings.
 */
import { getAudioContext } from '../assets/loader';
import { loadSettings } from '../ui/settings';
import { mono, rng, hz, Biquad, bell, drum, leadVoice, noiseHit, adsr, fades, masterMono } from '../audio/dsp';
import type { EventKind } from '@shared/events';

const SR = 22050;
type Sound = 'radio' | 'thunder' | `sting_${EventKind}`;
const cache = new Map<Sound, Float32Array>();

function mixAt(dst: Float32Array, src: Float32Array, at: number, g = 1): void {
  const o = Math.floor(at * SR); for (let i = 0; i < src.length && o + i < dst.length; i++) dst[o + i] += src[i] * g;
}

/** Squelch click, band-limited static with crackle pops, two short call tones, squelch tail. */
function radio(): Float32Array {
  const r = rng(71); const out = mono(1.25, SR);
  const bp = new Biquad(SR, 'bp', 1800, 0.9), hp = new Biquad(SR, 'hp', 350);
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const env = t < 0.05 ? t / 0.05 : t > 1.05 ? Math.max(0, 1 - (t - 1.05) / 0.2) : 0.55 + 0.15 * Math.sin(t * 37);
    let s = bp.run(r() * 2 - 1) * 0.9 * env;
    if (r() < 0.0035) s += (r() * 2 - 1) * 2.2; // crackle pops
    out[i] = hp.run(s);
  }
  mixAt(out, noiseHit(SR, r, 2600, 1.2, 0.06, 0.012), 0, 2.2);      // squelch open
  for (const [at, m] of [[0.18, 81], [0.34, 86]] as const) {
    const tone = mono(0.12, SR); for (let i = 0; i < tone.length; i++) { const t = i / SR; tone[i] = Math.sin(2 * Math.PI * hz(m) * t) * adsr(t, 0.1, 0.005, 0.02, 0.8, 0.01) * 0.5; }
    mixAt(out, tone, at, 0.9);
  }
  mixAt(out, noiseHit(SR, r, 2200, 1.0, 0.09, 0.02), 1.16, 1.8);     // squelch close
  return masterMono(fades(out, SR), 0.55);
}

/** Short motif per kind: barge = low brass call, drop = rising whistle, buoy = two bells, squall = drum swell, flare = alarm pip. */
function sting(kind: EventKind): Float32Array {
  const r = rng(kind.length * 31 + 5); const out = mono(3.2, SR);
  switch (kind) {
    case 'barge':
      mixAt(out, leadVoice(hz(45), 0.55, SR, 0.9, 0.004, 0.08, 0.3), 0, 0.9);
      mixAt(out, leadVoice(hz(50), 0.9, SR, 0.9, 0.006, 0.08, 0.5), 0.6, 0.9);
      mixAt(out, drum(SR, r, 90, 45, 1.2, 0.2), 0, 0.7); mixAt(out, drum(SR, r, 90, 45, 1.2, 0.2), 0.6, 0.6);
      break;
    case 'drop':
      for (const [i, m] of [69, 72, 76, 81].entries()) mixAt(out, leadVoice(hz(m), 0.22, SR, 0.15, 0.01, 0.03, 0.2), i * 0.16, 0.6);
      mixAt(out, bell(hz(93), 1.6, SR, 0.6), 0.64, 0.6);
      break;
    case 'buoy':
      mixAt(out, bell(hz(76), 2.6, SR), 0, 0.9); mixAt(out, bell(hz(71), 2.6, SR), 0.42, 0.8);
      break;
    case 'squall': {
      const rumble = noiseHit(SR, r, 90, 0.7, 3.0, 1.4, 'lp');
      for (let i = 0; i < rumble.length; i++) rumble[i] *= Math.min(1, i / SR / 0.8);
      mixAt(out, rumble, 0, 2.2);
      mixAt(out, drum(SR, r, 70, 38, 1.6, 0.3), 0.9, 1.0);
      mixAt(out, leadVoice(hz(50), 1.4, SR, 0.5, 0.01, 0.4, 0.6), 0.3, 0.5);
      break;
    }
    case 'flare':
      for (let k = 0; k < 3; k++) mixAt(out, leadVoice(hz(84), 0.09, SR, 0.6, 0, 0.005, 0.04), k * 0.16, 0.6);
      break;
  }
  return masterMono(fades(out, SR, 0.004, 0.3), 0.7);
}

/** Thunder: a crack and a long low rumble. */
function thunder(): Float32Array {
  const r = rng(13); const out = mono(4.5, SR);
  mixAt(out, noiseHit(SR, r, 1800, 0.6, 0.4, 0.08), 0, 1.0);
  const lp = new Biquad(SR, 'lp', 160, 0.7);
  for (let i = 0; i < out.length; i++) { const t = i / SR; out[i] += lp.run(r() * 2 - 1) * 2.4 * Math.min(1, t / 0.25) * Math.exp(-t / 1.6) * (0.75 + 0.25 * Math.sin(t * 9)); }
  return masterMono(fades(out, SR), 0.8);
}

function render(s: Sound): Float32Array {
  let b = cache.get(s); if (b) return b;
  b = s === 'radio' ? radio() : s === 'thunder' ? thunder() : sting(s.slice(6) as EventKind);
  cache.set(s, b); return b;
}

/** Play an event sound (bus: music for stings, voice for the radio, sfx for thunder). Silently skipped before audio unlocks. */
export function eventSound(s: Sound, vol = 1, delay = 0): void {
  try {
    const ctx = getAudioContext(); if (ctx.state !== 'running') return;
    const st = loadSettings();
    const bus = s.startsWith('sting_') ? st.music : s === 'radio' ? st.voice : st.sfx;
    const data = render(s);
    const buf = ctx.createBuffer(1, data.length, SR); buf.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const g = ctx.createGain(); g.gain.value = vol * st.volume * bus;
    src.connect(g); g.connect(ctx.destination); src.start(ctx.currentTime + delay);
  } catch { /* audio unavailable */ }
}
