/**
 * OWNER: bots worker (round 3). Navigation for pirate bots: a layered 1 m grid over one garrison area (islands,
 * POI structures, ramps, wall walks, rig decks) with lazily validated edges, ladder links, A* and path smoothing,
 * plus precomputed cover points.
 *
 * Nodes: every cell holds up to NAV_LEVELS floors (terrain above the sea, walkable structure tops), each one tested
 * for body clearance (static structure, solid scatter, ceilings) with the same helpers the player sim uses. An edge
 * between neighbouring floors is valid if a body can walk it: the segment is replayed in 0.34 m steps with
 * `groundHeight` (step up <= 0.55 m, no drops > 0.6 m, never into water, never through a wall). Edges are computed
 * the first time A* touches them and cached (2 bits per direction), so building a grid is cheap.
 *
 * Pure function of the shared world (runs in Node and in the in-browser offline server).
 */
import { sampleHeight } from '../world';
import { collidersNear, type Collider } from '../scatter';
import { staticCollidersNear, colliderTopAt, LADDERS, type StaticCollider } from '../pois';
import { bodyBlocked, structureCeiling, raycastStructures } from '../sim/staticWorld';
import { groundHeight } from '../sim/player';
import { ladderExitTop, LADDER } from '../sim/ladder';
import { caveRoofTop } from '../sim/caveRoof'; // cave4

export const NAV_LEVELS = 4;
/** Lowest walkable terrain (m, still water level 0): anything deeper counts as sea. */
export const NAV_SEA = -0.25;
const BODY_R = 0.36;
const BODY_H = 1.7;
const STEP_UP = 0.55;
const STEP_DOWN = 0.6;

const DIRS: [number, number][] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

export interface NavPoint { x: number; y: number; z: number; /** Ladder to climb from the previous point (index into LADDERS). */ ladder?: number; up?: boolean; node: number; }
export interface CoverPoint {
  node: number; x: number; y: number; z: number;
  /** Unit direction (x, z) from the point toward the cover (the side it protects). */
  dx: number; dz: number;
  /** Low cover: hides a crouching body, can shoot over it standing. */
  low: boolean;
}
interface Link { to: number; ladder: number; up: boolean; cost: number; }

const scat: Collider[] = [];
const stat: StaticCollider[] = [];

export class NavGrid {
  readonly nx: number; readonly nz: number;
  readonly x0: number; readonly z0: number;
  /** Floor height per node (NaN = none). Node = cell * NAV_LEVELS + level. */
  readonly ny: Float32Array;
  /** Per node: bit d = edge d computed, bit 8 + d = edge d valid. */
  private edges: Uint16Array;
  /** Cells with structure / scatter nearby (edges need the full walk test). */
  private busy: Uint8Array;
  private links = new Map<number, Link[]>();
  readonly covers: CoverPoint[] = [];
  /** Build time (ms) for perf reports. */
  buildMs = 0;
  nodeCount = 0;
  // A* scratch
  private g: Float32Array; private from: Int32Array; private seen: Uint32Array; private closed: Uint32Array; private stamp = 0;
  /** Connected-component label per node, learned from exhausted searches (0 = unknown): unreachable goals fail fast. */
  private comp: Int32Array; private nextComp = 1;
  /** Searches answered by the component labels / run in full (perf). */
  fastFails = 0; searches = 0;
  /** Deterministic A* work counter (node expansions + per-search overhead) for machine-independent budgets. */
  work = 0;

  constructor(x0: number, z0: number, x1: number, z1: number) {
    this.x0 = Math.floor(x0); this.z0 = Math.floor(z0);
    this.nx = Math.max(2, Math.ceil(x1) - this.x0); this.nz = Math.max(2, Math.ceil(z1) - this.z0);
    const n = this.nx * this.nz * NAV_LEVELS;
    this.ny = new Float32Array(n).fill(NaN);
    this.edges = new Uint16Array(n);
    this.busy = new Uint8Array(this.nx * this.nz);
    this.comp = new Int32Array(n);
    this.g = new Float32Array(n); this.from = new Int32Array(n); this.seen = new Uint32Array(n); this.closed = new Uint32Array(n);
    const t0 = now();
    this.build();
    this.buildLadders();
    this.buildCovers();
    this.buildMs = now() - t0;
  }

  // ───────────────────────── geometry helpers ─────────────────────────
  cellX(i: number): number { return this.x0 + i + 0.5; }
  cellZ(j: number): number { return this.z0 + j + 0.5; }
  nodeX(n: number): number { return this.cellX(((n / NAV_LEVELS) | 0) % this.nx); }
  nodeZ(n: number): number { return this.cellZ(((n / NAV_LEVELS / this.nx) | 0)); }
  nodeY(n: number): number { return this.ny[n]; }
  inside(x: number, z: number): boolean { return x >= this.x0 && z >= this.z0 && x < this.x0 + this.nx && z < this.z0 + this.nz; }

  private build(): void {
    const ys: number[] = [];
    for (let j = 0; j < this.nz; j++) for (let i = 0; i < this.nx; i++) {
      const x = this.cellX(i), z = this.cellZ(j);
      const cell = j * this.nx + i;
      ys.length = 0;
      const th = sampleHeight(x, z);
      if (th >= NAV_SEA && terrainSlope(x, z) <= 1.05) ys.push(th);
      staticCollidersNear(x, z, 2.0, stat);
      if (stat.length) this.busy[cell] = 1;
      for (const c of stat) { if (!c.walk) continue; const t = colliderTopAt(c, x, z); if (t > -Infinity && t > th + 0.05) ys.push(t); }
      { const rt = caveRoofTop(x, z); if (rt > th + 0.5) ys.push(rt); } // cave4: summit over the cave
      collidersNear(x, z, 1.6, scat);
      if (scat.length) this.busy[cell] = 1;
      if (!ys.length) continue;
      ys.sort((a, b) => a - b);
      let lvl = 0; let last = -Infinity;
      for (const cy of ys) {
        if (lvl >= NAV_LEVELS) break;
        const fy = groundHeight(x, z, cy + 0.02, 0.0);
        if (Math.abs(fy - cy) > 0.3 || fy - last < 0.4) continue;
        if (fy < NAV_SEA && fy <= th + 0.02) continue; // sea floor
        if (!this.clear(x, fy, z)) continue;
        this.ny[cell * NAV_LEVELS + lvl] = fy; lvl++; last = fy; this.nodeCount++;
      }
    }
  }

  /** Body clearance at a floor point (structure walls / ceilings, scatter trunks and boulders). */
  private clear(x: number, y: number, z: number): boolean {
    if (bodyBlocked(x, z, BODY_R, y, y + BODY_H, STEP_UP)) return false;
    if (structureCeiling(x, z, 0.3, y + 0.1, y + BODY_H) < Infinity) return false;
    collidersNear(x, z, BODY_R + 0.05, scat);
    for (const c of scat) if (c.y1 > y + 0.35 && c.y0 < y + BODY_H) return false;
    return true;
  }

  private buildLadders(): void {
    LADDERS.forEach((l, i) => {
      if (!this.inside(l.x, l.z)) return;
      const top = ladderExitTop(i); if (top === -Infinity) return;
      const fx = Math.sin(l.face), fz = Math.cos(l.face);
      const foot = this.nearest(l.x - fx * 0.6, l.y0, l.z - fz * 0.6, 1.6, 1.2);
      const head = this.nearest(l.x + fx * LADDER.exit, top, l.z + fz * LADDER.exit, 1.6, 0.5);
      if (foot < 0 || head < 0) return;
      const cost = (top - l.y0) * 1.6 + 3;
      this.addLink(foot, { to: head, ladder: i, up: true, cost });
      this.addLink(head, { to: foot, ladder: i, up: false, cost });
    });
  }
  private addLink(n: number, l: Link): void { let a = this.links.get(n); if (!a) this.links.set(n, (a = [])); a.push(l); }

  /** Cover: nodes with something solid 0.5-1 m away at chest height (crouched body hidden behind it). */
  private buildCovers(): void {
    const taken = new Set<number>();
    for (let cell = 0; cell < this.nx * this.nz; cell++) {
      if (!this.busy[cell]) continue;
      for (let l = 0; l < NAV_LEVELS; l++) {
        const n = cell * NAV_LEVELS + l; const y = this.ny[n]; if (Number.isNaN(y)) continue;
        const x = this.nodeX(n), z = this.nodeZ(n);
        const key = Math.floor(x / 2) * 100003 + Math.floor(z / 2) + Math.floor(y / 2) * 7919;
        if (taken.has(key)) continue;
        let best = -1, bestLow = false;
        for (let d = 0; d < 8; d += 1) {
          const [ddx, ddz] = DIRS[d]; const dl = Math.hypot(ddx, ddz); const ux = ddx / dl, uz = ddz / dl;
          if (!solidAhead(x, y + 0.95, z, ux, uz, 1.1)) continue;
          const low = !solidAhead(x, y + 1.62, z, ux, uz, 1.4);
          if (best < 0 || (low && !bestLow)) { best = d; bestLow = low; }
        }
        if (best < 0) continue;
        const [ddx, ddz] = DIRS[best]; const dl = Math.hypot(ddx, ddz);
        this.covers.push({ node: n, x, y, z, dx: ddx / dl, dz: ddz / dl, low: bestLow });
        taken.add(key);
      }
    }
  }

  // ───────────────────────── queries ─────────────────────────
  /** Nearest node to a point (within r horizontally and maxDy vertically), or -1. */
  nearest(x: number, y: number, z: number, r = 2.5, maxDy = 1.6): number {
    const ci = Math.floor(x - this.x0), cj = Math.floor(z - this.z0);
    const R = Math.ceil(r);
    let best = -1, bd = Infinity;
    for (let j = cj - R; j <= cj + R; j++) {
      if (j < 0 || j >= this.nz) continue;
      for (let i = ci - R; i <= ci + R; i++) {
        if (i < 0 || i >= this.nx) continue;
        const cell = j * this.nx + i;
        for (let l = 0; l < NAV_LEVELS; l++) {
          const n = cell * NAV_LEVELS + l; const ny = this.ny[n]; if (Number.isNaN(ny)) continue;
          const dy = Math.abs(ny - y); if (dy > maxDy) continue;
          const d = Math.hypot(this.cellX(i) - x, this.cellZ(j) - z) + dy * 1.5;
          if (d < bd && Math.hypot(this.cellX(i) - x, this.cellZ(j) - z) <= r) { bd = d; best = n; }
        }
      }
    }
    return best;
  }

  /** Valid neighbour of node n in direction d (or -1), computing and caching the walk test. */
  neighbour(n: number, d: number): number {
    const cell = (n / NAV_LEVELS) | 0; const i = cell % this.nx, j = (cell / this.nx) | 0;
    const [di, dj] = DIRS[d];
    const i2 = i + di, j2 = j + dj;
    if (i2 < 0 || j2 < 0 || i2 >= this.nx || j2 >= this.nz) return -1;
    const ay = this.ny[n];
    const c2 = j2 * this.nx + i2;
    let m = -1, bdy = 1.2;
    for (let l = 0; l < NAV_LEVELS; l++) { const y = this.ny[c2 * NAV_LEVELS + l]; if (!Number.isNaN(y) && Math.abs(y - ay) < bdy) { bdy = Math.abs(y - ay); m = c2 * NAV_LEVELS + l; } }
    if (m < 0) return -1;
    const e = this.edges[n];
    if (e & (1 << d)) return e & (1 << (8 + d)) ? m : -1;
    // Diagonals: both orthogonal cells must be walkable too (no corner cutting through posts / wall ends).
    let ok = true;
    if (di !== 0 && dj !== 0) ok = this.neighbour(n, (d + 1) & 7) >= 0 && this.neighbour(n, (d + 7) & 7) >= 0;
    if (ok) {
      const ax = this.cellX(i), az = this.cellZ(j), bx = this.cellX(i2), bz = this.cellZ(j2), by = this.ny[m];
      if (!this.busy[cell] && !this.busy[c2]) ok = Math.abs(by - ay) <= 0.62 * Math.hypot(di, dj);
      else ok = walkable(ax, ay, az, bx, by, bz);
    }
    const back = (d + 4) & 7;
    this.edges[n] |= (1 << d) | (ok ? 1 << (8 + d) : 0);
    // Symmetric (walk test is symmetric enough for 1 m steps; drops are capped both ways).
    this.edges[m] |= (1 << back) | (ok ? 1 << (8 + back) : 0);
    return ok ? m : -1;
  }

  /**
   * A* from a world point to a world point. Returns smoothed waypoints (excluding the start), or null if either end
   * is off the grid or unreachable within `maxExpand` node expansions.
   */
  findPath(sx: number, sy: number, sz: number, tx: number, ty: number, tz: number, maxExpand = 9000): NavPoint[] | null {
    const s = this.nearest(sx, sy, sz, 2.5), t = this.nearest(tx, ty, tz, 3.5, 2.5);
    if (s < 0 || t < 0) return null;
    if (s === t) return [{ x: this.nodeX(t), y: this.ny[t], z: this.nodeZ(t), node: t }];
    if (this.comp[s] !== 0 && this.comp[s] !== this.comp[t]) { this.fastFails++; return null; }
    this.searches++; this.work += 50;
    const st = ++this.stamp;
    const heap = new Heap();
    const txw = this.nodeX(t), tyw = this.ny[t], tzw = this.nodeZ(t);
    const h = (n: number) => { const dx = Math.abs(this.nodeX(n) - txw), dz = Math.abs(this.nodeZ(n) - tzw); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz) + Math.abs(this.ny[n] - tyw) * 0.5; };
    this.seen[s] = st; this.g[s] = 0; this.from[s] = -1; heap.push(s, h(s));
    let expand = 0; let found = false;
    while (heap.size) {
      const n = heap.pop();
      if (this.closed[n] === st) continue;
      this.closed[n] = st;
      if (n === t) { found = true; break; }
      if (++expand > maxExpand) break;
      this.work++;
      const gn = this.g[n];
      for (let d = 0; d < 8; d++) {
        const m = this.neighbour(n, d); if (m < 0 || this.closed[m] === st) continue;
        const c = (d & 1 ? 1.414 : 1) + Math.abs(this.ny[m] - this.ny[n]) * 0.6;
        const gm = gn + c;
        if (this.seen[m] !== st || gm < this.g[m]) { this.seen[m] = st; this.g[m] = gm; this.from[m] = n; heap.push(m, gm + h(m)); }
      }
      const ls = this.links.get(n);
      if (ls) for (const l of ls) {
        const m = l.to; if (this.closed[m] === st) continue;
        const gm = gn + l.cost;
        if (this.seen[m] !== st || gm < this.g[m]) { this.seen[m] = st; this.g[m] = gm; this.from[m] = n; heap.push(m, gm + h(m)); }
      }
    }
    if (!found) {
      if (heap.size === 0 && this.comp[s] === 0) {
        // Explored s's whole component: label it so later queries into other components fail instantly.
        const c = this.nextComp++;
        for (let n = 0; n < this.closed.length; n++) if (this.closed[n] === st) this.comp[n] = c;
      }
      return null;
    }
    const nodes: number[] = [];
    for (let n = t; n >= 0; n = this.from[n]) nodes.push(n);
    nodes.reverse();
    return this.smooth(nodes);
  }

  private linkBetween(a: number, b: number): Link | undefined { return this.links.get(a)?.find((l) => l.to === b); }

  /** Greedy string pulling: skip nodes while a straight walk is valid (never across ladder links). */
  private smooth(nodes: number[]): NavPoint[] {
    const out: NavPoint[] = [];
    let a = 0;
    while (a < nodes.length - 1) {
      const lk = this.linkBetween(nodes[a], nodes[a + 1]);
      if (lk) { const b = nodes[a + 1]; out.push({ x: this.nodeX(b), y: this.ny[b], z: this.nodeZ(b), ladder: lk.ladder, up: lk.up, node: b }); a++; continue; }
      let best = a + 1;
      for (let k = Math.min(nodes.length - 1, a + 14); k > a + 1; k--) {
        let crossesLink = false;
        for (let q = a; q < k; q++) if (this.linkBetween(nodes[q], nodes[q + 1])) { crossesLink = true; break; }
        if (crossesLink) continue;
        const na = nodes[a], nb = nodes[k];
        if (walkable(this.nodeX(na), this.ny[na], this.nodeZ(na), this.nodeX(nb), this.ny[nb], this.nodeZ(nb))) { best = k; break; }
      }
      const b = nodes[best];
      out.push({ x: this.nodeX(b), y: this.ny[b], z: this.nodeZ(b), node: b });
      a = best;
    }
    return out;
  }

  /** A random node within r of (x, z) on roughly the same floor (for wandering / searching), or -1. */
  randomNear(x: number, y: number, z: number, r: number, rnd: () => number, maxDy = 3): number {
    for (let k = 0; k < 24; k++) {
      const a = rnd() * Math.PI * 2, d = r * Math.sqrt(rnd());
      const n = this.nearest(x + Math.cos(a) * d, y, z + Math.sin(a) * d, 1.5, maxDy);
      if (n >= 0) return n;
    }
    return -1;
  }
}

/** Replay a straight walk from a to b the way the player sim would (step-up / drop / water / wall limits). */
export function walkable(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  const dist = Math.hypot(bx - ax, bz - az);
  const steps = Math.max(1, Math.ceil(dist / 0.34));
  let y = ay;
  for (let s = 1; s <= steps; s++) {
    const t = s / steps; const px = ax + (bx - ax) * t, pz = az + (bz - az) * t;
    const th = sampleHeight(px, pz);
    const g = groundHeight(px, pz, y, STEP_UP);
    if (g > y + STEP_UP + 0.01 || g < y - STEP_DOWN) return false;
    if (g <= th + 0.01 && (th < NAV_SEA || terrainSlope(px, pz) > NAV_MAX_SLOPE)) return false;
    if (bodyBlocked(px, pz, 0.34, g, g + BODY_H, STEP_UP)) return false;
    collidersNear(px, pz, 0.38, scat);
    for (const c of scat) if (c.y1 > g + 0.35 && c.y0 < g + BODY_H) return false;
    y = g;
  }
  return Math.abs(y - by) < 0.35;
}

/** Steepest terrain the nav accepts: well under the player slide limit (1.28) so nobody ends up sliding down a bank. */
export const NAV_MAX_SLOPE = 0.95;
export function terrainSlope(x: number, z: number): number {
  const e = 0.4;
  const gx = (sampleHeight(x + e, z) - sampleHeight(x - e, z)) / (2 * e), gz = (sampleHeight(x, z + e) - sampleHeight(x, z - e)) / (2 * e);
  return Math.hypot(gx, gz);
}

/** Anything solid within `dist` ahead of (x, y, z) at that height (structure, terrain, scatter). */
function solidAhead(x: number, y: number, z: number, ux: number, uz: number, dist: number): boolean {
  if (raycastStructures(x, y, z, ux, 0, uz, dist)) return true;
  for (let t = 0.35; t <= dist; t += 0.35) if (sampleHeight(x + ux * t, z + uz * t) > y) return true;
  collidersNear(x + ux * dist * 0.5, z + uz * dist * 0.5, dist, scat);
  for (const c of scat) {
    if (c.y1 < y || c.y0 > y) continue;
    for (let t = 0.3; t <= dist; t += 0.3) if (Math.hypot(x + ux * t - c.x, z + uz * t - c.z) < c.r) return true;
  }
  return false;
}

/** Binary min-heap of (node, priority). */
class Heap {
  private n: number[] = []; private p: number[] = [];
  get size(): number { return this.n.length; }
  push(node: number, pri: number): void {
    const n = this.n, p = this.p; let i = n.length; n.push(node); p.push(pri);
    while (i > 0) { const q = (i - 1) >> 1; if (p[q] <= pri) break; n[i] = n[q]; p[i] = p[q]; i = q; }
    n[i] = node; p[i] = pri;
  }
  pop(): number {
    const n = this.n, p = this.p; const top = n[0];
    const ln = n.pop()!, lp = p.pop()!;
    if (n.length) {
      let i = 0; const L = n.length;
      for (;;) {
        const a = 2 * i + 1, b = a + 1; let m = i; let mp = lp;
        if (a < L && p[a] < mp) { m = a; mp = p[a]; }
        if (b < L && p[b] < mp) { m = b; mp = p[b]; }
        if (m === i) break;
        n[i] = n[m]; p[i] = p[m]; i = m;
      }
      n[i] = ln; p[i] = lp;
    }
    return top;
  }
}

function now(): number { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }

/** Cache of grids by key (one per garrison area). */
const cache = new Map<string, NavGrid>();
export function navGrid(key: string, x0: number, z0: number, x1: number, z1: number): NavGrid {
  let g = cache.get(key);
  if (!g) { g = new NavGrid(x0, z0, x1, z1); cache.set(key, g); }
  return g;
}
