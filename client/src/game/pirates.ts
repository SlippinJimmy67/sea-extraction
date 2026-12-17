/**
 * OWNER: bots worker (round 3). Client presentation of pirate NPCs:
 *  - Look: pirate models (char_pirate / char_pirate_captain), a role-coloured bandana (red deckhand, oxblood gunner,
 *    black marksman) or the captain's big tricorne + darker coat tint and a slightly bigger frame, so pirates never
 *    read as players at range.
 *  - Name tags only while the crosshair is on them.
 *  - Callouts: subtitle lines ("GUNNER: Over there!") + a positional, voice-less cue (synthesised whistle, boat horn).
 *  - Scope glint: a bright additive flare on a marksman's scope while he is aiming, strongest when he aims at you.
 */
import * as THREE from 'three';
import type { PlayerState } from '@shared/sim/types';
import type { GameEvent } from '@shared/protocol';
import { weaponOf } from '@shared/items';
import type { AssetKey } from '../assets/manifest';
import { audio } from '../audio/audio';
import { restyle, pirateLook } from './characterOutfit'; // art6
import type { BarkKind } from '../audio/sfxSynth';

export type PirateRole = 'deckhand' | 'gunner' | 'marksman' | 'captain';
const ROLE_LABEL: Record<string, string> = { deckhand: 'Pirate Deckhand', gunner: 'Pirate Gunner', marksman: 'Pirate Marksman', captain: 'Pirate Captain' };
const SHORT: Record<string, string> = { deckhand: 'Deckhand', gunner: 'Gunner', marksman: 'Marksman', captain: 'Captain' };

export function pirateAvatarKey(role: string): AssetKey { return role === 'captain' ? 'char_pirate_captain' : 'char_pirate'; }
export function pirateLabel(role: string): string { return ROLE_LABEL[role] ?? 'Pirate'; }

interface Styled { done: boolean; nextTry: number; }
const styled = new WeakMap<THREE.Object3D, Styled>();

/**
 * Dress a (possibly still loading) character: call every frame until it returns true. Attaches headgear to the
 * `head` bone and tints the outfit once the rigged model has replaced the placeholder.
 */
export function stylePirate(root: THREE.Object3D, role: string, t: number): void {
  let st = styled.get(root);
  if (!st) { st = { done: false, nextTry: 0 }; styled.set(root, st); }
  if (st.done || t < st.nextTry) return;
  st.nextTry = t + 0.4;
  // art6: the wardrobe (characterOutfit.ts) dresses the pirate by role once the rigged model is in: dark cloth,
  // a red/oxblood sash or bandana, striped deckhand shirts, the marksman's hood, the captain's long coat + tricorne,
  // forearm tattoos and scars. Readable against the castaways' light shirts at 50 m.
  if (!restyle(root, pirateLook(role))) return;
  st.done = true;
  if (role === 'captain') root.scale.setScalar(1.07);
}

// ───────────────────────── play7: cave fill on characters ─────────────────────────
/**
 * A floor of light on other characters underground: a dim warm emissive term (a uniform every standard material
 * already has, so no shader recompiles) scaled by the cave factor, so a gunner between two lamps still reads as a
 * body against the rock instead of vanishing into it. Materials are per-avatar clones (characterAvatar.ts).
 */
const liftMats = new WeakMap<THREE.Object3D, { mats: THREE.MeshStandardMaterial[]; k: number; next: number }>();
const LIFT = new THREE.Color(0.075, 0.062, 0.05);
export function caveLift(root: THREE.Object3D, k: number): void {
  let e = liftMats.get(root); const now = performance.now();
  if (!e || now > e.next) { // (re)collect: the rigged model / wardrobe / weapon swap in later
    const mats: THREE.MeshStandardMaterial[] = [];
    root.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined; if (!m) return;
      for (const x of Array.isArray(m) ? m : [m]) if ((x as THREE.MeshStandardMaterial).isMeshStandardMaterial && !mats.includes(x as THREE.MeshStandardMaterial)) mats.push(x as THREE.MeshStandardMaterial);
    });
    e = { mats, k: -1, next: now + 2500 }; liftMats.set(root, e);
  }
  const kk = Math.round(k * 20) / 20; if (kk === e.k) return;
  e.k = kk;
  for (const m of e.mats) { if (!m.userData.play7Em) m.userData.play7Em = m.emissive.clone(); m.emissive.copy(m.userData.play7Em as THREE.Color); m.emissive.r += LIFT.r * kk; m.emissive.g += LIFT.g * kk; m.emissive.b += LIFT.b * kk; }
}

// ───────────────────────── scope glint ─────────────────────────
let glintTex: THREE.Texture | null = null;
function glintTexture(): THREE.Texture {
  if (glintTex) return glintTex;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const rg = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  rg.addColorStop(0, 'rgba(255,255,245,1)'); rg.addColorStop(0.12, 'rgba(255,246,220,0.9)'); rg.addColorStop(0.35, 'rgba(255,220,160,0.25)'); rg.addColorStop(1, 'rgba(255,200,140,0)');
  g.fillStyle = rg; g.fillRect(0, 0, 128, 128);
  // Four-point star streaks.
  g.globalCompositeOperation = 'lighter';
  for (const [w, h] of [[128, 5], [5, 128]]) { const lg = g.createLinearGradient(64 - w / 2, 64 - h / 2, 64 + w / 2, 64 + h / 2); lg.addColorStop(0, 'rgba(255,240,210,0)'); lg.addColorStop(0.5, 'rgba(255,250,235,0.85)'); lg.addColorStop(1, 'rgba(255,240,210,0)'); g.fillStyle = lg; g.fillRect(64 - w / 2, 64 - h / 2, w, h); }
  glintTex = new THREE.CanvasTexture(c); glintTex.colorSpace = THREE.SRGBColorSpace;
  return glintTex;
}

interface Callout { el: HTMLDivElement; until: number; }

export class PirateFx {
  readonly root = new THREE.Group();
  private glints = new Map<number, THREE.Sprite>();
  private seenGlint = new Set<number>();
  private subs: HTMLDivElement;
  private lines: Callout[] = [];
  private t = 0;
  private v = new THREE.Vector3(); private w = new THREE.Vector3();

  constructor(uiRoot: HTMLElement) {
    this.subs = document.createElement('div');
    this.subs.style.cssText = 'position:absolute;left:50%;bottom:150px;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:4px;pointer-events:none;z-index:5;';
    uiRoot.appendChild(this.subs);
  }

  dispose(): void { this.subs.remove(); this.root.removeFromParent(); for (const s of this.glints.values()) s.material.dispose(); }

  /** A shout event. `pos` = speaker position if rendered; `me` = listener position; `role` from the roster. */
  shout(e: Extract<GameEvent, { e: 'shout' }>, role: string | undefined, pos: THREE.Vector3 | null, me: THREE.Vector3, myId: number): void {
    const d = pos ? pos.distanceTo(me) : 0;
    if (e.k === 'stolen') { if (e.id === myId) this.line('', e.t, true); return; }
    const far = e.k === 'hail' ? 220 : 70;
    if (pos && d > far) return;
    this.line(role ? SHORT[role] ?? 'Pirate' : 'Pirate', e.t, false);
    if (pos) cue(e.k, pos, e.id);
  }

  private line(who: string, text: string, info: boolean): void {
    const el = document.createElement('div');
    el.style.cssText = "font:600 17px 'Barlow Condensed',sans-serif;letter-spacing:.06em;color:#ece6d6;background:rgba(18,16,14,.55);padding:3px 12px;border-radius:2px;text-shadow:0 1px 2px rgba(0,0,0,.9);white-space:nowrap;transition:opacity .4s;";
    if (info) { el.style.color = '#e9c27a'; el.textContent = text.toUpperCase(); }
    else { const b = document.createElement('span'); b.textContent = `${who.toUpperCase()}: `; b.style.color = '#d0634f'; el.appendChild(b); el.appendChild(document.createTextNode(`“${text}”`)); }
    this.subs.appendChild(el);
    this.lines.push({ el, until: this.t + (info ? 5 : 3.2) });
    while (this.lines.length > 3) this.lines.shift()!.el.remove();
  }

  /** Per remote pirate per frame: glint on aiming marksmen. `head` = world head position. */
  glint(id: number, role: string, p: PlayerState, head: THREE.Vector3, platformYaw: number, camera: THREE.Camera): void {
    const rifle = weaponOf(p.slot < 3 ? p.eq[p.slot] : '')?.cls === 'rifle';
    if (role !== 'marksman' || !rifle || !p.aim || p.hp <= 0) return;
    this.seenGlint.add(id);
    let s = this.glints.get(id);
    if (!s) {
      s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glintTexture(), color: 0xffffff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }));
      s.renderOrder = 10; this.root.add(s); this.glints.set(id, s);
    }
    const yaw = p.yaw + platformYaw; const cp = Math.cos(p.pitch);
    const fx = Math.sin(yaw) * cp, fy = Math.sin(p.pitch), fz = Math.cos(yaw) * cp;
    // Scope sits in front of the eye, a little right (right-handed shooter).
    s.position.set(head.x + fx * 0.32 - Math.cos(yaw) * 0.06, head.y + fy * 0.32 - 0.02, head.z + fz * 0.32 + Math.sin(yaw) * 0.06);
    const toCam = this.v.copy(camera.position).sub(s.position); const dist = toCam.length(); toCam.divideScalar(Math.max(1e-3, dist));
    const facing = Math.max(0, fx * toCam.x + fy * toCam.y + fz * toCam.z);
    const k = Math.pow(facing, 6);
    const flicker = 0.85 + 0.15 * Math.sin(this.t * 23 + id);
    (s.material as THREE.SpriteMaterial).opacity = Math.min(1, (0.25 + 0.95 * k) * flicker);
    // Keep a readable screen size at range: grows with distance.
    s.scale.setScalar((0.25 + dist * 0.012) * (0.6 + 0.8 * k));
    s.visible = true;
  }

  update(dt: number): void {
    this.t += dt;
    for (const [id, s] of this.glints) if (!this.seenGlint.has(id)) { s.visible = false; if (this.t % 10 < dt) { s.removeFromParent(); s.material.dispose(); this.glints.delete(id); } }
    this.seenGlint.clear();
    for (const l of this.lines) if (this.t > l.until - 0.4) l.el.style.opacity = '0';
    while (this.lines.length && this.t > this.lines[0].until) this.lines.shift()!.el.remove();
  }

  /** Name tag only while the crosshair is on the pirate (within ~3° and 90 m). */
  aimedAt(camera: THREE.Camera, head: THREE.Vector3): boolean {
    const dir = this.w.set(0, 0, -1).applyQuaternion(camera.quaternion);
    const to = this.v.copy(head).sub(camera.position); const d = to.length(); if (d > 90) return false;
    to.divideScalar(d);
    return dir.dot(to) > Math.cos(Math.max(0.035, 0.9 / d));
  }
}

/** polish5: voice-less positional cue per bark type (procedural grunts / whistles, 4 variants each, a steady voice
 *  per pirate) on the voice bus; the patrol hail is a real two-blast air horn audible across the water. */
const BARK_OF: Record<string, BarkKind> = { spot: 'alert', hear: 'alert', charge: 'alert', flank: 'flank', cover: 'flank', reload: 'reload', hurt: 'hit', lost: 'mutter', giveup: 'mutter', boatGiveup: 'mutter' };
function cue(kind: string, pos: THREE.Vector3, id: number): void {
  const at = { x: pos.x, y: pos.y + 1.6, z: pos.z };
  if (kind === 'hail') { audio.patrolHorn(at); return; }
  audio.bark(BARK_OF[kind] ?? 'alert', at, id);
}
