/**
 * OWNER: gameplay worker. Deterministic boat physics.
 * Horizontal: planar rigid body (surge/sway/yaw) with thrust, quadratic drag and keel drag.
 * Vertical: buoyancy springs at hull points sampled on the shared Gerstner surface → heave, pitch, roll.
 * Terrain: hull points rest on sand (friction), steep rock bounces the boat and dents the hull.
 */
import { BOATS, boatCircles, hullHalfBeam, type BoatDef, type BoatType } from '../boats';
import { boatStaticPush } from './staticWorld';
import { waveHeight, GRAVITY } from '../waves';
import { sampleHeight, BOUNDARY_RADIUS, HALF } from '../world';
import { SIM_DT, type BoatState } from './types';
import { approach, clamp, localToWorld, wrapAngle, type Vec3 } from './math';
import { boatDef, OUT_OF_FUEL_THRUST } from '../progression'; // prog3: upgrades + fuel

export function createBoat(id: number, type: BoatType, x: number, z: number, yaw: number, t = 0): BoatState {
  const def = BOATS[type];
  return {
    id, type, x, y: waveHeight(x, z, t), z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, roll: 0,
    wYaw: 0, wPitch: 0, wRoll: 0, throttle: 0, steer: 0, inThrottle: 0, inSteer: 0,
    hull: def.hull, seats: def.seats.map(() => 0), owner: 0, grounded: 0, slam: 0,
  };
}

/** Buoyancy sample points (local x, z) on the hull bottom. */
const pointCache = new Map<BoatType, [number, number][]>();
export function hullPoints(def: BoatDef): [number, number][] {
  let p = pointCache.get(def.type);
  if (!p) {
    const hl = def.length / 2, hb = def.beam / 2;
    p = [];
    for (const fz of [0.78, 0, -0.78]) {
      const wfrac = def.type === 'raft' ? 0.8 : fz > 0 ? 0.42 : 0.72;
      for (const side of [1, -1]) p.push([side * hb * wfrac, fz * hl]);
    }
    pointCache.set(def.type, p);
  }
  return p;
}

const tmp: Vec3 = [0, 0, 0];

function terrainGrad(x: number, z: number): [number, number] {
  const e = 0.75;
  return [(sampleHeight(x + e, z) - sampleHeight(x - e, z)) / (2 * e), (sampleHeight(x, z + e) - sampleHeight(x, z - e)) / (2 * e)];
}

/** Advance one boat by SIM_DT. `t` = wave time at the start of the step. */
export function stepBoat(b: BoatState, t: number): void {
  const def = boatDef(b); // prog3: upgraded stats (== BOATS[b.type] for stock boats)
  const dt = SIM_DT;
  const driver = b.seats[0] !== 0;
  if (!driver) { b.inThrottle = 0; b.inSteer = 0; }
  b.throttle = approach(b.throttle, clamp(b.inThrottle, -1, 1), def.spool * dt);
  b.steer = approach(b.steer, clamp(b.inSteer, -1, 1), 3.2 * dt);

  // --- Vertical: buoyancy + ground contact at hull points ---
  const pts = hullPoints(def);
  const n = pts.length;
  const kP = (def.mass * GRAVITY) / (n * def.draft);
  const cP = (2 * 0.32 * def.mass * Math.sqrt(GRAVITY / def.draft)) / n;
  const kG = kP * 6, cG = cP * 3;
  let fy = 0, tauP = 0, tauR = 0, wet = 0, ground = 0, groundMaxStep = 0, waterSum = 0;
  const fx = Math.sin(b.yaw), fzv = Math.cos(b.yaw);
  const spread = Math.min(def.length * 0.16, 1.4);
  for (let pi = 0; pi < n; pi++) { // play7: index loop (no iterator / destructuring garbage)
    const lx = pts[pi][0], lz = pts[pi][1];
    localToWorld(b, lx, -def.draft, lz, tmp);
    const px = tmp[0], py = tmp[1], pz = tmp[2];
    const vyp = b.vy - b.wPitch * lz + b.wRoll * lx;
    let f = 0;
    // Average the surface over a patch around the point: a hull integrates pressure over its length,
    // so short chop is felt less than long swell (keeps fast boats from launching off every crest).
    const ox = fx * spread, oz = fzv * spread;
    const water = (waveHeight(px + ox, pz + oz, t) + waveHeight(px - ox, pz - oz, t)) * 0.5;
    waterSum += water;
    const depth = water - py;
    if (depth > 0) {
      const s = Math.min(depth, def.draft + def.freeboard * 0.6 + 0.25);
      f += kP * s - cP * vyp * Math.min(1, s / def.draft);
      wet++;
    }
    const gh = sampleHeight(px, pz);
    if (gh > py) {
      const pen = Math.min(gh - py, 1.5);
      f += kG * pen - cG * Math.min(vyp, 0) - cG * 0.3 * Math.max(vyp, 0);
      ground++; groundMaxStep = Math.max(groundMaxStep, gh - py);
    }
    fy += f; tauP += -f * lz; tauR += f * lx;
  }
  const inWater = wet / n;
  b.grounded = ground / n;

  // --- Horizontal: thrust, drag, keel ---
  let u = b.vx * fx + b.vz * fzv;           // surge (forward)
  let w = -b.vx * fzv + b.vz * fx;          // sway (+ = left/port)
  const kDrag = def.accel / (def.maxSpeed * def.maxSpeed);
  const thrustAuth = inWater * (1 - b.grounded * 0.85);
  let thrust = b.throttle >= 0 ? b.throttle * def.accel : b.throttle * def.accel * (def.reverseSpeed / def.maxSpeed) * 1.6;
  // prog3: metered fuel (motor boats you own). Empty tank: the engine only limps home.
  if (b.fuel !== undefined && def.motor) { b.fuel = Math.max(0, b.fuel - Math.abs(b.throttle) * dt); if (b.fuel <= 0) thrust *= OUT_OF_FUEL_THRUST; }
  u += (thrust * thrustAuth - kDrag * u * Math.abs(u) * (0.25 + 0.75 * inWater) - 0.08 * u) * dt;
  if (u < 0) u = Math.max(u, -def.reverseSpeed * 1.05);
  w *= Math.exp(-def.latDrag * (0.3 + 0.7 * inWater) * dt);
  if (b.grounded > 0) { const g = Math.exp(-(2.5 + groundMaxStep * 6) * b.grounded * dt); u *= g; w *= g; }

  // --- Yaw ---
  const speedFac = clamp(Math.abs(u) / (0.32 * def.maxSpeed), 0, 1);
  const auth = Math.max(speedFac, def.minTurn) * (u < -0.15 ? -1 : 1) * (0.25 + 0.75 * inWater) * (1 - b.grounded * 0.7);
  const targetRate = -b.steer * def.turnRate * auth;
  b.wYaw = approach(b.wYaw, targetRate, def.turnAccel * dt);
  b.yaw = wrapAngle(b.yaw + b.wYaw * dt);
  const nfx = Math.sin(b.yaw), nfz = Math.cos(b.yaw);
  b.vx = nfx * u - nfz * w;
  b.vz = nfz * u + nfx * w;

  // --- Integrate heave / pitch / roll (semi-implicit Euler) ---
  const ip = (def.mass * def.length * def.length) / 12, ir = (def.mass * def.beam * def.beam) / 12 * 1.4;
  const prevVy = b.vy;
  b.vy += (fy / def.mass - GRAVITY) * dt;
  b.vy = clamp(b.vy, -20, 6.5);
  const speedN = u / def.maxSpeed;
  let aP = tauP / ip - def.bowLift * Math.max(0, b.throttle) * clamp(speedN, 0, 1.2) * inWater * 1.4;
  let aR = tauR / ir - def.lean * b.wYaw * u * 5 * inWater;
  // Progressive righting moment past ~17° (form stability) so hulls never slam into the hard limits.
  const soft = 0.3;
  if (Math.abs(b.roll) > soft) aR -= Math.sign(b.roll) * (Math.abs(b.roll) - soft) * 60;
  if (Math.abs(b.pitch) > soft) aP -= Math.sign(b.pitch) * (Math.abs(b.pitch) - soft) * 60;
  b.wPitch += aP * dt; b.wRoll += aR * dt;
  const angDamp = Math.exp(-1.2 * dt);
  b.wPitch *= angDamp; b.wRoll *= angDamp;
  b.wPitch = clamp(b.wPitch, -3, 3); b.wRoll = clamp(b.wRoll, -3, 3);
  b.pitch += b.wPitch * dt; b.roll += b.wRoll * dt;
  const PMAX = 0.5, RMAX = 0.55;
  if (b.pitch > PMAX) { b.pitch = PMAX; b.wPitch = Math.min(0, b.wPitch); }
  if (b.pitch < -PMAX) { b.pitch = -PMAX; b.wPitch = Math.max(0, b.wPitch); }
  if (b.roll > RMAX) { b.roll = RMAX; b.wRoll = Math.min(0, b.wRoll); }
  if (b.roll < -RMAX) { b.roll = -RMAX; b.wRoll = Math.max(0, b.wRoll); }
  // slam = sudden upward change of vertical velocity (hull slapping a wave)
  const dv = b.vy - prevVy;
  b.slam = Math.max(b.slam * Math.exp(-6 * dt), dv > 0.12 ? dv * 6 : 0);

  b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
  // No submarines: a hull can't be driven deep under a steep wave face — it rides up it.
  const floorY = waterSum / n - def.freeboard * 0.8;
  if (b.y < floorY) { b.y = floorY; if (b.vy < 0) b.vy *= 0.3; }

  // --- Rock walls: steep terrain rising above the waterline bounces the boat ---
  const hl = def.length / 2, hb = def.beam / 2;
  const probes: [number, number][] = [[0, hl], [hb * 0.8, hl * 0.4], [-hb * 0.8, hl * 0.4], [hb * 0.9, -hl * 0.5], [-hb * 0.9, -hl * 0.5], [0, -hl]];
  for (const [lx, lz] of probes) {
    localToWorld(b, lx, 0, lz, tmp);
    const gh = sampleHeight(tmp[0], tmp[2]);
    if (gh < b.y - def.draft * 0.5) continue;
    const [gx, gz] = terrainGrad(tmp[0], tmp[2]);
    const gl = Math.hypot(gx, gz);
    if (gl < 0.45) continue; // gentle sand: grounding handles it
    const nx = -gx / gl, nz = -gz / gl; // points away from land
    const vn = b.vx * nx + b.vz * nz;
    const push = Math.min(0.25, (gh - (b.y - def.draft * 0.5)) * 0.3 + 0.02);
    b.x += nx * push; b.z += nz * push;
    if (vn < 0) {
      b.vx -= 1.35 * vn * nx; b.vz -= 1.35 * vn * nz;
      b.wYaw *= 0.5;
      if (vn < -2.5) b.hull = Math.max(0, b.hull - (-vn - 2.5) * 6);
    }
  }

  collideStructures(b, def);

  // --- Soft world boundary ---
  const r = Math.hypot(b.x, b.z);
  if (r > BOUNDARY_RADIUS) {
    const k = (r - BOUNDARY_RADIUS) * 0.4 * dt;
    b.vx -= (b.x / r) * k; b.vz -= (b.z / r) * k;
  }
  b.x = clamp(b.x, -HALF, HALF); b.z = clamp(b.z, -HALF, HALF);
}

/** Hull circles (local z, radius) along the waterline for structure contacts. */
const structCircles = new Map<BoatType, { z: number; r: number }[]>();
function hullCircles(def: BoatDef): { z: number; r: number }[] {
  let c = structCircles.get(def.type);
  if (!c) {
    c = [];
    const hl = def.length / 2; const hb = def.beam / 2;
    const n = Math.max(2, Math.ceil((def.length - def.beam) / (hb * 1.2)) + 1);
    for (let i = 0; i < n; i++) {
      const z = -hl + hb * 0.8 + (i / (n - 1)) * (def.length - hb * 1.6);
      c.push({ z, r: Math.max(0.45, hullHalfBeam(def, z) * 0.95) });
    }
    // bow and stern tips (the tapered ends stick out past the first / last full-beam circle)
    for (const z of [hl - 0.3, -hl + 0.3]) c.push({ z, r: 0.3 });
    structCircles.set(def.type, c);
  }
  return c;
}

/**
 * Docks, landings, rig legs, wreck hulls, arch pillars: push the hull out along the contact normal and kill the
 * approach speed (a little bounce, hard hits dent the hull like rock does).
 */
function collideStructures(b: BoatState, def: BoatDef): void {
  const fx = Math.sin(b.yaw), fz = Math.cos(b.yaw);
  const yKeel = b.y - def.draft, yTop = b.y + def.freeboard + 1.2;
  for (const c of hullCircles(def)) {
    const cx = b.x + fx * c.z, cz = b.z + fz * c.z;
    const h = boatStaticPush(cx, cz, c.r, yKeel, yTop);
    if (!h) continue;
    b.x += h.px; b.z += h.pz;
    // velocity of the contact point (linear + yaw)
    const rx = cx - b.x, rz = cz - b.z;
    const pvx = b.vx + b.wYaw * rz, pvz = b.vz - b.wYaw * rx;
    const vn = pvx * h.nx + pvz * h.nz;
    if (vn < 0) {
      b.vx -= 1.15 * vn * h.nx; b.vz -= 1.15 * vn * h.nz;
      b.vx *= 0.97; b.vz *= 0.97;
      b.wYaw *= 0.6;
      if (vn < -3) b.hull = Math.max(0, b.hull - (-vn - 3) * 5);
    }
  }
}

/** Simple circle-vs-circle boat collisions (two circles per hull). */
export function collideBoats(boats: BoatState[]): void {
  const a: Vec3 = [0, 0, 0], c: Vec3 = [0, 0, 0];
  for (let i = 0; i < boats.length; i++) {
    const A = boats[i]; const dA = BOATS[A.type];
    for (let j = i + 1; j < boats.length; j++) {
      const B = boats[j]; const dB = BOATS[B.type];
      const reach = dA.length / 2 + dB.length / 2 + 2;
      if (Math.abs(A.x - B.x) > reach || Math.abs(A.z - B.z) > reach) continue;
      for (const ca of boatCircles(dA)) for (const cb of boatCircles(dB)) {
        localToWorld({ ...A, pitch: 0, roll: 0 }, 0, 0, ca.z, a);
        localToWorld({ ...B, pitch: 0, roll: 0 }, 0, 0, cb.z, c);
        const dx = c[0] - a[0], dz = c[2] - a[2]; const d = Math.hypot(dx, dz); const min = ca.r + cb.r;
        if (d >= min || d < 1e-6) continue;
        const nx = dx / d, nz = dz / d; const pen = min - d;
        const ma = dA.mass, mb = dB.mass, inv = 1 / (ma + mb);
        A.x -= nx * pen * mb * inv; A.z -= nz * pen * mb * inv;
        B.x += nx * pen * ma * inv; B.z += nz * pen * ma * inv;
        const rv = (B.vx - A.vx) * nx + (B.vz - A.vz) * nz;
        if (rv < 0) {
          const jImp = (-(1 + 0.3) * rv) / (1 / ma + 1 / mb);
          A.vx -= (jImp / ma) * nx; A.vz -= (jImp / ma) * nz;
          B.vx += (jImp / mb) * nx; B.vz += (jImp / mb) * nz;
        }
      }
    }
  }
}

/** Velocity of a world point riding on the boat (linear + yaw rotation). */
export function boatPointVelocity(b: BoatState, wx: number, wz: number): [number, number, number] {
  const rx = wx - b.x, rz = wz - b.z;
  return [b.vx + b.wYaw * rz, b.vy, b.vz - b.wYaw * rx];
}
