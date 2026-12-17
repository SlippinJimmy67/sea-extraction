/** OWNER: progression worker (round 3). Raid log rows (stash screen + radio board). */
import { RAID, type ProgView, type RaidLogEntry } from '@shared/progression';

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

/** econ5: one line under the stash's "at risk" box: new-player shield, or today's per-victim raid cap. */
export function raidGuardHtml(g: ProgView['raidGuard']): string {
  if (!g) return '';
  const st = (on: boolean) => `style="font-size:13px;margin:6px 0 4px;padding:5px 8px;border-left:3px solid ${on ? 'var(--teal)' : 'var(--ink-faint)'};background:rgba(14,20,24,.6);color:var(--ink-dim)"`;
  if (g.shieldS > 0) {
    const h = Math.floor(g.shieldS / 3600), m = Math.ceil((g.shieldS % 3600) / 60);
    return `<div class="pg-guard on" ${st(true)}>New-player shield · ${h ? `${h} h ` : ''}${m} min left (or until you build the Brass bench). Raiding someone drops it.</div>`;
  }
  if (g.capped) return `<div class="pg-guard on" ${st(true)}>Raid-capped for today · ${g.raids}/${g.maxRaids} raids or ${Math.round(RAID.DAILY_LOSS * 100)}% taken in 24 h</div>`;
  return `<div class="pg-guard" ${st(false)}>Raids today ${g.raids}/${g.maxRaids} · at most ${g.budget} more value can be taken in 24 h · raiders need a Pry Bar; your gate and walls buy time</div>`;
}
