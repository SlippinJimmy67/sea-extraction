/**
 * POI prop grounding (first15): every placed prop rests on its support (terrain, cave floor, deck, floor).
 *  - rigid props: the base may not float more than 0.15 m above the support at its centre, nor sink more than
 *    0.15 m below it (props deliberately set into the ground use the drape list or a known exception);
 *  - draped props (sandbag walls, palisades, fences): the support change across the footprint stays within DRAPE_MAX,
 *    i.e. no stake or bag hangs over a drop.
 * Prints the offenders; `--all` lists every one instead of the first 25.
 */
import { POI_PIECES, footprintOf, pieceRest, PROPS_GROUNDED } from '../../shared/pois';
import { DRAPE_KEYS, DRAPE_MAX, GROUND_SKIP, propSupport } from '../../shared/propGround';
import { check, finish } from './_util';

console.log('prop-grounding');
const TOL = 0.15;
const SKIP = GROUND_SKIP;
const floating: string[] = [], sunk: string[] = [], hanging: string[] = [];
let n = 0, nd = 0;
for (const p of POI_PIECES) {
  if (SKIP.test(p.key)) continue;
  const [ex, ez] = footprintOf(p.key); const c = Math.cos(p.rotY), s = Math.sin(p.rotY);
  const at = (lx: number, lz: number): [number, number] => [p.x + (lx * c + lz * s) * p.scale, p.z + (-lx * s + lz * c) * p.scale];
  const tag = `${p.poi}/${p.key} @ ${p.x.toFixed(1)},${p.y.toFixed(2)},${p.z.toFixed(1)}`;
  if (DRAPE_KEYS.has(p.key)) {
    nd++;
    const c0 = propSupport(p.x, p.z, p.y); let worst = 0;
    for (let i = 0; i <= 8; i++) for (const fz of [-0.8, 0.8]) {
      const [x, z] = at(-ex * 0.9 + (i / 8) * ex * 1.8, ez * fz);
      worst = Math.max(worst, Math.abs(propSupport(x, z, p.y) - c0));
    }
    if (worst > DRAPE_MAX) hanging.push(`${tag}: support drops ${worst.toFixed(2)} m across it`);
    continue;
  }
  n++;
  // support under the footprint: the highest of centre + 4 inner corners (a box on a slope rests on its uphill side)
  // floating: the sim's own ground query (its colliders sit above its base, so they never count)
  let top = -Infinity;
  for (const [fx, fz] of [[0, 0], [-0.7, -0.7], [0.7, -0.7], [0.7, 0.7], [-0.7, 0.7]]) { const [x, z] = at(ex * fx, ez * fz); top = Math.max(top, propSupport(x, z, p.y - 0.2)); }
  if (p.y - top > TOL) { floating.push(`${tag}: ${(p.y - top).toFixed(2)} m above its support`); continue; }
  // sunk: support (other than its own colliders) up to 0.6 m over its base; rock high overhead (arches, cave roof) is not support
  const rest = pieceRest(p, p.x, p.z, p.y + 0.6);
  if (rest - p.y > TOL) sunk.push(`${tag}: ${(rest - p.y).toFixed(2)} m below its support`);
}
const all = process.argv.includes('--all');
if (process.argv.includes('--moved')) for (const m of PROPS_GROUNDED) console.log(`    moved: ${m.poi}/${m.key} @ ${m.x},${m.y},${m.z} by ${m.dx},${m.dy},${m.dz}`);
console.log(`  ${PROPS_GROUNDED.length} props re-seated by the grounding pass`);
for (const [name, list] of [['floating', floating], ['sunk', sunk], ['hanging (drape)', hanging]] as const) for (const l of all ? list : list.slice(0, 25)) console.log(`    ${name}: ${l}`);
check(floating.length === 0, `no rigid prop floats > ${TOL} m above its support (${floating.length} of ${n})`);
check(sunk.length === 0, `no rigid prop is buried in its support (${sunk.length} of ${n})`);
check(hanging.length === 0, `no draped prop (sandbags / stakes / fences) hangs over a drop > ${DRAPE_MAX} m (${hanging.length} of ${nd})`);
finish('prop-grounding');
process.exit(process.exitCode ?? 0);
