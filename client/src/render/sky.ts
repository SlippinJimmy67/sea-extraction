/**
 * OWNER: rendering worker.
 * Stylised analytic sky: gradient + sun glow + sun disk + procedural cloud layer, and the matching horizon haze
 * colour used by the ocean and the post-process fog, so sea, fog and sky meet without a seam.
 * All colours are linear HDR.
 */
import * as THREE from 'three';

/** Uniforms shared (by reference) between sky, ocean and post fog. */
export interface AtmosphereUniforms {
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyZenith: { value: THREE.Color };
  uSkyHorizon: { value: THREE.Color };
  uSkyGlow: { value: THREE.Color };
  uCloudLit: { value: THREE.Color };
  uCloudShade: { value: THREE.Color };
  uCloudCover: { value: number };
  uSkyTime: { value: number };
  uNight: { value: number };
}

export function createAtmosphereUniforms(): AtmosphereUniforms {
  return {
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color(1, 1, 1) },
    uSkyZenith: { value: new THREE.Color() },
    uSkyHorizon: { value: new THREE.Color() },
    uSkyGlow: { value: new THREE.Color() },
    uCloudLit: { value: new THREE.Color() },
    uCloudShade: { value: new THREE.Color() },
    uCloudCover: { value: 0.5 },
    uSkyTime: { value: 0 },
    uNight: { value: 0 },
  };
}

const lerpC = (a: THREE.Color, b: THREE.Color, t: number) => a.clone().lerp(b, t);

/** Fill sky colours for a sun direction. Golden hour palette when the sun is low. */
export function setAtmosphereForSun(u: AtmosphereUniforms, sunDir: THREE.Vector3) {
  const elev = Math.asin(THREE.MathUtils.clamp(sunDir.y, -1, 1));
  const gold = 1 - THREE.MathUtils.smoothstep(elev, 0.02, 0.9); // 1 at horizon, 0 high noon
  const day = THREE.MathUtils.smoothstep(elev, -0.12, 0.06); // 0 night, 1 day
  u.uNight.value = 1 - day;
  u.uSunDir.value.copy(sunDir).normalize();
  const sunNoon = new THREE.Color(1.0, 0.95, 0.88), sunGold = new THREE.Color(1.0, 0.6, 0.31);
  u.uSunColor.value.copy(lerpC(sunNoon, sunGold, Math.pow(gold, 1.3))).multiplyScalar(day * (3.2 - 0.6 * gold));
  const zen = lerpC(new THREE.Color(0.06, 0.18, 0.48), new THREE.Color(0.085, 0.175, 0.36), gold);
  const hor = lerpC(new THREE.Color(0.58, 0.70, 0.84), new THREE.Color(0.95, 0.63, 0.38), Math.pow(gold, 1.4));
  const nightZen = new THREE.Color(0.004, 0.008, 0.02), nightHor = new THREE.Color(0.02, 0.03, 0.05);
  // the whole sky dims as the sun sinks (keeps golden hour rich instead of washed out)
  const bright = 0.5 + 0.5 * THREE.MathUtils.smoothstep(elev, -0.02, 0.4);
  zen.multiplyScalar(bright); hor.multiplyScalar(0.75 + 0.25 * bright);
  u.uSkyZenith.value.copy(lerpC(nightZen, zen, day));
  u.uSkyHorizon.value.copy(lerpC(nightHor, hor, day));
  u.uSkyGlow.value.copy(lerpC(new THREE.Color(1.0, 0.85, 0.65), new THREE.Color(1.0, 0.5, 0.2), gold)).multiplyScalar(0.7 * day);
  u.uCloudLit.value.copy(lerpC(new THREE.Color(1.15, 1.1, 1.05), new THREE.Color(1.25, 0.88, 0.62), gold)).multiplyScalar(day * 0.95 + 0.02);
  u.uCloudShade.value.copy(lerpC(new THREE.Color(0.42, 0.50, 0.62), new THREE.Color(0.40, 0.38, 0.46), gold)).multiplyScalar(day * 0.9 + 0.015);
}

/** GLSL: uniform declarations + skyBase(dir), hazeColor(dir), skyClouds(dir), skyFull(dir). */
export const SKY_GLSL = /* glsl */`
uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uSkyZenith; uniform vec3 uSkyHorizon; uniform vec3 uSkyGlow;
uniform vec3 uCloudLit; uniform vec3 uCloudShade; uniform float uCloudCover; uniform float uSkyTime; uniform float uNight;

float sk_hash(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float sk_noise(vec2 p){
  vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(sk_hash(i), sk_hash(i+vec2(1,0)), u.x), mix(sk_hash(i+vec2(0,1)), sk_hash(i+vec2(1,1)), u.x), u.y);
}
float sk_fbm(vec2 p){
  float s = 0.0, a = 0.5; mat2 r = mat2(1.6, 1.2, -1.2, 1.6);
  for(int i=0;i<5;i++){ s += a*sk_noise(p); p = r*p; a *= 0.5; }
  return s;
}
/** Sky without clouds or sun disk. */
vec3 skyBase(vec3 dir){
  float y = max(dir.y, 0.0);
  float cosS = dot(dir, uSunDir);
  float g = pow(1.0 - y, 9.0);
  // three-stop gradient: zenith -> pale cyan-blue mid sky -> warm horizon (avoids a muddy lavender band)
  vec3 mid = mix(uSkyZenith, vec3(dot(uSkyHorizon, vec3(0.3333))), 0.55) * vec3(0.86, 1.0, 1.08);
  vec3 col = mix(uSkyZenith, mid, smoothstep(0.0, 1.0, pow(1.0 - y, 2.2)));
  col = mix(col, uSkyHorizon, g);
  float sunward = max(cosS, 0.0);
  float mie = pow(sunward, 5.0)*0.45 + pow(sunward, 32.0)*0.9 + pow(sunward, 400.0)*3.0;
  col += uSkyGlow * mie * (0.35 + 0.65*g);
  // slightly deeper, cooler sky opposite the sun
  col *= mix(1.0, 0.86, max(-cosS, 0.0)*(1.0-g*0.5));
  // pink "belt of Venus" opposite a low sun
  float lowSun = 1.0 - smoothstep(0.0, 0.45, uSunDir.y);
  col += vec3(0.26, 0.11, 0.13) * lowSun*lowSun * max(-cosS, 0.0) * pow(1.0 - y, 4.0) * (1.0 - uNight);
  return col;
}
/** Colour of distant haze / far ocean along a direction: the sky right at the horizon. */
vec3 hazeColor(vec3 dir){
  vec3 d = normalize(vec3(dir.x, 0.0, dir.z) + vec3(0.0001));
  return skyBase(d);
}
/** Cloud layer: rgb premultiplied colour, a = coverage. */
vec4 skyClouds(vec3 dir){
  if(dir.y <= 0.0) return vec4(0.0);
  vec2 uv = dir.xz / (dir.y + 0.08);
  vec2 wind = vec2(0.004, 0.0015)*uSkyTime;
  vec2 p = uv*1.1 + wind;
  float base = sk_fbm(p*0.9 + vec2(sk_fbm(p*0.35)*1.2));
  float detail = sk_fbm(p*4.0 - wind*3.0);
  float n = base*0.82 + detail*0.18;
  float cov = mix(0.72, 0.42, uCloudCover);
  float d = smoothstep(cov, cov + 0.22, n);
  // self shadowing: density sampled towards the sun
  vec2 toSun = normalize(uSunDir.xz + vec2(0.0001))*0.18;
  float n2 = sk_fbm((p + toSun)*0.9 + vec2(sk_fbm((p+toSun)*0.35)*1.2))*0.82 + detail*0.18;
  float shade = clamp((n2 - n)*4.0 + 0.55, 0.0, 1.0);
  float cosS = max(dot(dir, uSunDir), 0.0);
  vec3 col = mix(uCloudShade, uCloudLit, shade);
  // silver lining around the sun on thin edges
  col += uSunColor * pow(cosS, 12.0) * (1.0 - d) * 0.9;
  col += uSkyGlow * pow(cosS, 3.0) * 0.4;
  // thin wispy high layer
  float cir = smoothstep(0.55, 0.9, sk_fbm(vec2(uv.x*0.25, uv.y*1.2) + wind*0.5 + 7.0));
  float a = max(d, cir*0.35);
  // fade into haze toward the horizon
  float h = smoothstep(0.0, 0.22, dir.y);
  vec3 hz = hazeColor(dir);
  col = mix(hz, col, h*0.85 + 0.15);
  return vec4(col, a * h);
}
vec3 skyFull(vec3 dir, bool withSun){
  vec3 d = dir; float below = 0.0;
  if(d.y < 0.0){ below = 1.0; }
  vec3 col = below > 0.5 ? hazeColor(d) : skyBase(d);
  vec4 cl = skyClouds(d);
  float cosS = dot(d, uSunDir);
  if(withSun){
    float disk = smoothstep(0.99990, 0.99996, cosS);
    col += uSunColor * disk * 18.0 * (1.0 - cl.a);
  }
  col = mix(col, cl.rgb, cl.a);
  // stars-free night: just a little moonlit blue
  col += vec3(0.006, 0.01, 0.02) * uNight;
  return col;
}
`;

export function createSkyMesh(uniforms: AtmosphereUniforms): THREE.Mesh {
  const geo = new THREE.SphereGeometry(1, 48, 24);
  const mat = new THREE.ShaderMaterial({
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main(){
        vDir = position;
        vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position = p.xyww; gl_Position.z = gl_Position.w * 0.999999;
      }`,
    fragmentShader: /* glsl */`
      ${SKY_GLSL}
      varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir);
        gl_FragColor = vec4(skyFull(d, true), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide, depthWrite: false, depthTest: true,
  });
  const mesh = new THREE.Mesh(geo, mat);
  // perf6: drawn after every other opaque object (was first, at -1000): it sits at the far plane and doesn't write depth,
  // so only the pixels where sky actually shows run its scattering shader instead of the whole screen
  mesh.frustumCulled = false; mesh.renderOrder = 1000; mesh.name = 'sky';
  return mesh;
}
