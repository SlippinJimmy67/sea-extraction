/** OWNER: polish5. Renders procedural music / sfx off the main thread (see compose.ts, sfxSynth.ts). */
import { composePiece, MUSIC_SR, type PieceId } from './compose';
import { renderSfx, type SfxId } from './sfxSynth';

self.onmessage = (ev: MessageEvent<{ kind: 'music' | 'sfx'; id: string; sr: number }>) => {
  const { kind, id: name, sr } = ev.data; const id = `${kind}:${name}`; // answered under the requester's key
  try {
    if (kind === 'music') { const s = composePiece(name as PieceId); (self as unknown as Worker).postMessage({ id, sr: MUSIC_SR, chans: [s.L, s.R] }, [s.L.buffer, s.R.buffer]); }
    else { const m = renderSfx(name as SfxId, sr); (self as unknown as Worker).postMessage({ id, sr, chans: [m] }, [m.buffer]); }
  } catch (e) { (self as unknown as Worker).postMessage({ id, error: String(e) }); }
};
