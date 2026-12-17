/**
 * OWNER: gameplay worker. Combat visual effects: muzzle flash (+ one shared point light), travelling tracers,
 * impact particles by surface (sand puff, wood splinters, water splash, blood mist, rock / metal sparks),
 * bullet-hole decals, harpoon bolts in flight. Everything is pooled; nothing allocates per shot after warm-up.
 */
import * as THREE from 'three';
import type { HitSurface } from '@shared/sim/colliders';
import type { HitKind } from '@shared/sim/hitscan';
import { caveRoofTop } from '@shared/sim/caveRoof';

const MAX_PARTICLES = 1400;

/** Soft round sprite + star flash textures drawn once on a canvas. */
function makeTex(kind: 'soft' | 'flash' | 'wisp'): THREE.Texture {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d')!;
  if (kind === 'wisp') {
    // polish5: torn, uneven smoke flake (several offset soft lobes, low alpha core), never a clean disc.
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + Math.random() * 0.6, r = 6 + Math.random() * 9;
      const x = 32 + Math.cos(a) * r, y = 32 + Math.sin(a) * r, rad = 9 + Math.random() * 8;
      const gr = g.createRadialGradient(x, y, 0, x, y, rad); gr.addColorStop(0, 'rgba(255,255,255,0.32)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    }
  } else if (kind === 'soft') {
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
        void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0);
          // polish5: particles thin out within ~2 m of the camera and never grow past ~140 px, so a puff at the
          // muzzle can't paint a disc over the target.
          vA = alpha * smoothstep(0.5, 2.2, -mv.z); vC = color;
          gl_PointSize = min(140.0, size * scale / max(0.1, -mv.z)); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */`
        uniform sampler2D map; varying float vA; varying vec3 vC;
        void main() { vec4 t = texture2D(map, gl_PointCoord); float a = t.a * vA; if (a < 0.01) discard; gl_FragColor = vec4(vC * t.rgb, a); }`,
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, color: THREE.Color, size: number, life: number, opts: { grav?: number; drag?: number; grow?: number; alpha?: number; lit?: number } = {}): void {
    const i = this.next; this.next = (this.next + 1) % MAX_PARTICLES;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    const L = opts.lit ?? 1;
    this.col[i * 3] = color.r * L; this.col[i * 3 + 1] = color.g * L; this.col[i * 3 + 2] = color.b * L;
    this.size[i] = size; this.life[i] = life; this.max[i] = life; this.a0[i] = (opts.alpha ?? 1) * (L < 1 ? 0.45 + 0.55 * L : 1); this.alpha[i] = this.a0[i];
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

/** Bullet-hole decal textures per surface (dark core, torn rim). */
function makeDecalTex(kind: 'hole' | 'metal' | 'wood' | 'sand'): THREE.Texture {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d')!;
  g.translate(32, 32);
  if (kind === 'sand') {
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, 30); gr.addColorStop(0, 'rgba(40,30,20,0.85)'); gr.addColorStop(0.5, 'rgba(70,55,35,0.45)'); gr.addColorStop(1, 'rgba(90,70,45,0)');
    g.fillStyle = gr; g.fillRect(-32, -32, 64, 64);
  } else {
    // scorch / chipped ring
    const ring = g.createRadialGradient(0, 0, 4, 0, 0, 30);
    if (kind === 'metal') { ring.addColorStop(0, 'rgba(230,225,210,0.9)'); ring.addColorStop(0.35, 'rgba(170,165,150,0.55)'); ring.addColorStop(1, 'rgba(60,55,50,0)'); }
    else if (kind === 'wood') { ring.addColorStop(0, 'rgba(225,190,140,0.9)'); ring.addColorStop(0.45, 'rgba(160,120,80,0.5)'); ring.addColorStop(1, 'rgba(60,40,25,0)'); }
    else { ring.addColorStop(0, 'rgba(200,195,185,0.75)'); ring.addColorStop(0.4, 'rgba(120,115,105,0.45)'); ring.addColorStop(1, 'rgba(40,40,40,0)'); }
    g.fillStyle = ring;
    // jagged rim
    g.beginPath();
    for (let i = 0; i <= 18; i++) { const a = (i / 18) * Math.PI * 2; const r = (kind === 'wood' ? 18 : 22) + Math.random() * 9; g.lineTo(Math.cos(a) * r * (kind === 'wood' ? 1.5 : 1), Math.sin(a) * r * (kind === 'wood' ? 0.7 : 1)); }
    g.fill();
    // hole
    const h = g.createRadialGradient(0, 0, 0, 0, 0, 8); h.addColorStop(0, 'rgba(8,6,5,1)'); h.addColorStop(0.7, 'rgba(15,12,10,0.95)'); h.addColorStop(1, 'rgba(20,16,12,0)');
    g.fillStyle = h; g.beginPath(); g.arc(0, 0, 8, 0, Math.PI * 2); g.fill();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export type ShellKind = 'brass' | 'rifle' | 'shell';
/** Floor under a falling case: height + surface, or null over open water. */
export type ShellFloor = (x: number, y: number, z: number) => { y: number; surface: string } | null;
interface Shell { mesh: THREE.Object3D; kind: ShellKind; vx: number; vy: number; vz: number; wx: number; wy: number; wz: number; life: number; bounces: number; rest: boolean; }

interface Tracer { mesh: THREE.Mesh; ox: number; oy: number; oz: number; dx: number; dy: number; dz: number; len: number; t: number; speed: number; active: boolean; }
interface Bolt { mesh: THREE.Mesh; x: number; y: number; z: number; vx: number; vy: number; vz: number; g: number; active: boolean; life: number; }
interface Decal { mesh: THREE.Object3D; life: number; tex: number; alpha: number; }
/**
 * play7: bullet holes and spent cases were one draw each (120 + 64 pooled meshes, each hole with its own material
 * clone for the fade): a firefight left ~100 extra draws for 40 s. Now the pool entries are plain transforms and
 * each frame packs the live ones into one InstancedMesh per hole texture / case kind; the hole fade is a per-instance
 * alpha attribute.
 */
function instancedAlpha(mat: THREE.MeshBasicMaterial): THREE.MeshBasicMaterial {
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = 'attribute float aAlpha;\nvarying float vAlpha;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vAlpha = aAlpha;');
    sh.fragmentShader = 'varying float vAlpha;\n' + sh.fragmentShader.replace('#include <alphamap_fragment>', '#include <alphamap_fragment>\n  diffuseColor.a *= vAlpha;');
  };
  mat.customProgramCacheKey = () => 'play7-decal-alpha';
  return mat;
}
const DECAL_N = 120;

const C = (hex: number) => new THREE.Color(hex);
const SAND = C(0xc9b48a), SAND_D = C(0x9c8762), WOOD = C(0x7a5a3a), WOOD_L = C(0xb08a5e), WATER = C(0xe8f2f2), BLOOD = C(0x6e0f0c), BLOOD_L = C(0x9a1c14), SPARK = C(0xffc070), ROCK = C(0x8d8478), SMOKE = C(0xb9b4aa), SMOKE_DIM = C(0x8f8b84), FLASH = C(0xffd9a0); // polish5: SMOKE_DIM / FLASH

export class CombatFx {
  readonly root = new THREE.Group();
  private soft = makeTex('soft');
  private flashTex = makeTex('flash');
  private dust = new Particles(this.soft, false);
  private smoke = new Particles(makeTex('wisp'), false); // polish5
  private glow = new Particles(this.soft, true);
  private tracers: Tracer[] = [];
  private bolts: Bolt[] = [];
  private flashes: { s: THREE.Sprite; t: number }[] = [];
  private decals: Decal[] = [];
  private decalNext = 0;
  private decalInst: THREE.InstancedMesh[] = []; // play7: hole, metal, wood, sand
  private shellInst = new Map<ShellKind, THREE.InstancedMesh>(); // play7
  readonly light = new THREE.PointLight(0xffb070, 0, 14, 1.6);
  private lightT = 0;
  private tracerMat = new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  private decalMat = new THREE.MeshBasicMaterial({ color: 0x1a1612, transparent: true, opacity: 0.75, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
  private tmp = new THREE.Vector3(); private tmp2 = new THREE.Vector3(); private q = new THREE.Quaternion();
  private decalTex = { hole: makeDecalTex('hole'), metal: makeDecalTex('metal'), wood: makeDecalTex('wood'), sand: makeDecalTex('sand') };
  private shells: Shell[] = [];
  private shellNext = 0;
  /** Ground query for spent cases (set by gameplay: terrain, structures, boat decks). */
  shellFloor: ShellFloor | null = null;
  /** A case hit the floor (first bounce): position, kind, surface (sound). */
  onShellLand: ((p: THREE.Vector3, kind: ShellKind, surface: string) => void) | null = null;
  private smokeT = 0;

  constructor(private camera: THREE.Camera) {
    this.root.add(this.dust.points, this.smoke.points, this.glow.points, this.light);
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
    const dg = new THREE.PlaneGeometry(0.16, 0.16);
    for (const tex of [this.decalTex.hole, this.decalTex.metal, this.decalTex.wood, this.decalTex.sand]) { // play7: instanced
      const mat = instancedAlpha(this.decalMat.clone()); mat.color.set(0xffffff); mat.map = tex; mat.opacity = 1;
      const g = dg.clone(); g.setAttribute('aAlpha', new THREE.InstancedBufferAttribute(new Float32Array(DECAL_N), 1));
      const im = new THREE.InstancedMesh(g, mat, DECAL_N); im.count = 0; im.frustumCulled = false; im.name = 'decals'; this.root.add(im); this.decalInst.push(im);
    }
    for (let i = 0; i < DECAL_N; i++) { const m = new THREE.Object3D(); m.visible = false; this.decals.push({ mesh: m, life: 0, tex: 0, alpha: 0 }); }
    // Spent cases: brass pistol / rifle cases, red plastic shotgun shells (real sizes).
    const brass = new THREE.MeshStandardMaterial({ color: 0xc9a14a, metalness: 0.9, roughness: 0.35 });
    const red = new THREE.MeshStandardMaterial({ color: 0x8e2a1c, metalness: 0, roughness: 0.6 });
    const geo = { brass: new THREE.CylinderGeometry(0.0048, 0.0048, 0.02, 6), rifle: new THREE.CylinderGeometry(0.0055, 0.0062, 0.055, 6), shell: new THREE.CylinderGeometry(0.0095, 0.0095, 0.065, 8) };
    for (let i = 0; i < 64; i++) {
      const kind: ShellKind = i < 36 ? 'brass' : i < 52 ? 'rifle' : 'shell';
      const m = new THREE.Object3D(); m.visible = false; // play7: drawn through shellInst
      this.shells.push({ mesh: m, kind, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, life: 0, bounces: 0, rest: false });
    }
    for (const kind of ['brass', 'rifle', 'shell'] as ShellKind[]) {
      const im = new THREE.InstancedMesh(geo[kind], kind === 'shell' ? red : brass, this.shells.filter((x) => x.kind === kind).length);
      im.count = 0; im.frustumCulled = false; im.castShadow = false; im.name = 'shells'; this.root.add(im); this.shellInst.set(kind, im);
    }
  }

  /** Muzzle flash sprite + light burst at a world position along `dir`. */
  muzzle(pos: THREE.Vector3, dir: THREE.Vector3, big = 1): void {
    const f = this.flashes.find((x) => x.t <= 0) ?? this.flashes[0];
    f.t = 0.05; f.s.visible = true; f.s.position.copy(pos).addScaledVector(dir, 0.08);
    f.s.scale.setScalar(0.35 * big * (0.85 + Math.random() * 0.3));
    (f.s.material as THREE.SpriteMaterial).rotation = Math.random() * Math.PI;
    this.light.position.copy(pos).addScaledVector(dir, 0.3);
    this.light.intensity = 26 * big; this.lightT = 0.06;
    // polish5: a hot additive core on top of the star (reads as a flash, not a sprite), then three short, dim smoke
    // flakes pushed out along the barrel. Particles fade out near the camera (shader), so nothing covers the target.
    const r = () => Math.random() - 0.5;
    this.glow.emit(pos.x + dir.x * 0.06, pos.y + dir.y * 0.06, pos.z + dir.z * 0.06, 0, 0, 0, FLASH, 0.07 * big, 0.045, { alpha: 0.9 });
    for (let i = 0; i < 3; i++) {
      const sp = 1.2 + Math.random() * 1.6 * big;
      this.smoke.emit(pos.x + dir.x * 0.08, pos.y + dir.y * 0.08, pos.z + dir.z * 0.08, dir.x * sp + r() * 0.25, dir.y * sp + 0.12 + r() * 0.15, dir.z * sp + r() * 0.25, SMOKE_DIM, 0.035 + 0.02 * big, 0.28 + Math.random() * 0.2, { drag: 6, grow: 0.3 * big, alpha: 0.16 });
    }
    this.smokeT = Math.min(3, this.smokeT + 0.25 * big);
  }

  /** Barrel smoke after sustained fire: call every frame with the current muzzle (wisps while hot). */
  barrelSmoke(pos: THREE.Vector3, dt: number): void {
    if (this.smokeT <= 0.6) { this.smokeT = Math.max(0, this.smokeT - dt); return; }
    this.smokeT = Math.max(0, this.smokeT - dt * 0.6);
    if (Math.random() < dt * 14 * Math.min(1, this.smokeT - 0.6)) this.smoke.emit(pos.x, pos.y, pos.z, (Math.random() - 0.5) * 0.05, 0.3 + Math.random() * 0.15, (Math.random() - 0.5) * 0.05, SMOKE_DIM, 0.03, 1.4, { drag: 0.6, grow: 0.1, alpha: 0.1 }); // polish5: dimmer wisps
  }

  /** Eject a spent case from `pos` toward `dir` (right/up of the gun), inheriting the shooter's velocity. */
  shell(kind: ShellKind, pos: THREE.Vector3, dir: THREE.Vector3, carry?: THREE.Vector3): void {
    const pool = this.shells.filter((x) => x.kind === kind);
    let sh = pool.find((x) => x.life <= 0);
    if (!sh) { sh = pool[this.shellNext++ % pool.length]; }
    const sp = (kind === 'shell' ? 1.2 : 2.4) + Math.random() * 1.2;
    sh.mesh.position.copy(pos); sh.mesh.visible = true;
    sh.mesh.quaternion.setFromUnitVectors(this.tmp.set(0, 1, 0), this.tmp2.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize());
    sh.vx = dir.x * sp + (carry?.x ?? 0); sh.vy = dir.y * sp + 0.6 + Math.random() * 0.8 + (carry?.y ?? 0); sh.vz = dir.z * sp + (carry?.z ?? 0);
    sh.wx = (Math.random() - 0.5) * 40; sh.wy = (Math.random() - 0.5) * 30; sh.wz = (Math.random() - 0.5) * 40;
    sh.life = 9; sh.bounces = 0; sh.rest = false;
  }

  private updateShells(dt: number): void {
    for (const sh of this.shells) {
      if (sh.life <= 0) continue;
      sh.life -= dt;
      const m = sh.mesh;
      if (sh.life <= 0) { m.visible = false; continue; }
      if (sh.rest) continue;
      sh.vy -= 9.8 * dt;
      const p = m.position; p.x += sh.vx * dt; p.y += sh.vy * dt; p.z += sh.vz * dt;
      m.rotateX(sh.wx * dt); m.rotateY(sh.wy * dt); m.rotateZ(sh.wz * dt);
      const fl = this.shellFloor ? this.shellFloor(p.x, p.y + 0.3, p.z) : null;
      if (!fl) { if (p.y < -2) { sh.life = 0; m.visible = false; } continue; }
      if (fl.surface === 'water' && p.y <= fl.y) {
        for (let i = 0; i < 3; i++) this.dust.emit(p.x, fl.y, p.z, (Math.random() - 0.5) * 0.5, 0.8 + Math.random(), (Math.random() - 0.5) * 0.5, WATER, 0.03, 0.4, { grav: 9.8, alpha: 0.8 });
        if (sh.bounces === 0) this.onShellLand?.(p, sh.kind, 'water');
        sh.life = 0; m.visible = false; continue;
      }
      const floorY = fl.y + (sh.kind === 'shell' ? 0.0095 : 0.005);
      if (p.y < floorY) {
        p.y = floorY;
        if (sh.bounces === 0 || Math.abs(sh.vy) > 1.2) this.onShellLand?.(p, sh.kind, fl.surface);
        sh.bounces++;
        const soft = fl.surface === 'sand';
        sh.vy = -sh.vy * (soft ? 0.12 : 0.38); sh.vx *= soft ? 0.25 : 0.55; sh.vz *= soft ? 0.25 : 0.55;
        sh.wx *= 0.5; sh.wy *= 0.5; sh.wz *= 0.5;
        if (Math.abs(sh.vy) < 0.35 && Math.hypot(sh.vx, sh.vz) < 0.25) {
          sh.rest = true;
          // Lie on its side, random heading.
          m.quaternion.setFromAxisAngle(this.tmp.set(0, 1, 0), Math.random() * Math.PI * 2).multiply(this.q.setFromAxisAngle(this.tmp2.set(1, 0, 0), Math.PI / 2));
          if (soft) p.y -= 0.004; // half buried
        }
      }
    }
  }

  /** A tracer streak travelling from a to b. */
  tracer(a: THREE.Vector3, b: THREE.Vector3, speed = 380): void {
    const t = this.tracers.find((x) => !x.active) ?? this.tracers[0];
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z; const L = Math.hypot(dx, dy, dz); if (L < 0.5) return;
    Object.assign(t, { ox: a.x, oy: a.y, oz: a.z, dx: dx / L, dy: dy / L, dz: dz / L, len: L, t: 0, speed, active: true });
    t.mesh.visible = true;
  }

  /** Impact particles + decal for a hit. */
  impact(p: THREE.Vector3, n: THREE.Vector3, surface: HitSurface, kind: HitKind, parts: 'all' | 'puff' | 'decal' = 'all'): void {
    const r = () => Math.random() - 0.5;
    if (kind === 'none') return;
    if (parts === 'decal') { if (surface !== 'water' && surface !== 'flesh') this.decal(p, n, surface); return; }
    // first15: unlit puffs glowed in caves and at dusk. Tint and thin them by the light where they land; the sand,
    // rock and splinter puffs are also smaller and fainter than before.
    const L = this.litAt(p);
    switch (surface) {
      case 'water':
        for (let i = 0; i < 12; i++) this.dust.emit(p.x + r() * 0.2, p.y, p.z + r() * 0.2, r() * 1.4, 2.5 + Math.random() * 3.5, r() * 1.4, WATER, 0.08 + Math.random() * 0.06, 0.7, { grav: 9.8, alpha: 0.75, lit: L });
        for (let i = 0; i < 3; i++) this.dust.emit(p.x, p.y + 0.05, p.z, r() * 0.8, 0.4, r() * 0.8, WATER, 0.2, 0.8, { grow: 0.45, drag: 2, alpha: 0.35, lit: L });
        return;
      case 'flesh':
        for (let i = 0; i < 10; i++) this.dust.emit(p.x, p.y, p.z, n.x * 0.8 + r() * 1.6, n.y * 0.8 + r() * 1.2, n.z * 0.8 + r() * 1.6, i % 2 ? BLOOD : BLOOD_L, 0.1 + Math.random() * 0.07, 0.45, { drag: 3.5, grow: 0.4, grav: 1.5, alpha: 0.75, lit: Math.max(0.5, L) });
        return;
      case 'wood':
        for (let i = 0; i < 9; i++) this.dust.emit(p.x, p.y, p.z, n.x * 3 + r() * 4, n.y * 3 + Math.random() * 3, n.z * 3 + r() * 4, i % 2 ? WOOD : WOOD_L, 0.03 + Math.random() * 0.025, 0.8, { grav: 9.8, drag: 0.6, lit: L });
        for (let i = 0; i < 2; i++) this.dust.emit(p.x, p.y, p.z, n.x * 0.6 + r() * 0.4, n.y * 0.6 + 0.2, n.z * 0.6 + r() * 0.4, WOOD_L, 0.08, 0.5, { drag: 3, grow: 0.25, alpha: 0.22, lit: L });
        break;
      case 'rock': case 'metal':
        for (let i = 0; i < 7; i++) this.glow.emit(p.x, p.y, p.z, n.x * 4 + r() * 6, n.y * 4 + Math.random() * 3, n.z * 4 + r() * 6, SPARK, 0.035, 0.18 + Math.random() * 0.12, { grav: 9.8 });
        for (let i = 0; i < 3; i++) this.dust.emit(p.x, p.y, p.z, n.x * 0.9 + r() * 0.6, n.y * 0.9 + 0.2, n.z * 0.9 + r() * 0.6, ROCK, 0.09, 0.6, { drag: 2.5, grow: 0.3, alpha: 0.28, lit: L });
        break;
      default: // sand / ground
        for (let i = 0; i < 7; i++) this.dust.emit(p.x, p.y + 0.03, p.z, n.x * 1.2 + r() * 1.6, 1 + Math.random() * 2.2, n.z * 1.2 + r() * 1.6, i % 3 ? SAND : SAND_D, 0.07 + Math.random() * 0.06, 0.7 + Math.random() * 0.4, { grav: 3, drag: 1.8, grow: 0.32, alpha: 0.42, lit: L });
        break;
    }
    if (surface === 'metal') for (let i = 0; i < 6; i++) this.glow.emit(p.x, p.y, p.z, n.x * 6 + r() * 8, n.y * 6 + Math.random() * 4, n.z * 6 + r() * 8, SPARK, 0.025, 0.12 + Math.random() * 0.1, { grav: 9.8 });
    if (parts === 'all') this.decal(p, n, surface);
  }

  /** Daylight at the scene's sun (0 night .. 1 day), refreshed every couple of seconds. */
  private day = 1; private dayT = 0; private sun: THREE.DirectionalLight | null = null;
  private refreshDay(dt: number): void {
    if ((this.dayT -= dt) > 0) return; this.dayT = 2;
    let root: THREE.Object3D = this.root; while (root.parent) root = root.parent;
    if (!this.sun?.parent) { this.sun = null; root.traverse((o) => { if (!this.sun && (o as THREE.DirectionalLight).isDirectionalLight) this.sun = o as THREE.DirectionalLight; }); }
    if (!this.sun) return;
    const d = this.tmp.copy(this.sun.position).sub(this.sun.target.position).normalize();
    this.day = THREE.MathUtils.smoothstep(d.y, -0.08, 0.35);
  }
  /** Brightness multiplier for an unlit puff at `p`: darker at night and under the cave roof. */
  private litAt(p: THREE.Vector3): number {
    const cave = caveRoofTop(p.x, p.z) > p.y + 0.5 ? 0.32 : 1;
    return Math.max(0.16, (0.25 + 0.75 * this.day) * cave);
  }

  /** Bullet hole on solid surfaces (surface-specific texture, random spin and size). */
  private decal(p: THREE.Vector3, n: THREE.Vector3, surface: HitSurface): void {
    const d = this.decals[this.decalNext]; this.decalNext = (this.decalNext + 1) % this.decals.length;
    d.mesh.visible = true; d.life = 40;
    d.mesh.position.copy(p).addScaledVector(n, 0.01);
    this.q.setFromUnitVectors(this.tmp.set(0, 0, 1), this.tmp2.copy(n).normalize()); d.mesh.quaternion.copy(this.q);
    d.mesh.rotateZ(Math.random() * Math.PI * 2);
    d.mesh.scale.setScalar((surface === 'sand' ? 1.8 : surface === 'wood' ? 1.1 : 0.9) * (0.8 + Math.random() * 0.4));
    d.tex = surface === 'metal' ? 1 : surface === 'wood' ? 2 : surface === 'sand' ? 3 : 0;
    d.alpha = surface === 'sand' ? 0.7 : 0.95;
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
    this.refreshDay(dt);
    this.dust.update(dt); this.smoke.update(dt); this.glow.update(dt); this.updateShells(dt);
    if (this.lightT > 0) { this.lightT -= dt; if (this.lightT <= 0) this.light.intensity = 0; else this.light.intensity *= 0.6; }
    for (const f of this.flashes) if (f.t > 0) { f.t -= dt; if (f.t <= 0) f.s.visible = false; }
    const cam = this.camera.position;
    for (const t of this.tracers) {
      if (!t.active) continue;
      t.t += dt * t.speed;
      const head = Math.min(t.len, t.t), tail = Math.max(0, t.t - Math.min(7, t.speed * 0.022));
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
    // play7: pack live holes (within 45 m; farther ones are sub-pixel) into the per-texture instanced meshes
    const cp = this.camera.position;
    for (const im of this.decalInst) im.count = 0;
    for (const d of this.decals) {
      if (!d.mesh.visible) continue;
      d.life -= dt; if (d.life <= 0) { d.mesh.visible = false; continue; }
      if (d.life < 3) d.alpha = Math.min(d.alpha, d.life / 3 * 0.95);
      if (d.mesh.position.distanceToSquared(cp) > 45 * 45) continue;
      const im = this.decalInst[d.tex]; const k = im.count++;
      d.mesh.updateMatrix(); im.setMatrixAt(k, d.mesh.matrix); (im.geometry.getAttribute('aAlpha') as THREE.BufferAttribute).setX(k, d.alpha);
    }
    for (const im of this.decalInst) if (im.count) { im.instanceMatrix.needsUpdate = true; im.geometry.getAttribute('aAlpha').needsUpdate = true; }
    for (const im of this.shellInst.values()) im.count = 0;
    for (const sh of this.shells) {
      if (sh.life <= 0 || !sh.mesh.visible || sh.mesh.position.distanceToSquared(cp) > 30 * 30) continue;
      const im = this.shellInst.get(sh.kind)!; sh.mesh.updateMatrix(); im.setMatrixAt(im.count++, sh.mesh.matrix);
    }
    for (const im of this.shellInst.values()) if (im.count) im.instanceMatrix.needsUpdate = true;
  }

  dispose(): void { this.root.removeFromParent(); }
}
