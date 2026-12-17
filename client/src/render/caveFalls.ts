/**
 * cave4 — OWNER: cave worker. A waterfall that reads as falling water instead of a flat card:
 *  - three curved sheets (back body, main, sparse front streaks) scrolling at different speeds, accelerating as they
 *    fall (texture stretches toward the bottom), with a noisy broken silhouette and a glassy lip at the top;
 *  - aerated white water growing toward the bottom, a churning plunge-pool foam disc with outgoing rings;
 *  - mist puffs rising and drifting off the plunge, and droplets flung out in arcs.
 * Local frame: the fall drops from y = H to y = 0 in the XY plane (width along X), the water front faces +Z.
 */
import * as THREE from 'three';

const NOISE = /* glsl */`
  float h1(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h1(i), h1(i+vec2(1,0)), f.x), mix(h1(i+vec2(0,1)), h1(i+vec2(1,1)), f.x), f.y); }`;

function sheet(W: number, H: number, layer: number, uTime: { value: number }): THREE.Mesh {
  const g = new THREE.PlaneGeometry(1, 1, 10, 28); g.translate(0, 0.5, 0);
  const p = g.attributes.position as THREE.BufferAttribute;
  const wScale = [1.0, 0.86, 1.08][layer], zOff = [-0.12, 0, 0.16][layer];
  for (let i = 0; i < p.count; i++) {
    const t = p.getY(i), x = p.getX(i);
    // spreads a little as it falls; bows out from the rock (parabolic throw) and slightly cupped across
    p.setXYZ(i, x * W * wScale * (0.8 + (1 - t) * 0.42), t * H, zOff + Math.pow(1 - t, 1.6) * Math.min(1.4, H * 0.09) + 0.35 + Math.cos(x * 3.2) * 0.08);
  }
  g.computeVertexNormals();
  const speed = [0.7, 1.0, 1.35][layer], alphaK = [0.55, 0.9, 0.55][layer];
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uTime, uSpeed: { value: speed }, uA: { value: alphaK }, uLayer: { value: layer }, uH: { value: H } },
    vertexShader: /* glsl */`varying vec2 vUv; varying vec3 vN; varying vec3 vW;
      void main(){ vUv = uv; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */`
      uniform float uTime, uSpeed, uA, uLayer, uH; varying vec2 vUv; varying vec3 vN; varying vec3 vW;
      ${NOISE}
      void main(){
        float d = 1.0 - vUv.y;                       // 0 at the lip .. 1 at the pool
        float flow = sqrt(d) * uH * 0.55 - uTime * uSpeed * 2.6;   // accelerating: streaks stretch as they fall
        float x = vUv.x * (8.0 + uLayer * 3.0);
        float s = n2(vec2(x, flow)) * 0.55 + n2(vec2(x * 2.3 + 7.0, flow * 1.9)) * 0.3 + n2(vec2(x * 5.1, flow * 3.7)) * 0.15;
        float streak = smoothstep(0.42, 0.8, s);
        // ragged silhouette: the sides break into separate ropes of water, more so lower down
        float side = min(vUv.x, 1.0 - vUv.x) * 2.0;
        float rag = n2(vec2(vUv.x * 22.0, flow * 0.8 + uLayer * 13.0));
        float edge = smoothstep(0.0, 0.38 + d * 0.3, side - (rag - 0.5) * (0.35 + d * 0.4));
        float aer = smoothstep(0.35, 1.0, d);         // aerated white water toward the bottom
        float a = mix(0.32 + 0.5 * streak, 0.5 + 0.5 * streak, aer) * edge;
        if (uLayer > 1.5) a *= smoothstep(0.55, 0.9, s);   // front layer: only the fastest streaks
        // first15: no ruler-straight lip: the top edge wavers across the width and the corners round off
        float lipN = n2(vec2(vUv.x * 9.0 + uLayer * 5.0, 3.0)) * 0.07 + (1.0 - side) * 0.09;
        a *= smoothstep(1.0, 0.95 - lipN, vUv.y) * smoothstep(0.0, 0.08, vUv.y);
        vec3 body = vec3(0.30, 0.42, 0.43), foam = vec3(0.86, 0.9, 0.9);
        vec3 c = mix(body, foam, clamp(streak * 0.75 + aer * 0.55, 0.0, 1.0));
        // glassy lip: darker, smoother water as it pours over the edge
        float lip = smoothstep(0.12, 0.0, d);
        c = mix(c, vec3(0.2, 0.3, 0.32) + streak * 0.2, lip * 0.7);
        // soft facing light: the side toward the sky is brighter
        vec3 V = normalize(cameraPosition - vW);
        c *= 0.75 + 0.25 * abs(dot(normalize(vN), V)) + 0.15 * vN.y;
        gl_FragColor = vec4(c, clamp(a * uA, 0.0, 0.95));
        #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(g, mat); m.renderOrder = 2 + layer; m.name = 'waterfall_sheet';
  return m;
}

function plunge(W: number, uTime: { value: number }): THREE.Mesh {
  const fg = new THREE.CircleGeometry(1, 40); fg.rotateX(-Math.PI / 2);
  const fm = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uTime },
    vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`uniform float uTime; varying vec2 vUv;
      ${NOISE}
      void main(){ vec2 c = vUv - 0.5; float r = length(c) * 2.0; float an = atan(c.y, c.x);
        float churn = n2(vec2(an * 4.0, r * 6.0 - uTime * 1.6)) * 0.6 + n2(vec2(an * 9.0 + 3.0, r * 12.0 - uTime * 2.4)) * 0.4;
        float rings = smoothstep(0.55, 0.95, sin(r * 22.0 - uTime * 3.2) * 0.5 + 0.5) * smoothstep(1.0, 0.45, r) * smoothstep(0.15, 0.4, r);
        float core = smoothstep(0.75, 0.1, r);
        float a = clamp(core * (0.45 + 0.55 * churn) + rings * 0.3 * churn, 0.0, 1.0) * smoothstep(1.0, 0.8, r);
        gl_FragColor = vec4(vec3(0.9, 0.94, 0.94), a * 0.6);
        #include <colorspace_fragment>
      }`,
  });
  const foam = new THREE.Mesh(fg, fm); foam.position.set(0, 0.06, 0.9); foam.scale.set(W * 0.95, 1, W * 0.7); foam.renderOrder = 2; foam.name = 'waterfall_foam';
  return foam;
}

/** Mist puffs and spray droplets around the plunge (one Points draw, animated in the vertex shader). */
function spray(W: number, H: number, uTime: { value: number }): THREE.Points {
  const N = 110; const seed = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) { seed[i * 3] = Math.random(); seed[i * 3 + 1] = Math.random(); seed[i * 3 + 2] = Math.random(); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3)); g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, H * 0.3, 1), Math.max(W, H) + 4);
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uTime, uW: { value: W }, uH: { value: H } },
    vertexShader: /* glsl */`attribute vec3 aSeed; uniform float uTime, uW, uH; varying float vA; varying float vMist;
      void main(){
        bool mist = aSeed.z < 0.6; vMist = mist ? 1.0 : 0.0;
        float life = mist ? 3.2 + aSeed.y * 1.5 : 0.9 + aSeed.y * 0.5;
        float t = fract(uTime / life + aSeed.x * 7.13 + aSeed.y * 3.1); float age = t * life;
        float x0 = (aSeed.x - 0.5) * uW * 1.1;
        vec3 p;
        if (mist) { p = vec3(x0 + sin(aSeed.y * 40.0 + age * 0.6) * 0.6 * age, 0.2 + age * (0.6 + aSeed.y * 0.5), 0.8 + age * (0.7 + aSeed.x * 0.4)); }
        else { float vx = (aSeed.y - 0.5) * 3.0, vz = 1.5 + aSeed.x * 2.5, vy = 2.5 + aSeed.z * 3.0;
               p = vec3(x0 + vx * age, 0.15 + vy * age - 4.9 * age * age, 0.6 + vz * age); }
        vA = mist ? smoothstep(0.0, 0.15, t) * (1.0 - t) * 0.07 : (1.0 - t) * 0.3 * step(0.0, p.y); // first15: droplets dimmer
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        float size = mist ? (0.6 + age * 0.45) : 0.035;
        gl_PointSize = clamp(size * 700.0 / max(-mv.z, 0.5), 1.0, 220.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`varying float vA; varying float vMist;
      void main(){ vec2 c = gl_PointCoord - 0.5; float r2 = dot(c, c); float a = (vMist > 0.5 ? exp(-r2 * 9.0) : exp(-r2 * 14.0)) * vA; // soft droplets, not white paper squares if (a < 0.004) discard;
        gl_FragColor = vec4(vec3(0.72, 0.78, 0.8), a);
        #include <colorspace_fragment>
      }`,
  });
  const pts = new THREE.Points(g, m); pts.renderOrder = 6; pts.name = 'waterfall_spray';
  return pts;
}

/**
 * art6: a still pond surface for a small plunge pool cut below sea level. The open-sea shader reads its depth from a
 * 2.5 m texture, so in a pool a few texels wide it sees ~zero depth all round the bank and paints a solid white
 * surf lip. This opaque, glassy disc sits just above the sea there and hides it; the terrain bank clips its edge.
 */
export function createPond(rx: number, rz: number, uTime: { value: number }): THREE.Mesh {
  const g = new THREE.CircleGeometry(1, 48); g.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({ color: 0x173a33, roughness: 0.12, metalness: 0.0, envMapIntensity: 0.55 });
  mat.onBeforeCompile = (s) => {
    s.uniforms.uTime = uTime;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vPw;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvPw = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vPw; uniform float uTime;${NOISE}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { // slow rings off the fall + fine wind ripple, as a view-space normal tilt
          vec2 p = vPw.xz; float e = 0.06;
          float h0 = n2(p * 2.3 + uTime * vec2(0.21, 0.13)) + 0.5 * n2(p * 5.1 - uTime * vec2(0.17, 0.29));
          float hx = n2((p + vec2(e, 0.0)) * 2.3 + uTime * vec2(0.21, 0.13)) + 0.5 * n2((p + vec2(e, 0.0)) * 5.1 - uTime * vec2(0.17, 0.29));
          float hz = n2((p + vec2(0.0, e)) * 2.3 + uTime * vec2(0.21, 0.13)) + 0.5 * n2((p + vec2(0.0, e)) * 5.1 - uTime * vec2(0.17, 0.29));
          vec3 nw = normalize(vec3(-(hx - h0) / e * 0.025, 1.0, -(hz - h0) / e * 0.025));
          normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);
        }`);
  };
  mat.customProgramCacheKey = () => 'a6-pond';
  const m = new THREE.Mesh(g, mat); m.scale.set(rx, 1, rz); m.name = 'plunge_pond'; m.receiveShadow = true;
  return m;
}

/** A waterfall W m wide dropping H m (see the file header for the frame). */
export function createWaterfall(W: number, H: number, uTime: { value: number }): THREE.Group {
  const grp = new THREE.Group(); grp.name = 'waterfall';
  for (let l = 0; l < 3; l++) grp.add(sheet(W, H, l, uTime));
  grp.add(plunge(W, uTime));
  grp.add(spray(W, H, uTime));
  return grp;
}
