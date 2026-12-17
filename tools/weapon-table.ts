/**
 * Prints the weapon balance table (docs/WEAPONS.md): shots / TTK against 100 HP (no armour) and the coachgun's
 * expected pellet damage by range, hip vs ADS (Monte Carlo through the real spread + hitbox code).
 *   npx tsx tools/weapon-table.ts
 */
import { ITEMS, falloffMul, rangeNote, boltFlight, type WeaponStats } from '../shared/items';
import { createPlayer } from '../shared/sim/player';
import { spreadDir } from '../shared/sim/weapons';
import { traceRay, playerHitbox } from '../shared/sim/hitscan';
import type { Vec3 } from '../shared/sim/math';

const HP = 100;
const ttk = (shots: number, w: WeaponStats) => (shots - 1) * (60 / w.rpm);
const rows: string[] = [];
rows.push('| Weapon | Dmg | RPM | Mag | Body shots | Body TTK | Head shots | Head TTK | Spread hip / ADS (rad) | Move | Falloff (m) | Bench tooltip | ADS FOV |');
rows.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const id of ['pipe_pistol', 'revolver', 'smg', 'shotgun', 'rifle', 'ar', 'harpoon', 'machete']) {
  const w = ITEMS[id].weapon!;
  const per = w.damage * w.pellets;
  const body = Math.ceil(HP / w.damage / (w.pellets > 1 ? w.pellets : 1));
  const head = Math.ceil(HP / (w.damage * w.headMul) / (w.pellets > 1 ? w.pellets : 1));
  rows.push(`| ${ITEMS[id].name} | ${w.damage}${w.pellets > 1 ? `×${w.pellets}` : ''} | ${w.rpm} | ${w.mag || '-'} | ${body} | ${ttk(body, w).toFixed(2)} s | ${head} | ${ttk(head, w).toFixed(2)} s | ${w.spreadHip} / ${w.spreadAim} | ${w.moveSpread} | ${w.falloff0}→${w.falloff1} (×${w.minMul}) | ${rangeNote(w)} | ${w.adsFov}${w.scope ? ' scope' : ''} |`);
  void per;
}
console.log(rows.join('\n'));

// Harpoon bolt flight (econ5): real drop, no laser.
const hp = ITEMS.harpoon.weapon!;
console.log(`\n| Harpoon bolt (${hp.projSpeed} m/s, g ${hp.projGravity} m/s²) | 25 m | 50 m | 100 m | 150 m |\n|---|---|---|---|---|`);
console.log(`| Flight time / drop (fired level) | ${[25, 50, 100, 150].map((d) => { const f = boltFlight(hp, d); return `${f.t.toFixed(2)} s / ${f.drop.toFixed(1)} m`; }).join(' | ')} |`);

// Coachgun pellets vs range.
const sg = ITEMS.shotgun.weapon!;
const O: Vec3 = [0, 0, 0], D: Vec3 = [0, 0, 0], PD: Vec3 = [0, 0, 0];
console.log('\n| Coachgun range | Hip: avg dmg / kill % | ADS: avg dmg / kill % |\n|---|---|---|');
for (const r of [3, 5, 6, 8, 10, 15, 20]) {
  const res: string[] = [];
  for (const aim of [false, true]) {
    const p = createPlayer(1, 0, 0); p.aim = aim; p.bloom = 0;
    const t = createPlayer(2, -1800, -1800 + r); t.y = 0; const box = playerHitbox(t, new Map());
    let tot = 0, kills = 0; const N = 2000;
    for (let i = 0; i < N; i++) {
      O[0] = -1800; O[1] = 1.2; O[2] = -1800; D[0] = 0; D[1] = 0; D[2] = 1;
      let dmg = 0;
      for (let k = 0; k < sg.pellets; k++) {
        spreadDir(p, sg, i + 1, k, D, PD, i * 7919 + 13);
        const h = traceRay(O[0], O[1], O[2], PD[0], PD[1], PD[2], sg.range, { players: [{ id: 2, box }], boats: [], waveT: 0 });
        if (h.kind === 'player') dmg += sg.damage * falloffMul(sg, h.t) * (h.head ? sg.headMul : 1);
      }
      tot += dmg; if (dmg >= HP) kills++;
    }
    res.push(`${(tot / N).toFixed(0)} / ${((kills / N) * 100).toFixed(0)}%`);
  }
  console.log(`| ${r} m | ${res[0]} | ${res[1]} |`);
}
