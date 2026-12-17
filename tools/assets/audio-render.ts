/**
 * OWNER: polish5. Render Saltwake's procedural audio (client/src/audio/compose.ts + sfxSynth.ts) to WAV files for
 * review, and print timing / level stats:  npx tsx tools/assets/audio-render.ts [outDir=/tmp/saltwake-audio] [ids...]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { composePiece, MUSIC_SR, type PieceId } from '../../client/src/audio/compose';
import { renderSfx, allSfxIds, type SfxId } from '../../client/src/audio/sfxSynth';

function wav(chans: Float32Array[], sr: number): Buffer {
  const n = chans[0].length, c = chans.length; const b = Buffer.alloc(44 + n * c * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * c * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(c, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * c * 2, 28); b.writeUInt16LE(c * 2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * c * 2, 40);
  for (let i = 0; i < n; i++) for (let k = 0; k < c; k++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(chans[k][i] * 32767))), 44 + (i * c + k) * 2);
  return b;
}
function stats(x: Float32Array): string {
  let pk = 0, sq = 0, nan = 0; for (const v of x) { if (!Number.isFinite(v)) nan++; pk = Math.max(pk, Math.abs(v)); sq += v * v; }
  return `peak ${pk.toFixed(2)} rms ${Math.sqrt(sq / x.length).toFixed(3)}${nan ? ` NaN×${nan}` : ''}`;
}
const out = process.argv[2] ?? '/tmp/saltwake-audio'; mkdirSync(out, { recursive: true });
const only = process.argv.slice(3);
for (const id of ['menu', 'calm', 'combat', 'extract', 'raid'] as PieceId[]) {
  if (only.length && !only.includes(id)) continue;
  const t = performance.now(); const s = composePiece(id); const ms = performance.now() - t;
  writeFileSync(join(out, `music_${id}.wav`), wav([s.L, s.R], MUSIC_SR));
  console.log(`music_${id}  ${(s.L.length / MUSIC_SR).toFixed(1)} s  ${ms.toFixed(0)} ms  ${stats(s.L)}`);
}
for (const id of allSfxIds() as SfxId[]) {
  if (only.length && !only.includes(id)) continue;
  const t = performance.now(); const s = renderSfx(id, 44100); const ms = performance.now() - t;
  writeFileSync(join(out, `${id}.wav`), wav([s], 44100));
  console.log(`${id}  ${(s.length / 44100).toFixed(2)} s  ${ms.toFixed(0)} ms  ${stats(s)}`);
}
