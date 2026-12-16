import * as THREE from 'three';
import { WAVES, GRAVITY } from '@shared/waves';

/** Baseline Gerstner ocean. Vertex displacement matches shared/waves.ts. */
export function createOcean(sunDir: THREE.Vector3) {
  const geo = new THREE.PlaneGeometry(3000, 3000, 384, 384);
  geo.rotateX(-Math.PI / 2);
  const waveVec = WAVES.map((w) => {
    const l = Math.hypot(w.dirX, w.dirZ);
    return new THREE.Vector4(w.dirX / l, w.dirZ / l, w.steepness, w.wavelength);
  });
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 }, uWaves: { value: waveVec }, uSeaState: { value: 1 },
      uSun: { value: sunDir.clone().normalize() },
      uDeep: { value: new THREE.Color('#0a2f45') }, uShallow: { value: new THREE.Color('#1f8f98') },
      uSky: { value: new THREE.Color('#9cc3d8') }, uCamPos: { value: new THREE.Vector3() },
    },
    vertexShader: /* glsl */`
      uniform float uTime; uniform vec4 uWaves[${WAVES.length}]; uniform float uSeaState;
      varying vec3 vWorld; varying vec3 vNormal;
      const float G = ${GRAVITY.toFixed(2)};
      void main(){
        vec3 p = (modelMatrix * vec4(position,1.0)).xyz; vec3 base = p;
        vec3 tangent = vec3(1,0,0), binormal = vec3(0,0,1);
        for(int i=0;i<${WAVES.length};i++){
          vec4 w = uWaves[i]; vec2 d = w.xy; float k = 6.2831853/w.w; float c = sqrt(G/k); float a = w.z*uSeaState/k;
          float f = k*(dot(d, base.xz) - c*uTime);
          p.x += d.x*a*cos(f); p.z += d.y*a*cos(f); p.y += a*sin(f);
          float st = w.z*uSeaState;
          tangent += vec3(-d.x*d.x*st*sin(f), d.x*st*cos(f), -d.x*d.y*st*sin(f));
          binormal += vec3(-d.x*d.y*st*sin(f), d.y*st*cos(f), -d.y*d.y*st*sin(f));
        }
        vNormal = normalize(cross(binormal, tangent)); vWorld = p;
        gl_Position = projectionMatrix * viewMatrix * vec4(p,1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uSun, uDeep, uShallow, uSky, uCamPos;
      varying vec3 vWorld; varying vec3 vNormal;
      void main(){
        vec3 n = normalize(vNormal); vec3 v = normalize(cameraPosition - vWorld);
        float fres = pow(1.0 - max(dot(n,v),0.0), 5.0)*0.9+0.04;
        vec3 water = mix(uDeep, uShallow, clamp(vWorld.y*0.4+0.3,0.0,1.0));
        vec3 h = normalize(uSun+v); float spec = pow(max(dot(n,h),0.0), 220.0)*4.0;
        vec3 col = mix(water, uSky, fres) + vec3(1.0,0.9,0.7)*spec;
        gl_FragColor = vec4(col,1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return { mesh, update(t: number, cam: THREE.Camera) { mat.uniforms.uTime.value = t; mesh.position.x = Math.round(cam.position.x / 8) * 8; mesh.position.z = Math.round(cam.position.z / 8) * 8; } };
}
