/**
 * OWNER: rendering worker.
 * Boat wakes.
 *  - A camera-centred, world-aligned accumulation render target (ping-pong, half float). Every frame the old content is
 *    scrolled with the window, diffused a little (the trail widens) and decayed; then each boat stamps the strip its
 *    STERN swept this frame. Channels:
 *      R = foam density (narrow propwash core + two thin hull-side wash lines), decays in ~4 s
 *      G = disturbed / aerated water (wider, rougher normals, lighter colour), decays slower
 *      B = freshness: 1 where a stern just passed, exp-decaying. age = -ln(B)*FRESH_TAU, and its gradient points
 *          along the trail toward the boat, which the ocean shader uses to stretch the foam into streaks.
 *  - The boat list of the current frame is also exposed as uniforms so the ocean shader can draw the hull-attached
 *    parts analytically: bow wave / stem foam along the hull sides and the two thin diverging Kelvin arms.
 */
import * as THREE from 'three';

export const MAX_WAKE_BOATS = 8;
/** Seconds: freshness (B channel) e-folding time. The ocean shader converts B back to an age with this. */
export const WAKE_FRESH_TAU = 3.0;

export interface WakeSystem {
  texture: () => THREE.Texture;
  /** RG = trail direction (xz, encoded *0.5+0.5) of the newest stamp at each texel; used to stretch foam streaks. */
  dirTexture: () => THREE.Texture;
  origin: THREE.Vector2; // world xz of texture uv (0,0)
  worldSize: number;
  resolution: number;
  boats: THREE.Vector4[]; // xz bow pos, xz dir
  boats2: THREE.Vector4[]; // speed, width (≈0.75 beam), hull length, 0
  boatCount: { value: number };
  /** x,z = bow (Lagrangian), sx,sz = stern (Lagrangian), y = water height at the bow (for spray). */
  add(x: number, z: number, dirX: number, dirZ: number, speed: number, width: number, length: number, sx: number, sz: number, y?: number): void;
  /** Bow-spray particles (add to the scene once). */
  spray: THREE.Points;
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
  const makeDirRT = (r: number) => new THREE.WebGLRenderTarget(r, r, {
    type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
  });
  let dirA = makeDirRT(res), dirB = makeDirRT(res);
  let R = res, W = worldSize;
  const origin = new THREE.Vector2(-W / 2, -W / 2);
  const prevOrigin = origin.clone();
  let firstFrame = true;

  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const fadeMat = new THREE.ShaderMaterial({
    uniforms: {
      uPrev: { value: null as THREE.Texture | null }, uShift: { value: new THREE.Vector2() },
      uDecay: { value: new THREE.Vector3(0.98, 0.99, 0.99) }, uSpread: { value: 0.1 }, uTexel: { value: 1 / res },
    },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */`
      uniform sampler2D uPrev; uniform vec2 uShift; uniform vec3 uDecay; uniform float uSpread; uniform float uTexel;
      varying vec2 vUv;
      vec4 tap(vec2 uv){ return (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? vec4(0.0) : texture2D(uPrev, uv); }
      void main(){
        vec2 uv = vUv + uShift;
        vec4 c = tap(uv);
        vec4 n = (tap(uv + vec2(uTexel, 0.0)) + tap(uv - vec2(uTexel, 0.0)) + tap(uv + vec2(0.0, uTexel)) + tap(uv - vec2(0.0, uTexel))) * 0.25;
        // foam & disturbance spread sideways (the trail widens); freshness only a little (keeps a clean age gradient)
        c.rg = mix(c.rg, n.rg, uSpread);
        c.b = mix(c.b, n.b, uSpread*0.35);
        vec3 o = c.rgb * uDecay;
        gl_FragColor = vec4(o.r < 0.004 ? 0.0 : o.r, o.g < 0.004 ? 0.0 : o.g, o.b < 0.0005 ? 0.0 : o.b, 1.0);
      }`,
    depthTest: false, depthWrite: false,
  });
  const fadeScene = new THREE.Scene(); fadeScene.add(new THREE.Mesh(quadGeo, fadeMat));
  // direction target: only scrolled (newest stamp overwrites, nothing decays)
  const scrollMat = new THREE.ShaderMaterial({
    uniforms: { uPrev: { value: null as THREE.Texture | null }, uShift: { value: new THREE.Vector2() } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */`
      uniform sampler2D uPrev; uniform vec2 uShift; varying vec2 vUv;
      void main(){
        vec2 uv = vUv + uShift;
        gl_FragColor = (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? vec4(0.5, 0.5, 0.0, 1.0) : texture2D(uPrev, uv);
      }`,
    depthTest: false, depthWrite: false,
  });
  const scrollScene = new THREE.Scene(); scrollScene.add(new THREE.Mesh(quadGeo, scrollMat));

  // Stamps: instanced unit quads, oriented & sized in the vertex shader. One per boat per frame, covering the strip the
  // stern swept since last frame (plus a little overlap so there are no gaps at low frame rates).
  const stampGeo = new THREE.InstancedBufferGeometry();
  stampGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  stampGeo.setIndex([0, 1, 2, 0, 2, 3]);
  const iA = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4); // stern x, z, dirX, dirZ
  const iB = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4); // seg length, half beam, strength, seed
  iA.setUsage(THREE.DynamicDrawUsage); iB.setUsage(THREE.DynamicDrawUsage);
  stampGeo.setAttribute('iA', iA); stampGeo.setAttribute('iB', iB); stampGeo.instanceCount = 0;
  const stampMat = new THREE.ShaderMaterial({
    uniforms: { uOrigin: { value: origin }, uSize: { value: W } },
    vertexShader: /* glsl */`
      attribute vec4 iA; attribute vec4 iB; uniform vec2 uOrigin; uniform float uSize;
      varying vec2 vLocal; varying vec4 vB;
      void main(){
        vec2 dir = iA.zw; vec2 perp = vec2(-dir.y, dir.x);
        float len = iB.x; float hb = iB.y;
        // from just ahead of the stern (under the hull) to len behind it; 1.7 half beams to each side
        float along = mix(hb*0.8, -len - hb*0.4, position.y*0.5 + 0.5);
        float across = position.x * hb * 1.7;
        vec2 p = iA.xy + dir*along + perp*across;
        vLocal = vec2(across, -along); vB = iB;
        vec2 ndc = (p - uOrigin)/uSize*2.0 - 1.0;
        gl_Position = vec4(ndc, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec2 vLocal; varying vec4 vB;
      void main(){
        float len = vB.x, hb = vB.y, s = vB.z;
        float a = vLocal.y;                    // metres behind the stern (negative = under the hull)
        float x = abs(vLocal.x) / hb;          // lateral, in half beams
        float ends = smoothstep(-hb*0.8, 0.0, a) * (1.0 - smoothstep(len, len + hb*0.4, a));
        // propwash: narrow churned core right behind the transom
        float core = exp(-x*x/0.45);
        // hull-side wash: two thin lines where the water that flowed along the hull rejoins
        float side = exp(-pow((x - 0.95)/0.1, 2.0));
        float foam = max(core, side*0.5) * s;
        float dist = (1.0 - smoothstep(0.35, 1.45, x)) * max(s, 0.35);
        float fresh = 1.0 - smoothstep(1.1, 1.65, x);
        gl_FragColor = vec4(foam, dist, fresh, 1.0) * ends;
      }`,
    transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  });
  const stampMesh = new THREE.Mesh(stampGeo, stampMat); stampMesh.frustumCulled = false;
  const stampScene = new THREE.Scene(); stampScene.add(stampMesh);
  const dirStampMat = new THREE.ShaderMaterial({
    uniforms: stampMat.uniforms,
    vertexShader: stampMat.vertexShader.replace('varying vec2 vLocal; varying vec4 vB;', 'varying vec2 vLocal; varying vec4 vB; varying vec2 vDir;').replace('vLocal = vec2(across, -along);', 'vDir = dir; vLocal = vec2(across, -along);'),
    fragmentShader: /* glsl */`
      varying vec2 vLocal; varying vec4 vB; varying vec2 vDir;
      void main(){
        float hb = vB.y;
        if(abs(vLocal.x) > hb*1.6 || vLocal.y < -hb*0.5) discard;
        gl_FragColor = vec4(vDir*0.5 + 0.5, 0.0, 1.0);
      }`,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  });
  const dirStampMesh = new THREE.Mesh(stampGeo, dirStampMat); dirStampMesh.frustumCulled = false;
  const dirStampScene = new THREE.Scene(); dirStampScene.add(dirStampMesh);

  const boats = Array.from({ length: MAX_WAKE_BOATS }, () => new THREE.Vector4());
  const boats2 = Array.from({ length: MAX_WAKE_BOATS }, () => new THREE.Vector4());
  const boatCount = { value: 0 };
  type Req = { x: number; z: number; dx: number; dz: number; speed: number; hb: number };
  const reqs: Req[] = [];
  let lastDt = 1 / 60;
  const fwd = new THREE.Vector3();

  // ── bow spray: CPU particles thrown off both bow shoulders above ~10 kn (ring buffer, one draw call) ──
  const SPRAY_N = 900;
  const sPos = new Float32Array(SPRAY_N * 3), sVel = new Float32Array(SPRAY_N * 3), sLife = new Float32Array(SPRAY_N * 2);
  const sAttr = new Float32Array(SPRAY_N * 2); // age01, size
  const sprayGeo = new THREE.BufferGeometry();
  sprayGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3).setUsage(THREE.DynamicDrawUsage));
  sprayGeo.setAttribute('aSpray', new THREE.BufferAttribute(sAttr, 2).setUsage(THREE.DynamicDrawUsage));
  sprayGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
  const sprayMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uScale: { value: 600 } },
    vertexShader: /* glsl */`
      attribute vec2 aSpray; uniform float uScale; varying float vA;
      void main(){
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float age = aSpray.x;
        vA = age >= 1.0 ? 0.0 : (1.0 - age) * smoothstep(0.0, 0.08, age);
        gl_PointSize = age >= 1.0 ? 0.0 : aSpray.y * (0.6 + age*1.6) * uScale / max(-mv.z, 0.5);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      varying float vA;
      void main(){
        vec2 c = gl_PointCoord - 0.5; float r = length(c)*2.0;
        float a = smoothstep(1.0, 0.2, r) * vA * 0.55;
        if(a < 0.01) discard;
        gl_FragColor = vec4(vec3(0.93, 0.95, 0.95), a);
      }`,
  });
  const spray = new THREE.Points(sprayGeo, sprayMat); spray.frustumCulled = false; spray.renderOrder = 3; spray.name = 'bowSpray';
  for (let i = 0; i < SPRAY_N; i++) sAttr[i * 2] = 1;
  let sHead = 0; let sprayAcc = 0;
  type SprayReq = { x: number; y: number; z: number; dx: number; dz: number; speed: number; hb: number };
  const sprayReqs: SprayReq[] = [];
  let sprayRnd = 12345;
  const rnd = () => { sprayRnd = (sprayRnd * 1664525 + 1013904223) >>> 0; return sprayRnd / 4294967296; };
  function updateSpray(dt: number) {
    // emit
    for (const q of sprayReqs) {
      const kn = q.speed * 1.944; if (kn < 9) continue;
      const rate = Math.min(260, (kn - 9) * 22); // particles / s
      sprayAcc += rate * dt;
      const px = -q.dz, pz = q.dx;
      while (sprayAcc >= 1) {
        sprayAcc -= 1;
        const side = rnd() < 0.5 ? -1 : 1; const i = sHead; sHead = (sHead + 1) % SPRAY_N;
        const back = 0.4 + rnd() * q.hb * 1.2;
        sPos[i * 3] = q.x - q.dx * back + px * side * q.hb * (0.55 + rnd() * 0.3);
        sPos[i * 3 + 1] = q.y + 0.1 + rnd() * 0.25;
        sPos[i * 3 + 2] = q.z - q.dz * back + pz * side * q.hb * (0.55 + rnd() * 0.3);
        const out = 1.2 + rnd() * 2.2 + q.speed * 0.12, up = 1.4 + rnd() * 2.0 + q.speed * 0.1, fwd = q.speed * (0.25 + rnd() * 0.3);
        sVel[i * 3] = px * side * out + q.dx * fwd; sVel[i * 3 + 1] = up; sVel[i * 3 + 2] = pz * side * out + q.dz * fwd;
        sLife[i * 2] = 0; sLife[i * 2 + 1] = 0.5 + rnd() * 0.6;
        sAttr[i * 2 + 1] = 0.25 + rnd() * 0.45;
      }
    }
    sprayReqs.length = 0;
    // integrate
    for (let i = 0; i < SPRAY_N; i++) {
      if (sAttr[i * 2] >= 1) continue;
      sLife[i * 2] += dt; const a = sLife[i * 2] / sLife[i * 2 + 1];
      if (a >= 1) { sAttr[i * 2] = 1; continue; }
      sVel[i * 3 + 1] -= 9.8 * dt; const drag = Math.exp(-1.6 * dt);
      sVel[i * 3] *= drag; sVel[i * 3 + 2] *= drag;
      sPos[i * 3] += sVel[i * 3] * dt; sPos[i * 3 + 1] += sVel[i * 3 + 1] * dt; sPos[i * 3 + 2] += sVel[i * 3 + 2] * dt;
      sAttr[i * 2] = a;
    }
    (sprayGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (sprayGeo.attributes.aSpray as THREE.BufferAttribute).needsUpdate = true;
  }

  const sys: WakeSystem = {
    spray,
    texture: () => rtA.texture,
    dirTexture: () => dirA.texture,
    origin, get worldSize() { return W; }, get resolution() { return R; },
    boats, boats2, boatCount,
    add(x, z, dirX, dirZ, speed, width, length, sx, sz, y) {
      const l = Math.hypot(dirX, dirZ) || 1;
      if (sprayReqs.length < MAX_WAKE_BOATS && y !== undefined) sprayReqs.push({ x, y, z, dx: dirX / l, dz: dirZ / l, speed, hb: Math.max(0.4, width / 1.5) });
      const hb = Math.max(0.4, width / 1.5); // width is ~0.75 beam
      if (reqs.length < MAX_STAMPS && speed > 0.4) reqs.push({ x: sx, z: sz, dx: dirX / l, dz: dirZ / l, speed, hb });
      const n = boatCount.value;
      if (n < MAX_WAKE_BOATS && speed > 0.3) {
        boats[n].set(x, z, dirX / l, dirZ / l); boats2[n].set(speed, Math.max(0.5, width), length, 0); boatCount.value = n + 1;
      }
    },
    update(dt, renderer, camera) {
      lastDt = Math.max(1e-4, dt);
      updateSpray(Math.min(lastDt, 0.1));
      const texel = W / R;
      // window centre slightly ahead of the camera along its view (wakes behind the camera are mostly irrelevant)
      camera.getWorldDirection(fwd);
      const fl = Math.hypot(fwd.x, fwd.z) || 1;
      const cx = camera.position.x + (fwd.x / fl) * W * 0.18, cz = camera.position.z + (fwd.z / fl) * W * 0.18;
      origin.set(Math.round((cx - W / 2) / texel) * texel, Math.round((cz - W / 2) / texel) * texel);
      const shiftX = firstFrame ? 10 : (origin.x - prevOrigin.x) / W, shiftY = firstFrame ? 10 : (origin.y - prevOrigin.y) / W;
      firstFrame = false; prevOrigin.copy(origin);
      const prevTarget = renderer.getRenderTarget(); const prevAuto = renderer.autoClear;
      renderer.autoClear = false;
      // 1) scroll + spread + decay into rtB
      fadeMat.uniforms.uPrev.value = rtA.texture; fadeMat.uniforms.uShift.value.set(shiftX, shiftY);
      (fadeMat.uniforms.uDecay.value as THREE.Vector3).set(Math.exp(-lastDt / 4.0), Math.exp(-lastDt / 6.0), Math.exp(-lastDt / WAKE_FRESH_TAU));
      // diffusion scaled so the trail widens by ~2-3 m over its life regardless of texture resolution
      fadeMat.uniforms.uSpread.value = Math.min(1, lastDt * 0.9 * (0.8 / texel) ** 2); fadeMat.uniforms.uTexel.value = 1 / R;
      renderer.setRenderTarget(rtB); renderer.render(fadeScene, quadCam);
      scrollMat.uniforms.uPrev.value = dirA.texture; scrollMat.uniforms.uShift.value.set(shiftX, shiftY);
      renderer.setRenderTarget(dirB); renderer.render(scrollScene, quadCam);
      // 2) stamps
      if (reqs.length) {
        for (let i = 0; i < reqs.length; i++) {
          const q = reqs[i];
          const len = q.speed * lastDt * 1.15 + texel;
          const strength = THREE.MathUtils.clamp(q.speed / 6, 0.12, 1);
          iA.setXYZW(i, q.x, q.z, q.dx, q.dz); iB.setXYZW(i, len, q.hb, strength, Math.random());
        }
        iA.needsUpdate = true; iB.needsUpdate = true; stampGeo.instanceCount = reqs.length;
        stampMat.uniforms.uSize.value = W;
        renderer.setRenderTarget(rtB); renderer.render(stampScene, quadCam);
        renderer.setRenderTarget(dirB); renderer.render(dirStampScene, quadCam);
      }
      renderer.setRenderTarget(prevTarget); renderer.autoClear = prevAuto;
      const tmp = rtA; rtA = rtB; rtB = tmp;
      const tmpD = dirA; dirA = dirB; dirB = tmpD;
      reqs.length = 0;
    },
    endFrame() { boatCount.value = 0; },
    setResolution(res2, size2) {
      if (res2 === R && size2 === W) return;
      rtA.dispose(); rtB.dispose(); rtA = makeRT(res2); rtB = makeRT(res2);
      dirA.dispose(); dirB.dispose(); dirA = makeDirRT(res2); dirB = makeDirRT(res2); R = res2; W = size2; firstFrame = true;
    },
    dispose() { rtA.dispose(); rtB.dispose(); dirA.dispose(); dirB.dispose(); sprayGeo.dispose(); sprayMat.dispose(); },
  };
  return sys;
}
