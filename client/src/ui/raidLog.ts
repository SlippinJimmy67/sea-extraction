/** OWNER: progression worker (round 3). Raid log rows (stash screen + radio board). */
import type { RaidLogEntry } from '@shared/progression';

function ago(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 90) return 'just now'; if (s < 3600) return `${Math.round(s / 60)} min ago`; if (s < 86400 * 2) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
/** HTML for a raid log (newest first). */
export function raidLogHtml(log: readonly RaidLogEntry[], max = 8): string {
  if (!log.length) return '<div><span>—</span><em style="font-style:normal;color:var(--ink-dim)">No raids yet. Bases can only be raided while their owner is online.</em><b></b></div>';
  return [...log].reverse().slice(0, max).map((e) => {
    const win = (e.role === 'attacker') === (e.result === 'success');
    const what = e.role === 'attacker'
      ? (e.result === 'success' ? `Raided ${e.other}` : e.why === 'offline' ? `Raid on ${e.other} called off (they went offline)` : `Raid on ${e.other} failed${e.why ? ` (${e.why})` : ''}`)
      : (e.result === 'success' ? `${e.other} cracked your vault` : e.why === 'offline' ? `${e.other}'s raid called off (you went offline)` : `Held off ${e.other}${e.why ? ` (${e.why})` : ''}`);
    const val = e.value ? `${e.role === 'defender' && e.result === 'success' ? '−' : '+'}${e.value}` : '';
    return `<div class="${win ? 'win' : 'loss'}"><span>${ago(e.t)}</span><em style="font-style:normal">${what}</em><b>${val}</b></div>`;
  }).join('');
}
