/**
 * OWNER: events worker (events6). Client side of world events (server/src/events/director.ts):
 *  - world visuals per event: the supply barge (procedural, on the very colliders the sim uses), the smugglers' drop
 *    (parachute crate under a red flare), the extraction buoy (lamp, light beam, ring of floats), heavy-cargo red smoke,
 *    the squall (cloud cap + rain curtain from afar; rain, dark sky and lightning inside)
 *  - beacons readable from far: smoke columns / light beams rise 80-140 m
 *  - the E target for prying the drop and extracting at the buoy, compass markers, the events panel, radio subtitles
 *    with a radio crackle and an event sting, and the chart (M)
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { waveHeight, squallStrength } from '@shared/waves';
import { SIM_DT } from '@shared/sim/types';
import type { PlayerState } from '@shared/sim/types';
import { BARGE, BARGE_BOXES, BUOY, DROP, EVENT_COLOR, FLARE, squallCentre, type WorldEventView, type RadioCall } from '@shared/events';
import { loadAsset, getTexture } from '../assets/loader';
import { totalValue } from '@shared/items';
import { applyWeathering } from '../render/weathering';
import { EventsPanel } from '../ui/events';
import { EventsMap } from '../ui/eventsMap';
import { eventSound } from './eventsAudio';
import type { NetClient } from '../net/netClient';

export interface EventsHooks {
  myPos: THREE.Vector3;
  /** Wave clock of the drawn ocean (squall cell position). */
  waveT(): number;
  /** Camera yaw for the chart arrow. */
  yaw(): number;
}
export interface EventMarker { x: number; z: number; color: string; label: string; kind: string; }

const WIND = new THREE.Vector3(0.9, 0, 0.45); // m/s drift of smoke per second of age, toward the sun-side quarter

// ───────────────────────── smoke column (soft points) ─────────────────────────
let puffTex: THREE.Texture | null = null;
function puff(): THREE.Texture {
  if (puffTex) return puffTex;
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(32, 32, 2, 32, 32, 31); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.45, 'rgba(255,255,255,.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  // a little lumpiness
  for (let k = 0; k < 14; k++) { g.globalCompositeOperation = 'destination-out'; g.fillStyle = 'rgba(0,0,0,.18)'; g.beginPath(); g.arc(32 + Math.sin(k * 2.4) * 20, 32 + Math.cos(k * 1.7) * 20, 6 + (k % 4) * 2, 0, Math.PI * 2); g.fill(); }
  puffTex = new THREE.CanvasTexture(c); return puffTex;
}
const SMOKE_VS = `attribute float aSize; attribute float aAlpha; varying float vA; varying float vH; uniform float uScale;
void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * mv; gl_PointSize = aSize * uScale / max(1.0, -mv.z); vA = aAlpha; vH = position.y; }`;
const SMOKE_FS = `uniform sampler2D uTex; uniform vec3 uColor; uniform vec3 uTop; uniform float uH; varying float vA; varying float vH;
void main(){ vec4 t = texture2D(uTex, gl_PointCoord); float a = t.a * vA; if (a < 0.01) discard; vec3 c = mix(uColor, uTop, clamp(vH / uH, 0.0, 1.0)); gl_FragColor = vec4(c * (0.75 + 0.35 * t.r), a); }`;

class Smoke {
  readonly points: THREE.Points;
  private pos: Float32Array; private size: Float32Array; private alpha: Float32Array;
  private age: Float32Array; private life: Float32Array; private seed: Float32Array; private vel: Float32Array;
  private next = 0; private acc = 0;
  /** Emitter on / off (live particles finish their life). */
  on = true;
  readonly origin = new THREE.Vector3();
  constructor(private n: number, color: number, top: number, private o: { rate: number; rise: number; life: number; s0: number; s1: number; alpha: number; height: number }) {
    this.pos = new Float32Array(n * 3); this.size = new Float32Array(n); this.alpha = new Float32Array(n);
    this.age = new Float32Array(n).fill(1e9); this.life = new Float32Array(n).fill(1); this.seed = new Float32Array(n); this.vel = new Float32Array(n * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1)); g.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    const m = new THREE.ShaderMaterial({
      uniforms: { uTex: { value: puff() }, uColor: { value: new THREE.Color(color) }, uTop: { value: new THREE.Color(top) }, uScale: { value: 600 }, uH: { value: o.height } },
      vertexShader: SMOKE_VS, fragmentShader: SMOKE_FS, transparent: true, depthWrite: false,
    });
    this.points = new THREE.Points(g, m); this.points.frustumCulled = false; this.points.renderOrder = 5;
  }
  update(dt: number, camera: THREE.PerspectiveCamera, h: number): void {
    (this.points.material as THREE.ShaderMaterial).uniforms.uScale.value = h / (2 * Math.tan((camera.fov * Math.PI) / 360));
    if (this.on) {
      this.acc += dt * this.o.rate;
      while (this.acc >= 1) {
        this.acc -= 1; const i = this.next; this.next = (this.next + 1) % this.n;
        this.age[i] = 0; this.life[i] = this.o.life * (0.8 + Math.random() * 0.4); this.seed[i] = Math.random();
        this.pos[i * 3] = this.origin.x + (Math.random() - 0.5) * 0.6; this.pos[i * 3 + 1] = this.origin.y; this.pos[i * 3 + 2] = this.origin.z + (Math.random() - 0.5) * 0.6;
        this.vel[i * 3] = (Math.random() - 0.5) * 0.8; this.vel[i * 3 + 1] = this.o.rise * (0.8 + Math.random() * 0.4); this.vel[i * 3 + 2] = (Math.random() - 0.5) * 0.8;
      }
    }
    for (let i = 0; i < this.n; i++) {
      const a = (this.age[i] += dt); const k = a / this.life[i];
      if (k >= 1) { this.alpha[i] = 0; continue; }
      const slow = Math.exp(-a * 0.08);
      this.pos[i * 3] += (this.vel[i * 3] * slow + WIND.x * Math.min(1, a / 6)) * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * slow * dt;
      this.pos[i * 3 + 2] += (this.vel[i * 3 + 2] * slow + WIND.z * Math.min(1, a / 6)) * dt;
      this.size[i] = this.o.s0 + (this.o.s1 - this.o.s0) * Math.sqrt(k);
      this.alpha[i] = this.o.alpha * Math.min(1, a / 0.6) * (1 - k) * (1 - k);
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true; g.attributes.aSize.needsUpdate = true; g.attributes.aAlpha.needsUpdate = true;
  }
  get alive(): boolean { if (this.on) return true; for (let i = 0; i < this.n; i++) if (this.alpha[i] > 0.002) return true; return false; }
  dispose(): void { this.points.geometry.dispose(); (this.points.material as THREE.Material).dispose(); this.points.removeFromParent(); }
}

// ───────────────────────── materials ─────────────────────────
function std(color: number, rough = 0.82, metal = 0.25): THREE.MeshStandardMaterial { return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal }); }
function texturedSteel(color: number, rep: [number, number], key: 'tex_rusty_metal_02_diff' | 'tex_rusty_metal_sheet_diff' = 'tex_rusty_metal_02_diff'): THREE.MeshStandardMaterial {
  const m = std(color, 0.78, 0.3);
  getTexture(key).then((t) => { const c = t.clone(); c.repeat.set(rep[0], rep[1]); c.needsUpdate = true; m.map = c; m.needsUpdate = true; }, () => {});
  applyWeathering(m, { streaks: 1.4, moss: 0.3, chips: 1.2 });
  return m;
}

// ───────────────────────── barge ─────────────────────────
function buildBarge(): { root: THREE.Group; stack: THREE.Vector3 } {
  const root = new THREE.Group(); root.name = 'event_barge';
  const hullM = texturedSteel(0x7a3b28, [6, 1]);             // red-oxide hull
  const deckM = texturedSteel(0x6d675c, [3, 8], 'tex_rusty_metal_sheet_diff');
  const railM = texturedSteel(0x4f7f7a, [8, 1]);             // faded teal bulwarks
  const houseM = texturedSteel(0xcfc6b2, [2, 1]);            // off-white wheelhouse
  const contA = texturedSteel(0x3f6c6a, [3, 1], 'tex_rusty_metal_sheet_diff');
  const contB = texturedSteel(0x8a4a2e, [3, 1], 'tex_rusty_metal_sheet_diff');
  const rampM = texturedSteel(0x5b5a55, [1, 2], 'tex_rusty_metal_sheet_diff');
  const dark = std(0x1c2226, 0.4, 0.1);
  const mats = [hullM, railM, railM, railM, railM, railM, houseM, contA, contB, rampM];
  BARGE_BOXES.forEach((b, i) => {
    const h = b.y1 - b.y0;
    if (b.ramp) {
      // Hinged loading ramp: a slab from the stern down into the water.
      const len = Math.hypot(b.hz * 2, b.ramp[1] - b.ramp[0]); const ang = Math.atan2(b.ramp[1] - b.ramp[0], b.hz * 2);
      const slab = new THREE.Mesh(new THREE.BoxGeometry(b.hx * 2, 0.28, len), rampM);
      slab.position.set(b.lx, (b.ramp[0] + b.ramp[1]) / 2 - 0.14, b.lz); slab.rotation.x = -ang; slab.castShadow = slab.receiveShadow = true; root.add(slab);
      for (let k = 0; k < 7; k++) { const rib = new THREE.Mesh(new THREE.BoxGeometry(b.hx * 2 - 0.2, 0.08, 0.1), dark); rib.position.set(0, 0.17, -len / 2 + 0.5 + k * (len - 1) / 6); slab.add(rib); }
      return;
    }
    const geo = new THREE.BoxGeometry(b.hx * 2, h, b.hz * 2);
    const m = new THREE.Mesh(geo, i === 0 ? [hullM, hullM, deckM, hullM, hullM, hullM] : mats[i]);
    m.position.set(b.lx, b.y0 + h / 2, b.lz); m.castShadow = m.receiveShadow = true; root.add(m);
  });
  // Raked bow (visual wedge under the bow bulwark) and a darker waterline band.
  const bow = new THREE.Mesh(new THREE.BoxGeometry(BARGE.hx * 2 - 0.02, 2.6, 2.4), hullM); bow.position.set(0, 0.2, BARGE.hz + 0.55); bow.rotation.x = 0.55; root.add(bow);
  const band = new THREE.Mesh(new THREE.BoxGeometry(BARGE.hx * 2 + 0.04, 0.55, BARGE.hz * 2 + 0.04), std(0x3a2a22, 0.9, 0.2)); band.position.y = 0.05; root.add(band);
  // Wheelhouse: window band, roof lip, funnel.
  const win = new THREE.Mesh(new THREE.BoxGeometry(5.7, 0.7, 4.1), new THREE.MeshStandardMaterial({ color: 0x15202a, roughness: 0.15, metalness: 0.6 })); win.position.set(0, BARGE.deck + 2.1, 10.2); root.add(win);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(6.0, 0.18, 4.4), railM); roof.position.set(0, BARGE.deck + 3.15, 10.2); root.add(roof);
  const funnel = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 2.4, 14), contB); funnel.position.set(1.6, BARGE.deck + 4.3, 11.2); funnel.castShadow = true; root.add(funnel);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.25, 14), dark); cap.position.set(1.6, BARGE.deck + 5.55, 11.2); root.add(cap);
  // Container door ends + corrugation ribs.
  for (const [lx, lz] of [[-2.3, 1.6], [2.1, -4.0]] as const) for (let k = -5; k <= 5; k++) {
    const rib = new THREE.Mesh(new THREE.BoxGeometry(2.56, 2.5, 0.06), dark); rib.position.set(lx, BARGE.deck + 1.3, lz + k * 0.55); rib.scale.x = 1; (rib.material as THREE.MeshStandardMaterial).transparent = false; rib.visible = k % 5 === 0; root.add(rib);
  }
  // Tyre fenders along both sides, a mooring bitt pair, a slack chain at the bow.
  const tyreG = new THREE.TorusGeometry(0.42, 0.17, 8, 16); const tyreM = std(0x1b1d1e, 0.95, 0);
  for (const side of [-1, 1]) for (let k = 0; k < 6; k++) { const t = new THREE.Mesh(tyreG, tyreM); t.position.set(side * (BARGE.hx + 0.12), 0.95, -9 + k * 3.6 + (side > 0 ? 0.9 : 0)); t.rotation.y = Math.PI / 2; root.add(t); }
  for (const s of [-1, 1]) { const b = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.7, 10), dark); b.position.set(s * 1.1, BARGE.deck + 0.35, BARGE.hz - 1.2); root.add(b); }
  // Tarp-covered cargo heap mid-deck (soft lump).
  const tarp = new THREE.Mesh(new THREE.SphereGeometry(1.4, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), std(0x5d6640, 0.95, 0)); tarp.scale.set(1.2, 0.7, 1.6); tarp.position.set(0.3, BARGE.deck, -0.4); root.add(tarp);
  return { root, stack: new THREE.Vector3(1.6, BARGE.deck + 5.7, 11.2) };
}

// ───────────────────────── buoy ─────────────────────────
function buildBuoy(): { root: THREE.Group; lamp: THREE.MeshStandardMaterial; beam: THREE.Mesh } {
  const root = new THREE.Group(); root.name = 'event_buoy';
  const red = std(0xa5402c, 0.7, 0.2), white = std(0xd9d2c0, 0.7, 0.2), dark = std(0x23282b, 0.6, 0.5);
  applyWeathering(red, { streaks: 1.4 }); applyWeathering(white, { streaks: 1.4 });
  const float = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.0, 1.3, 20), red); float.position.y = 0.2; root.add(float);
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 0.6, 0.6, 20), dark); skirt.position.y = -0.7; root.add(skirt);
  for (let k = 0; k < 3; k++) { const band = new THREE.Mesh(new THREE.CylinderGeometry(0.62 - k * 0.08, 0.7 - k * 0.08, 0.9, 16), k % 2 ? white : red); band.position.y = 1.3 + k * 0.9; root.add(band); }
  for (let k = 0; k < 4; k++) { const a = (k / 4) * Math.PI * 2 + 0.4; const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.6, 6), dark); bar.position.set(Math.sin(a) * 0.42, 4.25, Math.cos(a) * 0.42); root.add(bar); }
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.04, 6, 20), dark); ring.rotation.x = Math.PI / 2; ring.position.y = 5.05; root.add(ring);
  const lamp = new THREE.MeshStandardMaterial({ color: 0x9fd8cf, emissive: 0x000000, roughness: 0.3 });
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.28, 14, 10), lamp); bulb.position.y = 4.5; root.add(bulb);
  // Light beam (additive, fades upward).
  const beamM = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(EVENT_COLOR.buoy) }, uA: { value: 0 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: 'varying float vY; void main(){ vY = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'uniform vec3 uColor; uniform float uA; varying float vY; void main(){ gl_FragColor = vec4(uColor * uA * pow(1.0 - vY, 1.6) * 0.9, 1.0); }',
  });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 0.5, 140, 20, 1, true), beamM); beam.position.y = 4.5 + 70; beam.frustumCulled = false; root.add(beam);
  return { root, lamp, beam };
}

const BUOY_FLOATS = 28;
let floatG: THREE.BufferGeometry | null = null;
/** vis7: one marker float (body + collar + pole) merged, origin at the waterline. */
function floatGeo(): THREE.BufferGeometry {
  if (floatG) return floatG;
  const parts = [
    new THREE.CylinderGeometry(0.15, 0.19, 0.4, 10).translate(0, 0.1, 0),
    new THREE.CylinderGeometry(0.2, 0.2, 0.05, 10).translate(0, 0.02, 0),
    new THREE.CylinderGeometry(0.018, 0.022, 0.62, 5).translate(0, 0.6, 0),
  ];
  floatG = mergeGeometries(parts.map((g) => g.toNonIndexed()), false)!; for (const g of parts) g.dispose();
  return floatG;
}

// ───────────────────────── parachute ─────────────────────────
function buildChute(): THREE.Group {
  const g = new THREE.Group();
  const geo = new THREE.SphereGeometry(3, 16, 6, 0, Math.PI * 2, 0, Math.PI / 2.2);
  const col = new Float32Array(geo.attributes.position.count * 3);
  for (let i = 0; i < geo.attributes.position.count; i++) {
    const x = geo.attributes.position.getX(i), z = geo.attributes.position.getZ(i); const gore = Math.floor(((Math.atan2(z, x) + Math.PI) / (Math.PI * 2)) * 8) % 2;
    const c = gore ? [0.78, 0.36, 0.2] : [0.86, 0.82, 0.72]; col.set(c, i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const can = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide })); can.scale.y = 0.75; can.position.y = 5.2; can.castShadow = true; g.add(can);
  const pts: number[] = []; for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2; pts.push(Math.cos(a) * 2.9, 5.6, Math.sin(a) * 2.9, 0, 0.9, 0); }
  const lines = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial({ color: 0x3a3630 }));
  g.add(lines); g.userData.canopy = can; g.userData.lines = lines;
  return g;
}

// ───────────────────────── squall ─────────────────────────
function buildSquall(r: number): { root: THREE.Group; curtain: THREE.ShaderMaterial; cloud: THREE.Mesh[] } {
  const root = new THREE.Group(); root.name = 'event_squall';
  const curtain = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uA: { value: 0 } }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: 'varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `uniform float uT; uniform float uA; varying vec2 vUv; varying vec3 vW;
      float h(float n){ return fract(sin(n)*43758.5453); }
      void main(){
        float col = floor(vUv.x * 900.0); float sp = 0.6 + h(col) * 0.8;
        float streak = smoothstep(0.55, 1.0, fract(vUv.y * 3.0 + uT * sp + h(col * 1.7)));
        float veil = 0.42 + 0.25 * streak;
        float fade = smoothstep(0.0, 0.08, vUv.y) * (1.0 - smoothstep(0.75, 1.0, vUv.y));
        gl_FragColor = vec4(vec3(0.22, 0.26, 0.3) + streak * 0.08, veil * fade * uA);
      }`,
  });
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.82, r * 0.92, 120, 64, 1, true), curtain); cyl.position.y = 58; cyl.renderOrder = 4; cyl.frustumCulled = false; root.add(cyl);
  const cloud: THREE.Mesh[] = [];
  const cm = new THREE.MeshStandardMaterial({ color: 0x3a4148, roughness: 1, transparent: true, opacity: 0, depthWrite: false });
  for (let k = 0; k < 14; k++) {
    const a = k * 2.4, rr = (k / 14) * r * 0.85;
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), cm); m.scale.set(r * 0.42, 22 + (k % 3) * 8, r * 0.36);
    m.position.set(Math.cos(a) * rr, 122 + (k % 4) * 9, Math.sin(a) * rr); m.frustumCulled = false; root.add(m); cloud.push(m);
  }
  return { root, curtain, cloud };
}

interface View {
  e: WorldEventView; root: THREE.Group;
  smoke?: Smoke; smoke2?: Smoke;
  extra?: Record<string, unknown>;
  dying?: number;
}

export class EventsClient {
  readonly root = new THREE.Group();
  readonly panel: EventsPanel;
  readonly map: EventsMap;
  private views = new Map<number, View>();
  private ver = -1;
  /** Hold-E target (drop pry / buoy extraction) or null. */
  target: { kind: 'drop' | 'buoy'; label: string } | null = null;
  readonly markers: EventMarker[] = [];
  private overlay: HTMLDivElement;
  private flash = 0; private lightningAt = 4; private bolt: THREE.Line | null = null; private boltT = 0;
  private rain: THREE.LineSegments; private rainPos: Float32Array;
  private seenKinds = new Set<number>();
  private keyOff: () => void;
  /** Squall strength at the camera (0..1), for tests / overlays. */
  inside = 0;

  constructor(private net: NetClient, private camera: THREE.PerspectiveCamera, scene: THREE.Object3D, hudRoot: HTMLElement, uiRoot: HTMLElement, private hooks: EventsHooks) {
    this.root.name = 'world_events'; scene.add(this.root);
    this.panel = new EventsPanel(hudRoot);
    this.map = new EventsMap(uiRoot);
    this.overlay = document.createElement('div');
    this.overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;opacity:0;background:linear-gradient(rgba(18,24,30,.95), rgba(30,38,46,.55) 55%, rgba(18,24,30,.8));transition:none;';
    hudRoot.prepend(this.overlay);
    // Rain around the camera (line streaks), shown inside a squall.
    const N = 1400; this.rainPos = new Float32Array(N * 6);
    for (let i = 0; i < N; i++) { const x = (Math.random() - 0.5) * 60, y = Math.random() * 30, z = (Math.random() - 0.5) * 60; this.rainPos.set([x, y, z, x - 0.12, y - 1.1, z - 0.06], i * 6); }
    this.rain = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3)), new THREE.LineBasicMaterial({ color: 0xaab6c0, transparent: true, opacity: 0, depthWrite: false }));
    this.rain.frustumCulled = false; this.rain.visible = false; this.root.add(this.rain);
    const key = (e: KeyboardEvent) => { if (e.code === 'KeyM' && !e.repeat && (e.target as HTMLElement)?.tagName !== 'INPUT' && !document.querySelector('.menu.show, .sheet-wrap.show')) this.map.toggle(); };
    addEventListener('keydown', key); this.keyOff = () => removeEventListener('keydown', key);
  }

  private now(): number { return this.net.serverTime(); }

  update(dt: number, me: PlayerState | null): void {
    const T = this.hooks.waveT(); const t = this.now(); const p = this.hooks.myPos;
    this.map.bake(2);
    // Radio (sound + subtitle) and a sting the first time we hear of an event.
    for (const r of this.net.takeRadio()) this.onRadio(r);
    if (this.net.worldEventsVersion !== this.ver) { this.ver = this.net.worldEventsVersion; this.sync(); }
    // Views.
    for (const [id, v] of this.views) {
      if (v.dying !== undefined) { v.dying += dt; this.animateDying(v, dt); if (v.dying > 12 && !(v.smoke?.alive)) { this.drop(v); this.views.delete(id); } continue; }
      this.animate(v, dt, t, T);
    }
    // Markers (compass / chart).
    this.markers.length = 0;
    for (const e of this.net.worldEvents) {
      if (e.kind === 'flare' && e.pid === this.net.myId) continue;
      if (e.kind === 'drop' && e.state === 'claimed' && e.who !== 'wash') continue;
      const [x, z] = e.kind === 'squall' && e.sq ? squallCentre(e.sq, T) : [e.x, e.z];
      this.markers.push({ x, z, color: EVENT_COLOR[e.kind], label: e.kind === 'flare' ? 'SMOKE' : e.kind === 'drop' && e.who === 'wash' ? 'CRATE' : e.name.split(' ').pop()!.toUpperCase().replace("'", ''), kind: e.kind });
    }
    // E target.
    this.target = null;
    if (me && me.hp > 0 && me.mode !== 'seat') {
      for (const e of this.net.worldEvents) {
        if (e.kind === 'drop' && e.state === 'active' && !me.boat && Math.hypot(e.x - p.x, e.z - p.z) < DROP.reach && Math.abs(e.y - p.y) < 2.2) this.target = { kind: 'drop', label: `Hold · Pry open the drop (${DROP.searchS} s)` };
        if (e.kind === 'buoy' && e.state === 'active' && Math.hypot(e.x - p.x, e.z - p.z) <= e.r && this.hasCargo(me)) this.target = { kind: 'buoy', label: 'Hold · Extract at the buoy' };
      }
    }
    // Squall at the camera: dark sky, rain, lightning.
    this.weather(dt, T);
    this.panel.update(dt, this.net.worldEvents, t, p.x, p.z, this.net.myId, this.cargo(me));
    this.map.draw(this.net.worldEvents, t, me ? { x: p.x, z: p.z, yaw: this.hooks.yaw() } : null, this.net.home, this.net.myId, T);
  }

  /** Bag cargo (without meds / ammo) or a hold underfoot: the buoy has something to bank. */
  private hasCargo(me: PlayerState): boolean {
    const inv = this.net.inv; if (!inv) return false;
    return inv.bag.some((s) => s && !['bandage', 'medkit'].includes(s.id) && !s.id.startsWith('ammo_')) || (!!me.boat && (inv.hold ?? 0) > 0);
  }
  /** Cargo value shown against the flare threshold: the bag (exact), or the server's figure while we are flaring (hold included). */
  private cargo(me: PlayerState | null): number {
    const inv = this.net.inv; if (!inv || !me || me.hp <= 0) return 0;
    const bag = totalValue(inv.bag.filter((x): x is NonNullable<typeof x> => !!x));
    return this.heavy && this.now() < this.heavy.until ? Math.max(bag, this.heavy.value) : bag;
  }
  private heavy: { value: number; until: number } | null = null;

  private onRadio(r: RadioCall): void {
    this.panel.radio(r);
    eventSound('radio', 0.7);
    if (r.kind !== 'info') eventSound(`sting_${r.kind}`, 0.8, 0.9);
    if (r.me && r.kind === 'flare') { const m = /\((\d+)\)/.exec(r.text); this.heavy = { value: m ? +m[1] : FLARE.value, until: this.now() + 30 }; }
  }

  // ───────────────────────── views ─────────────────────────
  private sync(): void {
    const list = this.net.worldEvents; const ids = new Set(list.map((e) => e.id));
    for (const [id, v] of this.views) if (!ids.has(id) && v.dying === undefined) { v.dying = 0; if (v.smoke) v.smoke.on = false; if (v.smoke2) v.smoke2.on = false; }
    for (const e of list) {
      const v = this.views.get(e.id);
      if (v && v.dying === undefined) { v.e = e; continue; }
      this.views.set(e.id, this.create(e));
    }
    // My own flare: the heavy-cargo panel row follows it.
    const mine = list.find((e) => e.kind === 'flare' && e.pid === this.net.myId);
    if (!mine && this.heavy && this.now() > this.heavy.until) this.heavy = null;
    if (mine) this.heavy = { value: Math.max(this.heavy?.value ?? FLARE.value, FLARE.value), until: this.now() + FLARE.everyS + 10 };
    void this.seenKinds;
  }

  private create(e: WorldEventView): View {
    const root = new THREE.Group(); this.root.add(root);
    const v: View = { e, root, extra: {} };
    switch (e.kind) {
      case 'barge': {
        const b = buildBarge(); root.add(b.root); root.position.set(e.x, 0, e.z); root.rotation.y = e.yaw;
        const s = new Smoke(70, 0x2a2724, 0x6a6560, { rate: 7, rise: 5, life: 11, s0: 3, s1: 16, alpha: 0.55, height: 90 });
        s.origin.copy(b.stack).applyMatrix4(new THREE.Matrix4().makeRotationY(e.yaw)).add(new THREE.Vector3(e.x, 0, e.z));
        this.root.add(s.points); v.smoke = s; v.extra!.hull = b.root;
        break;
      }
      case 'drop': {
        if (e.who === 'wash') { // washed-up crate: LootView draws it; a thin pale smoke wisp marks the beach
          const s = new Smoke(30, 0x9aa6ad, 0xc7ccce, { rate: 2.2, rise: 2.5, life: 10, s0: 1.5, s1: 7, alpha: 0.35, height: 30 });
          s.origin.set(e.x, e.y + 0.6, e.z); this.root.add(s.points); v.smoke = s; break;
        }
        const crate = new THREE.Group(); root.add(crate); v.extra!.crate = crate;
        loadAsset('crate_military').then((m) => { if (root.parent) crate.add(m.root); }, () => {});
        const chute = buildChute(); crate.add(chute); v.extra!.chute = chute;
        const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.32, 6), new THREE.MeshStandardMaterial({ color: 0x8a2a1e, roughness: 0.7 })); stick.position.set(0.8, 0.62, 0.5); stick.rotation.z = 0.5; crate.add(stick);
        const flare = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff5a3a })); flare.position.set(0.72, 0.77, 0.5); crate.add(flare); v.extra!.flare = flare; v.extra!.stick = stick;
        const s = new Smoke(130, 0xa8382a, 0xb89088, { rate: 11, rise: 6.5, life: 15, s0: 0.9, s1: 8, alpha: 0.5, height: 100 });
        this.root.add(s.points); v.smoke = s;
        root.position.set(e.x, e.y, e.z); root.rotation.y = e.yaw;
        break;
      }
      case 'buoy': {
        const b = buildBuoy(); root.add(b.root); root.position.set(e.x, 0, e.z); v.extra = { lamp: b.lamp, beam: b.beam };
        // vis7: a ring of small weathered marker floats (rust-red pot float + a thin pole with a pin-prick lamp) marks the
        // extraction radius. The old ring was 36 lit off-white spheres that bloomed into white "eggs" on the sea.
        const fm = std(0x8e3a26, 0.85, 0.1); applyWeathering(fm, { streaks: 1.2, chips: 1.0 });
        const inst = new THREE.InstancedMesh(floatGeo(), fm, BUOY_FLOATS); inst.frustumCulled = false; inst.castShadow = false; this.root.add(inst);
        const lm = new THREE.MeshBasicMaterial({ color: new THREE.Color(EVENT_COLOR.buoy), transparent: true, opacity: 0 });
        const lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.045, 6, 4), lm, BUOY_FLOATS); lamps.frustumCulled = false; this.root.add(lamps);
        v.extra.floats = inst; v.extra.lamps = lamps; v.extra.floatM = lm;
        break;
      }
      case 'flare': {
        const s = new Smoke(130, 0xa8382a, 0xb89088, { rate: 11, rise: 7, life: 16, s0: 1.2, s1: 10, alpha: 0.55, height: 140 });
        s.origin.set(e.x, Math.max(e.y, 0) + 1.5, e.z); this.root.add(s.points); v.smoke = s;
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.5, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff6a4a })); head.position.copy(s.origin); this.root.add(head); v.extra!.head = head;
        // The burst of the flare going up.
        v.extra!.t = 0;
        break;
      }
      case 'squall': {
        const s = buildSquall(e.r); root.add(s.root); v.extra = { curtain: s.curtain, cloud: s.cloud };
        break;
      }
    }
    return v;
  }

  private animate(v: View, dt: number, t: number, T: number): void {
    const e = v.e; const cam = this.camera; const H = innerHeight;
    v.smoke?.update(dt, cam, H); v.smoke2?.update(dt, cam, H);
    switch (e.kind) {
      case 'barge': {
        const hull = v.extra!.hull as THREE.Group;
        const sink = e.state === 'sinking' ? Math.min(1, 1 - (e.t1 - t) / BARGE.sinkS) : 0;
        hull.rotation.z = 0.012 + sink * 0.035; hull.position.y = -sink * 0.18; hull.rotation.x = Math.sin(T * 0.4) * 0.002;
        if (v.smoke) { (v.smoke.points.material as THREE.ShaderMaterial).uniforms.uColor.value.setHex(sink > 0 ? 0x1a1816 : 0x2a2724); }
        break;
      }
      case 'drop': {
        if (e.who === 'wash') break;
        const crate = v.extra!.crate as THREE.Group; const chute = v.extra!.chute as THREE.Group; const flare = v.extra!.flare as THREE.Mesh;
        const fall = e.state === 'incoming' ? Math.max(0, (e.t0 - t) / DROP.fallS) : 0;
        crate.position.y = fall * 150; crate.position.x = -WIND.x * fall * 40; crate.position.z = -WIND.z * fall * 40;
        crate.rotation.z = Math.sin(t * 1.3) * 0.08 * fall; crate.rotation.x = Math.cos(t * 1.1) * 0.06 * fall;
        const can = chute.userData.canopy as THREE.Mesh; const lines = chute.userData.lines as THREE.LineSegments;
        if (fall > 0) { can.position.set(0, 5.2, 0); can.rotation.set(0, 0, 0); can.scale.set(1, 0.75, 1); lines.visible = true; can.visible = true; }
        else { // collapsed canopy lying downwind of the crate
          const k = Math.min(1, (t - e.t0) / 2.5); can.scale.set(1 - k * 0.45, 0.75 * (1 - k) + 0.05 * k, 1 - k * 0.6); can.position.set(0.8 * k, 5.2 * (1 - k) + 0.04, -3.2 * k); can.rotation.x = -k * 0.12; lines.visible = k < 0.5;
          can.visible = k < 1; // folds away once it has settled; the crate and its flare carry the read
        }
        const claimed = e.state === 'claimed';
        crate.visible = !claimed; // the server's crate (LootView) stands in its place once opened
        if (claimed && v.smoke) v.smoke.on = false;
        flare.visible = !claimed; (v.extra!.stick as THREE.Mesh).visible = !claimed; (flare.material as THREE.MeshBasicMaterial).color.setHSL(0.02, 1, 0.55 + 0.1 * Math.sin(t * 23));
        if (v.smoke) { const wp = new THREE.Vector3(); flare.getWorldPosition(wp); v.smoke.origin.copy(wp); }
        break;
      }
      case 'buoy': {
        const open = e.state === 'active'; const ex = v.extra!;
        const h = waveHeight(e.x, e.z, T); v.root.position.y = h - 0.35; v.root.rotation.z = Math.sin(T * 0.9) * 0.06; v.root.rotation.x = Math.cos(T * 0.7) * 0.05;
        const blink = open ? 0.7 + 0.3 * Math.sin(t * 6) : e.state === 'incoming' ? (Math.sin(t * 3) > 0.6 ? 0.6 : 0) : 0;
        (ex.lamp as THREE.MeshStandardMaterial).emissive.set(EVENT_COLOR.buoy).multiplyScalar(blink * 2.2);
        const beamA = open ? 0.55 + 0.15 * Math.sin(t * 2) : e.state === 'incoming' ? 0.12 : 0;
        const bm = (ex.beam as THREE.Mesh).material as THREE.ShaderMaterial; bm.uniforms.uA.value += (beamA - bm.uniforms.uA.value) * Math.min(1, dt * 2);
        const inst = ex.floats as THREE.InstancedMesh, lamps = ex.lamps as THREE.InstancedMesh; const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), eu = new THREE.Euler(), sc = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3();
        for (let k = 0; k < BUOY_FLOATS; k++) { // vis7: floats bob and tilt with the swell; each has its own phase
          const a = (k / BUOY_FLOATS) * Math.PI * 2; const x = e.x + Math.sin(a) * e.r, z = e.z + Math.cos(a) * e.r;
          eu.set(Math.sin(T * 1.1 + k * 1.7) * 0.09, a, Math.cos(T * 0.9 + k * 2.3) * 0.09); q.setFromEuler(eu); p.set(x, waveHeight(x, z, T) - 0.12, z);
          m4.compose(p, q, sc); inst.setMatrixAt(k, m4);
          p.y += 0.92; m4.compose(p, q, sc); lamps.setMatrixAt(k, m4);
        }
        inst.instanceMatrix.needsUpdate = true; lamps.instanceMatrix.needsUpdate = true;
        (ex.floatM as THREE.MeshBasicMaterial).opacity = open ? (Math.sin(t * 6 + 1) > 0 ? 1 : 0.25) : 0;
        break;
      }
      case 'flare': {
        const head = v.extra!.head as THREE.Mesh; const k = (v.extra!.t as number) + dt; v.extra!.t = k;
        // The flare climbs 60 m in 3 s, hangs burning, the smoke column follows it.
        const y = (Math.max(e.y, 0) + 1.5) + 60 * Math.min(1, k / 3) * (2 - Math.min(1, k / 3));
        head.position.y = y; head.visible = t < e.t1 - 6; if (v.smoke) { v.smoke.origin.y = y; v.smoke.on = head.visible; }
        (head.material as THREE.MeshBasicMaterial).color.setHSL(0.02, 1, 0.5 + 0.15 * Math.sin(t * 30));
        break;
      }
      case 'squall': {
        if (!e.sq) break;
        const [cx, cz] = squallCentre(e.sq, T); v.root.position.set(cx, 0, cz);
        const env = squallStrength(cx, cz, T, e.sq);
        const vis = e.state === 'incoming' ? 0.25 : Math.max(0.25, env);
        const ex = v.extra!; (ex.curtain as THREE.ShaderMaterial).uniforms.uT.value = t * 1.4; (ex.curtain as THREE.ShaderMaterial).uniforms.uA.value = vis * 0.85;
        for (const c of ex.cloud as THREE.Mesh[]) (c.material as THREE.MeshStandardMaterial).opacity = vis * 0.9;
        break;
      }
    }
  }

  private animateDying(v: View, dt: number): void {
    v.smoke?.update(dt, this.camera, innerHeight);
    const k = v.dying!;
    if (v.e.kind === 'barge') { const hull = v.extra!.hull as THREE.Group; hull.position.y = -Math.min(9, k * k * 0.12); hull.rotation.x = -Math.min(0.5, k * 0.05); hull.rotation.z = 0.05 + k * 0.01; v.root.visible = k < 11; }
    else if (v.e.kind === 'squall') { const ex = v.extra!; (ex.curtain as THREE.ShaderMaterial).uniforms.uA.value *= 0.97; for (const c of ex.cloud as THREE.Mesh[]) (c.material as THREE.MeshStandardMaterial).opacity *= 0.97; }
    else if (v.e.kind === 'buoy') { const bm = (v.extra!.beam as THREE.Mesh).material as THREE.ShaderMaterial; bm.uniforms.uA.value *= 0.95; (v.extra!.floats as THREE.Mesh).visible = false; (v.extra!.lamps as THREE.Mesh).visible = false; v.root.position.y -= dt * 0.3; v.root.visible = k < 6; }
    else { v.root.visible = false; if (v.extra?.head) (v.extra.head as THREE.Mesh).visible = false; }
  }

  private drop(v: View): void {
    v.smoke?.dispose(); v.smoke2?.dispose();
    if (v.extra?.floats) (v.extra.floats as THREE.Mesh).removeFromParent();
    if (v.extra?.lamps) (v.extra.lamps as THREE.Mesh).removeFromParent();
    if (v.extra?.head) (v.extra.head as THREE.Mesh).removeFromParent();
    v.root.removeFromParent();
    v.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
  }

  // ───────────────────────── squall weather at the camera ─────────────────────────
  private weather(dt: number, T: number): void {
    const cam = this.camera.position;
    const sq = this.net.worldEvents.find((e) => e.kind === 'squall' && e.sq)?.sq ?? null;
    const s = sq ? squallStrength(cam.x, cam.z, T, sq) : 0;
    this.inside += (s - this.inside) * Math.min(1, dt * 1.5);
    const k = this.inside;
    // Lightning when near the cell.
    let near = 0; if (sq && T > sq.t0 + sq.ramp * 0.5 && T < sq.t1) { const [cx, cz] = squallCentre(sq, T); near = Math.max(0, 1 - Math.max(0, Math.hypot(cam.x - cx, cam.z - cz) - sq.r) / 500); }
    this.lightningAt -= dt;
    if (near > 0 && this.lightningAt <= 0) {
      this.lightningAt = 5 + Math.random() * 9;
      const [cx, cz] = squallCentre(sq!, T); const a = Math.random() * Math.PI * 2, rr = Math.random() * sq!.r * 0.8;
      const bx = cx + Math.cos(a) * rr, bz = cz + Math.sin(a) * rr; const d = Math.hypot(cam.x - bx, cam.z - bz);
      this.strike(bx, bz); this.flash = 0.55 * Math.max(0.3, 1 - d / 700);
      eventSound('thunder', Math.max(0.25, 1 - d / 900), Math.min(3, d / 340));
    }
    this.flash = Math.max(0, this.flash - dt * 2.8);
    this.boltT -= dt; if (this.bolt) this.bolt.visible = this.boltT > 0 && Math.floor(this.boltT * 30) % 3 !== 1;
    const dark = Math.min(0.42, k * 0.42);
    this.overlay.style.opacity = String(Math.max(dark, 0));
    this.overlay.style.background = this.flash > 0.02 ? `rgba(225,232,240,${this.flash})` : 'linear-gradient(rgba(18,24,30,.95), rgba(30,38,46,.55) 55%, rgba(18,24,30,.8))';
    if (this.flash > 0.02) this.overlay.style.opacity = '1';
    // Rain streaks around the camera.
    this.rain.visible = k > 0.03; (this.rain.material as THREE.LineBasicMaterial).opacity = Math.min(0.55, k * 0.7);
    if (this.rain.visible) {
      const P = this.rainPos; const fall = dt * 22;
      for (let i = 0; i < P.length; i += 6) {
        P[i + 1] -= fall; P[i + 4] -= fall; P[i] -= dt * 2.6; P[i + 3] -= dt * 2.6;
        if (P[i + 4] < -2) { const x = (Math.random() - 0.5) * 60, y = 22 + Math.random() * 8, z = (Math.random() - 0.5) * 60; P[i] = x; P[i + 1] = y; P[i + 2] = z; P[i + 3] = x - 0.12; P[i + 4] = y - 1.1; P[i + 5] = z - 0.06; }
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
      this.rain.position.set(cam.x, cam.y - 8, cam.z);
    }
  }

  private strike(x: number, z: number): void {
    const pts: number[] = []; let px = x, pz = z, py = 125;
    while (py > 0) { const ny = Math.max(0, py - 6 - Math.random() * 10); const nx = px + (Math.random() - 0.5) * 9, nz = pz + (Math.random() - 0.5) * 9; pts.push(px, py, pz, nx, ny, nz); px = nx; pz = nz; py = ny; }
    if (!this.bolt) { this.bolt = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xeef4ff })); this.bolt.frustumCulled = false; this.root.add(this.bolt); }
    this.bolt.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); this.bolt.geometry.computeBoundingSphere(); this.boltT = 0.35;
  }

  /** Autotests: force a lightning strike in view. */
  debugStrike(): void {
    const c = this.camera; const f = new THREE.Vector3(); c.getWorldDirection(f); f.y = 0; f.normalize();
    this.strike(c.position.x + f.x * 140 + f.z * 30, c.position.z + f.z * 140 - f.x * 30); this.flash = 0.45; this.lightningAt = 8;
    eventSound('thunder', 0.8, 0.4);
  }

  dispose(): void {
    for (const v of this.views.values()) this.drop(v);
    this.views.clear(); this.root.removeFromParent(); this.panel.dispose(); this.map.dispose(); this.overlay.remove(); this.keyOff();
  }
}
export const EVENT_SIM_DT = SIM_DT;
void BUOY;
