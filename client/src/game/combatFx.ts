/**
 * OWNER: gameplay worker. Combat visual effects: muzzle flash (+ one shared point light), travelling tracers,
 * impact particles by surface (sand puff, wood splinters, water splash, blood mist, rock / metal sparks),
 * bullet-hole decals, harpoon bolts in flight. Everything is pooled; nothing allocates per shot after warm-up.
 */
import * as THREE from 'three';
import type { HitSurface } from '@shared/sim/colliders';
import type { HitKind } from '@shared/sim/hitscan';

const MAX_PARTICLES = 1400;

/** Soft round sprite + star flash textures drawn once on a canvas. */
function makeTex(kind: 'soft' | 'flash'): THREE.Texture {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d')!;
  if (kind === 'soft') {
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.45, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  } else {
    g.translate(32, 32);
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, 30); gr.addColorStop(0, 'rgba(255,250,225,1)'); gr.addColorStop(0.25, 'rgba(255,200,120,0.9)'); gr.addColorStop(1, 'rgba(255,120,40,0)');
    g.fillStyle = gr;
    for (let i = 0; i < 6; i++) { g.rotate(Math.PI / 3); g.beginPath(); g.moveTo(-3.5, 0); g.lineTo(0, -30 + (i % 2) * 10); g.lineTo(3.5, 0); g.fill(); }
    g.beginPath(); g.arc(0, 0, 11, 0, Math.PI * 2); g.fill();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/** Per-particle size / colour / alpha point sprites. */
class Particles {
  readonly points: THREE.Points;
  private pos = new Float32Array(MAX_PARTICLES * 3);
  private vel = new Float32Array(MAX_PARTICLES * 3);
  private col = new Float32Array(MAX_PARTICLES * 3);
  private size = new Float32Array(MAX_PARTICLES);
  private alpha = new Float32Array(MAX_PARTICLES);
  private life = new Float32Array(MAX_PARTICLES);
  private max = new Float32Array(MAX_PARTICLES);
  private grav = new Float32Array(MAX_PARTICLES);
  private drag = new Float32Array(MAX_PARTICLES);
  private grow = new Float32Array(MAX_PARTICLES);
  private a0 = new Float32Array(MAX_PARTICLES);
  private next = 0;
  private geo = new THREE.BufferGeometry();

  constructor(tex: THREE.Texture, additive: boolean) {
    const g = this.geo;
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, scale: { value: 600 } },
      vertexShader: /* glsl */`
        attribute float size; attribute float alpha; attribute vec3 color;
        varying float vA; varying vec3 vC; uniform float scale;
        void main() { vA = alpha; vC = color; vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * scale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */`
        uniform sampler2D map; varying float vA; varying vec3 vC;
        void main() { vec4 t = texture2D(map, gl_PointCoord); float a = t.a * vA; if (a < 0.01) discard; gl_FragColor = vec4(vC * t.rgb, a); }`,
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, color: THREE.Color, size: number, life: number, opts: { grav?: number; drag?: number; grow?: number; alpha?: number } = {}): void {
    const i = this.next; this.next = (this.next + 1) % MAX_PARTICLES;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.col[i * 3] = color.r; this.col[i * 3 + 1] = color.g; this.col[i * 3 + 2] = color.b;
    this.size[i] = size; this.life[i] = life; this.max[i] = life; this.a0[i] = opts.alpha ?? 1; this.alpha[i] = this.a0[i];
    this.grav[i] = opts.grav ?? 0; this.drag[i] = opts.drag ?? 0; this.grow[i] = opts.grow ?? 0;
  }

  update(dt: number): void {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (this.life[i] <= 0) { if (this.alpha[i] !== 0) this.alpha[i] = 0; continue; }
      this.life[i] -= dt;
      const k = Math.max(0, 1 - this.drag[i] * dt);
      this.vel[i * 3] *= k; this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * k - this.grav[i] * dt; this.vel[i * 3 + 2] *= k;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      this.size[i] += this.grow[i] * dt;
      const f = this.life[i] / this.max[i];
      this.alpha[i] = this.life[i] <= 0 ? 0 : this.a0[i] * Math.min(1, f * 2.2);
    }
    for (const n of ['position', 'color', 'size', 'alpha']) (this.geo.getAttribute(n) as THREE.BufferAttribute).needsUpdate = true;
  }
}

interface Tracer { mesh: THREE.Mesh; ox: number; oy: number; oz: number; dx: number; dy: number; dz: number; len: number; t: number; speed: number; active: boolean; }
interface Bolt { mesh: THREE.Mesh; x: number; y: number; z: number; vx: number; vy: number; vz: number; g: number; active: boolean; life: number; }
interface Decal { mesh: THREE.Mesh; life: number; }

const C = (hex: number) => new THREE.Color(hex);
const SAND = C(0xc9b48a), SAND_D = C(0x9c8762), WOOD = C(0x7a5a3a), WOOD_L = C(0xb08a5e), WATER = C(0xe8f2f2), BLOOD = C(0x6e0f0c), BLOOD_L = C(0x9a1c14), SPARK = C(0xffc070), ROCK = C(0x8d8478), SMOKE = C(0xb9b4aa);

export class CombatFx {
  readonly root = new THREE.Group();
  private soft = makeTex('soft');
  private flashTex = makeTex('flash');
  private dust = new Particles(this.soft, false);
  private glow = new Particles(this.soft, true);
  private tracers: Tracer[] = [];
  private bolts: Bolt[] = [];
  private flashes: { s: THREE.Sprite; t: number }[] = [];
  private decals: Decal[] = [];
  private decalNext = 0;
  readonly light = new THREE.PointLight(0xffb070, 0, 14, 1.6);
  private lightT = 0;
  private tracerMat = new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  private decalMat = new THREE.MeshBasicMaterial({ color: 0x1a1612, transparent: true, opacity: 0.75, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
  private tmp = new THREE.Vector3(); private tmp2 = new THREE.Vector3(); private q = new THREE.Quaternion();

  constructor(private camera: THREE.Camera) {
    this.root.add(this.dust.points, this.glow.points, this.light);
    const tg = new THREE.PlaneGeometry(1, 1); tg.translate(0, 0.5, 0);
    for (let i = 0; i < 40; i++) {
      const m = new THREE.Mesh(tg, this.tracerMat); m.visible = false; m.frustumCulled = false; this.root.add(m);
      this.tracers.push({ mesh: m, ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 0, len: 0, t: 0, speed: 0, active: false });
    }
    const bg = new THREE.CylinderGeometry(0.018, 0.018, 0.9, 5); bg.rotateX(Math.PI / 2);
    const bm = new THREE.MeshStandardMaterial({ color: 0x6b6156, metalness: 0.6, roughness: 0.45 });
    for (let i = 0; i < 8; i++) { const m = new THREE.Mesh(bg, bm); m.visible = false; this.root.add(m); this.bolts.push({ mesh: m, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, g: 0, active: false, life: 0 }); }
    for (let i = 0; i < 6; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.flashTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      s.visible = false; s.renderOrder = 6; this.root.add(s); this.flashes.push({ s, t: 0 });
    }
    const dg = new THREE.CircleGeometry(0.06, 8);
    for (let i = 0; i < 80; i++) { const m = new THREE.Mesh(dg, this.decalMat.clone()); m.visible = false; this.root.add(m); this.decals.push({ mesh: m, life: 0 }); }
  }

  /** Muzzle flash sprite + light burst at a world position along `dir`. */
  muzzle(pos: THREE.Vector3, dir: THREE.Vector3, big = 1): void {
    const f = this.flashes.find((x) => x.t <= 0) ?? this.flashes[0];
    f.t = 0.05; f.s.visible = true; f.s.position.copy(pos).addScaledVector(dir, 0.08);
    f.s.scale.setScalar(0.35 * big * (0.85 + Math.random() * 0.3));
    (f.s.material as THREE.SpriteMaterial).rotation = Math.random() * Math.PI;
    this.light.position.copy(pos).addScaledVector(dir, 0.3);
    this.light.intensity = 26 * big; this.lightT = 0.06;
    // a little smoke
    for (let i = 0; i < 3; i++) this.dust.emit(pos.x + dir.x * 0.2, pos.y + dir.y * 0.2, pos.z + dir.z * 0.2, dir.x * 0.8 + (Math.random() - 0.5) * 0.3, 0.3 + Math.random() * 0.3, dir.z * 0.8 + (Math.random() - 0.5) * 0.3, SMOKE, 0.12, 0.7, { drag: 2.5, grow: 0.35, alpha: 0.25 });
  }

  /** A tracer streak travelling from a to b. */
  tracer(a: THREE.Vector3, b: THREE.Vector3, speed = 380): void {
    const t = this.tracers.find((x) => !x.active) ?? this.tracers[0];
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z; const L = Math.hypot(dx, dy, dz); if (L < 0.5) return;
    Object.assign(t, { ox: a.x, oy: a.y, oz: a.z, dx: dx / L, dy: dy / L, dz: dz / L, len: L, t: 0, speed, active: true });
    t.mesh.visible = true;
  }

  /** Impact particles + decal for a hit. */
  impact(p: THREE.Vector3, n: THREE.Vector3, surface: HitSurface, kind: HitKind): void {
    const r = () => Math.random() - 0.5;
    if (kind === 'none') return;
    switch (surface) {
      case 'water':
        for (let i = 0; i < 14; i++) this.dust.emit(p.x + r() * 0.2, p.y, p.z + r() * 0.2, r() * 1.4, 2.5 + Math.random() * 3.5, r() * 1.4, WATER, 0.09 + Math.random() * 0.07, 0.7, { grav: 9.8, alpha: 0.85 });
        for (let i = 0; i < 4; i++) this.dust.emit(p.x, p.y + 0.05, p.z, r() * 0.8, 0.4, r() * 0.8, WATER, 0.25, 0.9, { grow: 0.6, drag: 2, alpha: 0.5 });
        return;
      case 'flesh':
        for (let i = 0; i < 10; i++) this.dust.emit(p.x, p.y, p.z, n.x * 0.8 + r() * 1.6, n.y * 0.8 + r() * 1.2, n.z * 0.8 + r() * 1.6, i % 2 ? BLOOD : BLOOD_L, 0.12 + Math.random() * 0.08, 0.45, { drag: 3.5, grow: 0.5, grav: 1.5, alpha: 0.8 });
        return;
      case 'wood':
        for (let i = 0; i < 9; i++) this.dust.emit(p.x, p.y, p.z, n.x * 3 + r() * 4, n.y * 3 + Math.random() * 3, n.z * 3 + r() * 4, i % 2 ? WOOD : WOOD_L, 0.035 + Math.random() * 0.03, 0.8, { grav: 9.8, drag: 0.6 });
        for (let i = 0; i < 3; i++) this.dust.emit(p.x, p.y, p.z, n.x * 0.6 + r() * 0.4, n.y * 0.6 + 0.2, n.z * 0.6 + r() * 0.4, WOOD_L, 0.12, 0.6, { drag: 3, grow: 0.4, alpha: 0.35 });
        break;
      case 'rock': case 'metal':
        for (let i = 0; i < 7; i++) this.glow.emit(p.x, p.y, p.z, n.x * 4 + r() * 6, n.y * 4 + Math.random() * 3, n.z * 4 + r() * 6, SPARK, 0.035, 0.18 + Math.random() * 0.12, { grav: 9.8 });
        for (let i = 0; i < 4; i++) this.dust.emit(p.x, p.y, p.z, n.x * 0.9 + r() * 0.6, n.y * 0.9 + 0.2, n.z * 0.9 + r() * 0.6, ROCK, 0.14, 0.8, { drag: 2.5, grow: 0.5, alpha: 0.45 });
        break;
      default: // sand / ground
        for (let i = 0; i < 9; i++) this.dust.emit(p.x, p.y + 0.03, p.z, n.x * 1.2 + r() * 1.6, 1 + Math.random() * 2.2, n.z * 1.2 + r() * 1.6, i % 3 ? SAND : SAND_D, 0.12 + Math.random() * 0.1, 0.9 + Math.random() * 0.5, { grav: 3, drag: 1.8, grow: 0.55, alpha: 0.7 });
        break;
    }
    // bullet hole decal on solid surfaces (not players / water)
    const d = this.decals[this.decalNext]; this.decalNext = (this.decalNext + 1) % this.decals.length;
    d.mesh.visible = true; d.life = 25;
    d.mesh.position.copy(p).addScaledVector(n, 0.012);
    this.q.setFromUnitVectors(this.tmp.set(0, 0, 1), this.tmp2.copy(n).normalize()); d.mesh.quaternion.copy(this.q);
    d.mesh.scale.setScalar(surface === 'sand' ? 1.6 : 1);
    (d.mesh.material as THREE.MeshBasicMaterial).opacity = surface === 'sand' ? 0.35 : 0.75;
  }

  /** Harpoon bolt in flight. */
  bolt(o: number[], v: number[], g: number): number {
    const i = this.bolts.findIndex((b) => !b.active); const b = this.bolts[i >= 0 ? i : 0];
    Object.assign(b, { x: o[0], y: o[1], z: o[2], vx: v[0], vy: v[1], vz: v[2], g, active: true, life: 4 });
    b.mesh.visible = true;
    return i >= 0 ? i : 0;
  }
  endBolt(i: number, at?: number[]): void {
    const b = this.bolts[i]; if (!b) return;
    if (at) { b.x = at[0]; b.y = at[1]; b.z = at[2]; b.vx = b.vy = b.vz = 0; b.g = 0; b.life = 6; } // stuck in the target
    else { b.active = false; b.mesh.visible = false; }
  }

  update(dt: number): void {
    this.dust.update(dt); this.glow.update(dt);
    if (this.lightT > 0) { this.lightT -= dt; if (this.lightT <= 0) this.light.intensity = 0; else this.light.intensity *= 0.6; }
    for (const f of this.flashes) if (f.t > 0) { f.t -= dt; if (f.t <= 0) f.s.visible = false; }
    const cam = this.camera.position;
    for (const t of this.tracers) {
      if (!t.active) continue;
      t.t += dt * t.speed;
      const head = Math.min(t.len, t.t), tail = Math.max(0, head - Math.min(7, t.speed * 0.022));
      if (tail >= t.len - 0.01) { t.active = false; t.mesh.visible = false; continue; }
      const m = t.mesh;
      m.position.set(t.ox + t.dx * tail, t.oy + t.dy * tail, t.oz + t.dz * tail);
      // Orient: local +Y along the shot, face the camera around that axis.
      const ax = this.tmp.set(t.dx, t.dy, t.dz);
      const toCam = this.tmp2.set(cam.x - m.position.x, cam.y - m.position.y, cam.z - m.position.z);
      const side = new THREE.Vector3().crossVectors(ax, toCam).normalize();
      const fwd = new THREE.Vector3().crossVectors(side, ax);
      m.matrixAutoUpdate = false;
      const len = head - tail; const w = 0.022 + Math.min(0.05, toCam.length() * 0.0009);
      m.matrix.makeBasis(side.multiplyScalar(w), ax.clone().multiplyScalar(len), fwd);
      m.matrix.setPosition(m.position);
    }
    for (const b of this.bolts) {
      if (!b.active) continue;
      b.life -= dt; if (b.life <= 0) { b.active = false; b.mesh.visible = false; continue; }
      b.vy -= b.g * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
      b.mesh.position.set(b.x, b.y, b.z);
      if (Math.hypot(b.vx, b.vy, b.vz) > 0.1) b.mesh.lookAt(b.x + b.vx, b.y + b.vy, b.z + b.vz);
    }
    for (const d of this.decals) {
      if (!d.mesh.visible) continue;
      d.life -= dt; if (d.life <= 0) d.mesh.visible = false;
      else if (d.life < 3) (d.mesh.material as THREE.MeshBasicMaterial).opacity = Math.min((d.mesh.material as THREE.MeshBasicMaterial).opacity, d.life / 3 * 0.75);
    }
  }

  dispose(): void { this.root.removeFromParent(); }
}
