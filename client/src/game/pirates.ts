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

export type PirateRole = 'deckhand' | 'gunner' | 'marksman' | 'captain';
const ROLE_LABEL: Record<string, string> = { deckhand: 'Pirate Deckhand', gunner: 'Pirate Gunner', marksman: 'Pirate Marksman', captain: 'Pirate Captain' };
const SHORT: Record<string, string> = { deckhand: 'Deckhand', gunner: 'Gunner', marksman: 'Marksman', captain: 'Captain' };
const BANDANA: Record<string, number> = { deckhand: 0xa3261c, gunner: 0x6e1a16, marksman: 0x1c1a18, captain: 0x1c1a18 };

export function pirateAvatarKey(role: string): AssetKey { return role === 'captain' ? 'char_pirate_captain' : 'char_pirate'; }
export function pirateLabel(role: string): string { return ROLE_LABEL[role] ?? 'Pirate'; }

interface Styled { done: boolean; nextTry: number; }
const styled = new WeakMap<THREE.Object3D, Styled>();
const geoCache: Record<string, THREE.BufferGeometry> = {};

function geo(name: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry { return (geoCache[name] ??= make()); }

/**
 * Dress a (possibly still loading) character: call every frame until it returns true. Attaches headgear to the
 * `head` bone and tints the outfit once the rigged model has replaced the placeholder.
 */
export function stylePirate(root: THREE.Object3D, role: string, t: number): void {
  let st = styled.get(root);
  if (!st) { st = { done: false, nextTry: 0 }; styled.set(root, st); }
  if (st.done || t < st.nextTry) return;
  st.nextTry = t + 0.4;
  let head: THREE.Object3D | null = null; let skinned = false;
  root.traverse((o) => { if (!head && /^head$/i.test(o.name)) head = o; if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned = true; });
  if (!head || !skinned) return;
  st.done = true;
  const hs = (head as THREE.Object3D).getWorldScale(new THREE.Vector3()).x || 1;
  const gear = new THREE.Group(); gear.name = 'pirate_gear';
  gear.scale.setScalar(1 / hs);
  (head as THREE.Object3D).add(gear);
  const mat = (c: number, rough = 0.85) => new THREE.MeshStandardMaterial({ color: c, roughness: rough, metalness: 0 });
  if (role === 'captain') {
    // Tricorne-ish: a wide flattened brim + a tall crown, dark felt with a brass band.
    const brim = new THREE.Mesh(geo('brim', () => new THREE.CylinderGeometry(0.27, 0.27, 0.025, 3, 1)), mat(0x1a1612, 0.95));
    brim.position.set(0, 0.2, 0.0); brim.rotation.y = Math.PI; gear.add(brim);
    const crown = new THREE.Mesh(geo('crown', () => new THREE.CylinderGeometry(0.1, 0.125, 0.16, 12)), mat(0x1a1612, 0.95));
    crown.position.set(0, 0.29, 0); gear.add(crown);
    const band = new THREE.Mesh(geo('band', () => new THREE.CylinderGeometry(0.127, 0.127, 0.025, 12)), mat(0xa8822e, 0.45));
    band.position.set(0, 0.225, 0); gear.add(band);
    root.scale.setScalar(1.07);
  } else {
    // Knotted bandana: a cap over the skull + two short tails at the back.
    const cap = new THREE.Mesh(geo('cap', () => new THREE.SphereGeometry(0.118, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.52)), mat(BANDANA[role] ?? 0xa3261c));
    cap.position.set(0, 0.105, 0.0); cap.scale.set(1.05, 0.95, 1.12); gear.add(cap);
    const tail = geo('tail', () => new THREE.BoxGeometry(0.035, 0.12, 0.012));
    for (const s of [-1, 1]) { const m = new THREE.Mesh(tail, cap.material); m.position.set(s * 0.025, 0.06, -0.125); m.rotation.set(0.35, 0, s * 0.25); gear.add(m); }
  }
  // Outfit tint: darker, redder cloth than any player (captain: a deep coat red).
  const tint = new THREE.Color(role === 'captain' ? 0x9a5a50 : role === 'marksman' ? 0x8a8478 : 0xb48a7c);
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh; if (!m.isSkinnedMesh) return;
    const apply = (mm: THREE.Material) => { const s = mm as THREE.MeshStandardMaterial; if (s.color) s.color.multiply(tint); };
    if (Array.isArray(m.material)) m.material.forEach(apply); else if (m.material) apply(m.material);
  });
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
    if (pos) cue(e.k, pos);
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

/** Voice-less positional cue: two-tone whistle (calls), low horn (boat hail), short low whistle otherwise. */
function cue(kind: string, pos: THREE.Vector3): void {
  const out = audio.synthOut; if (!out) return;
  const { ctx, master } = out; const t0 = ctx.currentTime + 0.02;
  const pan = ctx.createPanner(); pan.panningModel = 'equalpower'; pan.distanceModel = 'inverse'; pan.refDistance = 6; pan.maxDistance = 300; pan.rolloffFactor = 1;
  pan.positionX.value = pos.x; pan.positionY.value = pos.y + 1.6; pan.positionZ.value = pos.z;
  const g = ctx.createGain(); g.gain.value = 0; g.connect(pan); pan.connect(master);
  const tone = (type: OscillatorType, f0: number, f1: number, at: number, len: number, vol: number) => {
    const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, at); o.frequency.exponentialRampToValueAtTime(f1, at + len * 0.8);
    const e = ctx.createGain(); e.gain.setValueAtTime(0, at); e.gain.linearRampToValueAtTime(vol, at + 0.03); e.gain.setValueAtTime(vol, at + len - 0.06); e.gain.linearRampToValueAtTime(0, at + len);
    o.connect(e); e.connect(g); o.start(at); o.stop(at + len + 0.05);
  };
  g.gain.setValueAtTime(1, t0);
  if (kind === 'hail' || kind === 'boatGiveup') {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900; g.disconnect(); g.connect(lp); lp.connect(pan);
    tone('sawtooth', 150, 146, t0, 0.55, 0.5); tone('sawtooth', 189, 184, t0, 0.55, 0.35);
    if (kind === 'hail') { tone('sawtooth', 150, 146, t0 + 0.7, 0.9, 0.5); tone('sawtooth', 189, 184, t0 + 0.7, 0.9, 0.35); }
  } else if (kind === 'spot' || kind === 'flank' || kind === 'charge') {
    tone('sine', 1500, 2500, t0, 0.18, 0.28); tone('sine', 2500, 1700, t0 + 0.22, 0.3, 0.3);
  } else {
    tone('sine', 1300, 1100, t0, 0.22, 0.16);
  }
}
