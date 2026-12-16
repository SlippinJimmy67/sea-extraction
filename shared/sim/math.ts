/** OWNER: gameplay worker. Small deterministic math helpers (no THREE dependency). */
import type { Pose } from './types';

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export function approach(cur: number, target: number, maxDelta: number): number {
  return cur < target ? Math.min(cur + maxDelta, target) : Math.max(cur - maxDelta, target);
}
export function wrapAngle(a: number): number {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}
export function lerpAngle(a: number, b: number, t: number): number { return a + wrapAngle(b - a) * t; }
export function approachAngle(cur: number, target: number, maxDelta: number): number {
  const d = wrapAngle(target - cur);
  return wrapAngle(cur + clamp(d, -maxDelta, maxDelta));
}

export type Vec3 = [number, number, number];

/** Rotate a local vector by Euler YXZ (yaw, pitch, roll). Matches THREE.Euler(pitch, yaw, roll, 'YXZ'). */
export function rotate(p: Pose, lx: number, ly: number, lz: number, out: Vec3 = [0, 0, 0]): Vec3 {
  const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
  const cr = Math.cos(p.roll), sr = Math.sin(p.roll);
  out[0] = (cy * cr + sy * sp * sr) * lx + (-cy * sr + sy * sp * cr) * ly + sy * cp * lz;
  out[1] = cp * sr * lx + cp * cr * ly - sp * lz;
  out[2] = (-sy * cr + cy * sp * sr) * lx + (sy * sr + cy * sp * cr) * ly + cy * cp * lz;
  return out;
}
/** Inverse rotation (transpose). */
export function unrotate(p: Pose, wx: number, wy: number, wz: number, out: Vec3 = [0, 0, 0]): Vec3 {
  const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
  const cr = Math.cos(p.roll), sr = Math.sin(p.roll);
  out[0] = (cy * cr + sy * sp * sr) * wx + cp * sr * wy + (-sy * cr + cy * sp * sr) * wz;
  out[1] = (-cy * sr + sy * sp * cr) * wx + cp * cr * wy + (sy * sr + cy * sp * cr) * wz;
  out[2] = sy * cp * wx - sp * wy + cy * cp * wz;
  return out;
}
export function localToWorld(p: Pose, lx: number, ly: number, lz: number, out: Vec3 = [0, 0, 0]): Vec3 {
  rotate(p, lx, ly, lz, out); out[0] += p.x; out[1] += p.y; out[2] += p.z; return out;
}
export function worldToLocal(p: Pose, wx: number, wy: number, wz: number, out: Vec3 = [0, 0, 0]): Vec3 {
  return unrotate(p, wx - p.x, wy - p.y, wz - p.z, out);
}
/** Rotate (x,z) by yaw only: local → world. */
export function yawRotate(yaw: number, x: number, z: number): [number, number] {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [x * c + z * s, -x * s + z * c];
}
/** Forward unit vector for a yaw: (sin, cos). Right vector is (-cos, sin). */
export function forwardOf(yaw: number): [number, number] { return [Math.sin(yaw), Math.cos(yaw)]; }
