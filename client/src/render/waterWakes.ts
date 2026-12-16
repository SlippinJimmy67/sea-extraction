/**
 * OWNER: rendering worker.
 * Boat wakes.
 *  - A camera-centred, world-aligned foam accumulation render target (ping-pong, half float). Every frame the old
 *    foam is scrolled with the window, spread (diffusion) and decayed; then each addWake() call stamps a turbulent
 *    capsule covering the path the boat travelled this frame. This gives persistent trails behind boats.
 *  - The boat list of the current frame is also exposed as uniforms so the ocean shader can draw the boat-relative
 *    Kelvin "V" arms analytically.
 */
import * as THREE from 'three';

export const MAX_WAKE_BOATS = 8;

export interface WakeSystem {
  texture: () => THREE.Texture;
  origin: THREE.Vector2; // world xz of texture uv (0,0)
  worldSize: number;
  boats: THREE.Vector4[]; // xz pos, xz dir
  boats2: THREE.Vector4[]; // speed, width, 0, 0
  boatCount: { value: number };
  add(x: number, z: number, dirX: number, dirZ: number, speed: number, width: number): void;
  update(dt: number, renderer: THREE.WebGLRenderer, camera: THREE.Camera): void;
  /** Called after the frame is rendered: clears this frame's boat list. */
  endFrame(): void;
  setResolution(res: number, worldSize: number): void;
  dispose(): void;
}

const MAX_STAMPS = 64;

export function createWakeSystem(res = 512, worldSize = 320): WakeSystem {
  const makeRT = (r: number) => new THREE.WebGLRenderTarget(r, r, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
  });
  let rtA = makeRT(res), rtB = makeRT(res);
  let R = res, W = worldSize;
  const origin = new THREE.Vector2(-W / 2, -W / 2);
  const prevOrigin = origin.clone();
  let firstFrame = true;

  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const fadeMat = new THREE.ShaderMaterial({
    uniforms: { uPrev: { value: null as THREE.Texture | null }, uShift: { value: new THREE.Vector2() }, uDecay: { value: 0.98 }, uSpread: { value: 0.1 }, uTexel: { value: 1 / res } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */`
      uniform sampler2D uPrev; uniform vec2 uShift; uniform float uDecay; uniform float uSpread; uniform float uTexel;
      varying vec2 vUv;
      vec4 tap(vec2 uv){ return (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? vec4(0.0) : texture2D(uPrev, uv); }
      void main(){
        vec2 uv = vUv + uShift;
        vec4 c = tap(uv);
        vec4 n = (tap(uv + vec2(uTexel, 0.0)) + tap(uv - vec2(uTexel, 0.0)) + tap(uv + vec2(0.0, uTexel)) + tap(uv - vec2(0.0, uTexel))) * 0.25;
        c = mix(c, n, uSpread);
        // foam (r) decays faster than the disturbed surface (g)
        gl_FragColor = vec4(c.r * uDecay, c.g * pow(uDecay, 0.5), 0.0, 1.0);
      }`,
    depthTest: false, depthWrite: false,
  });
  const fadeScene = new THREE.Scene(); fadeScene.add(new THREE.Mesh(quadGeo, fadeMat));

  // Stamps: instanced unit quads, oriented & sized in the vertex shader.
  const stampGeo = new THREE.InstancedBufferGeometry();
  stampGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  stampGeo.setIndex([0, 1, 2, 0, 2, 3]);
  const iA = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4); // x, z, dirX, dirZ
  const iB = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4); // length, width, strength, seed
  iA.setUsage(THREE.DynamicDrawUsage); iB.setUsage(THREE.DynamicDrawUsage);
  stampGeo.setAttribute('iA', iA); stampGeo.setAttribute('iB', iB); stampGeo.instanceCount = 0;
  const stampMat = new THREE.ShaderMaterial({
    uniforms: { uOrigin: { value: origin }, uSize: { value: W } },
    vertexShader: /* glsl */`
      attribute vec4 iA; attribute vec4 iB; uniform vec2 uOrigin; uniform float uSize;
      varying vec2 vLocal; varying vec4 vB;
      void main(){
        vec2 dir = iA.zw; vec2 perp = vec2(-dir.y, dir.x);
        float len = iB.x; float w = iB.y;
        // quad spans from bow-ish (+0.3w ahead) to len behind, half-width w*0.75
        float along = mix(w*0.3, -len - w*0.6, position.y*0.5+0.5);
        float across = position.x * w * 0.85;
        vec2 p = iA.xy + dir*along + perp*across;
        vLocal = vec2(across, -along); vB = iB;
        vec2 ndc = (p - uOrigin)/uSize*2.0 - 1.0;
        gl_Position = vec4(ndc, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec2 vLocal; varying vec4 vB;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
      void main(){
        float len = vB.x, w = vB.y, s = vB.z;
        float a = vLocal.y; // distance behind the bow, can be < 0 just ahead
        float halfW = w*0.5*(0.65 + 0.35*clamp(a/(w*2.0), 0.0, 1.0));
        float lat = abs(vLocal.x);
        float core = 1.0 - smoothstep(halfW*0.35, halfW, lat);
        float edge = smoothstep(halfW*0.55, halfW*0.85, lat) * (1.0 - smoothstep(halfW*0.85, halfW*1.6, lat));
        float ends = smoothstep(-w*0.3, w*0.1, a);
        float foam = (core*0.9 + edge*0.6) * ends * s;
        float dist = (1.0 - smoothstep(halfW*0.6, halfW*1.7, lat)) * ends * s;
        gl_FragColor = vec4(foam, dist, 0.0, 1.0);
      }`,
    transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  });
  const stampMesh = new THREE.Mesh(stampGeo, stampMat); stampMesh.frustumCulled = false;
  const stampScene = new THREE.Scene(); stampScene.add(stampMesh);

  const boats = Array.from({ length: MAX_WAKE_BOATS }, () => new THREE.Vector4());
  const boats2 = Array.from({ length: MAX_WAKE_BOATS }, () => new THREE.Vector4());
  const boatCount = { value: 0 };
  type Req = { x: number; z: number; dx: number; dz: number; speed: number; width: number };
  const reqs: Req[] = [];
  let lastDt = 1 / 60;

  const sys: WakeSystem = {
    texture: () => rtA.texture,
    origin, get worldSize() { return W; },
    boats, boats2, boatCount,
    add(x, z, dirX, dirZ, speed, width) {
      const l = Math.hypot(dirX, dirZ) || 1;
      if (reqs.length < MAX_STAMPS) reqs.push({ x, z, dx: dirX / l, dz: dirZ / l, speed: Math.max(0, speed), width: Math.max(0.5, width) });
      const n = boatCount.value;
      if (n < MAX_WAKE_BOATS && speed > 0.3) {
        boats[n].set(x, z, dirX / l, dirZ / l); boats2[n].set(speed, Math.max(0.5, width), 0, 0); boatCount.value = n + 1;
      }
    },
    update(dt, renderer, camera) {
      lastDt = Math.max(1e-4, dt);
      const texel = W / R;
      // window centre slightly ahead of the camera along its view (wakes behind the camera are mostly irrelevant)
      const fwd = new THREE.Vector3(); camera.getWorldDirection(fwd);
      const fl = Math.hypot(fwd.x, fwd.z) || 1;
      const cx = camera.position.x + (fwd.x / fl) * W * 0.18, cz = camera.position.z + (fwd.z / fl) * W * 0.18;
      origin.set(Math.round((cx - W / 2) / texel) * texel, Math.round((cz - W / 2) / texel) * texel);
      const shift = firstFrame ? new THREE.Vector2(10, 10) : origin.clone().sub(prevOrigin).divideScalar(W);
      firstFrame = false; prevOrigin.copy(origin);
      const prevTarget = renderer.getRenderTarget(); const prevAuto = renderer.autoClear;
      renderer.autoClear = false;
      // 1) scroll + spread + decay into rtB
      fadeMat.uniforms.uPrev.value = rtA.texture; fadeMat.uniforms.uShift.value.copy(shift);
      fadeMat.uniforms.uDecay.value = Math.exp(-lastDt / 6.0); // integration: shorter trails (11 s left a wide sheet)
      fadeMat.uniforms.uSpread.value = Math.min(1, lastDt * 1.0); fadeMat.uniforms.uTexel.value = 1 / R;
      renderer.setRenderTarget(rtB); renderer.render(fadeScene, quadCam);
      // 2) stamps
      if (reqs.length) {
        for (let i = 0; i < reqs.length; i++) {
          const q = reqs[i];
          const len = q.speed * lastDt + q.width * 0.4;
          const strength = THREE.MathUtils.clamp(q.speed / 7, 0, 1);
          iA.setXYZW(i, q.x, q.z, q.dx, q.dz); iB.setXYZW(i, len, q.width, strength, Math.random());
        }
        iA.needsUpdate = true; iB.needsUpdate = true; stampGeo.instanceCount = reqs.length;
        stampMat.uniforms.uSize.value = W;
        renderer.render(stampScene, quadCam);
      }
      renderer.setRenderTarget(prevTarget); renderer.autoClear = prevAuto;
      const tmp = rtA; rtA = rtB; rtB = tmp;
      reqs.length = 0;
    },
    endFrame() { boatCount.value = 0; },
    setResolution(res2, size2) {
      if (res2 === R && size2 === W) return;
      rtA.dispose(); rtB.dispose(); rtA = makeRT(res2); rtB = makeRT(res2); R = res2; W = size2; firstFrame = true;
    },
    dispose() { rtA.dispose(); rtB.dispose(); },
  };
  return sys;
}
