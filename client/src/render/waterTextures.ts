/**
 * OWNER: rendering worker.
 * Procedural, tileable textures for the ocean, generated once at startup (no downloads, no licensing):
 *  - ripple normal map: sum of periodic capillary/short gravity waves with integer wave vectors (tiles perfectly)
 *  - foam/caustics map: R = bubbly foam pattern, G = tileable fbm breakup, B = caustic network (voronoi edges)
 */
import * as THREE from 'three';

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0; let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable ripple normal map (RGBA8, xy = slope encoded, z up). */
export function makeRippleNormalTexture(renderer: THREE.WebGLRenderer, size = 256): THREE.DataTexture {
  const rnd = mulberry(4242);
  type W = { kx: number; ky: number; a: number; p: number };
  const waves: W[] = [];
  // Directional spectrum, wind roughly along +x, with a spread of cross waves.
  while (waves.length < 56) {
    const kx = Math.round((rnd() * 2 - 1) * 22), ky = Math.round((rnd() * 2 - 1) * 22);
    const k = Math.hypot(kx, ky); if (k < 3 || k > 24) continue;
    const align = Math.abs(kx / k); const spread = 0.35 + 0.65 * align * align;
    waves.push({ kx, ky, a: spread / Math.pow(k, 1.35), p: rnd() * Math.PI * 2 });
  }
  const dx = new Float32Array(size * size), dy = new Float32Array(size * size);
  const TAU = Math.PI * 2;
  for (const w of waves) {
    const fx = (TAU * w.kx) / size, fy = (TAU * w.ky) / size;
    const amp = w.a * TAU;
    // precompute row/col phases (separable trick: sin(a+b) via cos/sin tables)
    const cx = new Float32Array(size), sx = new Float32Array(size), cy = new Float32Array(size), sy = new Float32Array(size);
    for (let i = 0; i < size; i++) { cx[i] = Math.cos(fx * i + w.p); sx[i] = Math.sin(fx * i + w.p); cy[i] = Math.cos(fy * i); sy[i] = Math.sin(fy * i); }
    for (let y = 0; y < size; y++) {
      const row = y * size; const cyy = cy[y], syy = sy[y];
      for (let x = 0; x < size; x++) {
        // h = a*sin(phase) ; dh/dx = a*k*cos(phase)
        const c = cx[x] * cyy - sx[x] * syy; // cos(fx*x+p+fy*y)
        dx[row + x] += amp * w.kx * c; dy[row + x] += amp * w.ky * c;
      }
    }
  }
  let maxS = 0; for (let i = 0; i < dx.length; i++) maxS = Math.max(maxS, Math.abs(dx[i]), Math.abs(dy[i]));
  const data = new Uint8Array(size * size * 4); const s = 1.6 / maxS;
  for (let i = 0; i < size * size; i++) {
    const nx = -dx[i] * s, ny = -dy[i] * s, nz = 1; const l = Math.hypot(nx, ny, nz);
    data[i * 4] = Math.round((nx / l * 0.5 + 0.5) * 255); data[i * 4 + 1] = Math.round((ny / l * 0.5 + 0.5) * 255);
    data[i * 4 + 2] = Math.round((nz / l * 0.5 + 0.5) * 255); data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Foam (R), fbm breakup (G), caustic net (B). Tileable. */
export function makeFoamTexture(renderer: THREE.WebGLRenderer, size = 256): THREE.DataTexture {
  const rnd = mulberry(777);
  const cells = 12; const pts: number[] = [];
  for (let i = 0; i < cells * cells; i++) pts.push(rnd(), rnd());
  const cells2 = 7; const pts2: number[] = [];
  for (let i = 0; i < cells2 * cells2; i++) pts2.push(rnd(), rnd());
  // tileable value noise lattice for fbm
  const L = 64; const lat = new Float32Array(L * L); for (let i = 0; i < lat.length; i++) lat[i] = rnd();
  const vnoise = (x: number, y: number, per: number) => {
    const xi = Math.floor(x), yi = Math.floor(y); const fx = x - xi, fy = y - yi;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const g = (a: number, b: number) => lat[(((a % per) + per) % per) + (((b % per) + per) % per) * L];
    const a = g(xi, yi), b = g(xi + 1, yi), c = g(xi, yi + 1), d = g(xi + 1, yi + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };
  const voronoi = (u: number, v: number, n: number, P: number[]) => {
    const gx = u * n, gy = v * n; const ix = Math.floor(gx), iy = Math.floor(gy);
    let f1 = 9, f2 = 9;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      const cx = ix + ox, cy = iy + oy; const wx = ((cx % n) + n) % n, wy = ((cy % n) + n) % n;
      const px = cx + P[(wy * n + wx) * 2], py = cy + P[(wy * n + wx) * 2 + 1];
      const d = Math.hypot(px - gx, py - gy);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
    }
    return [f1, f2];
  };
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    let fbm = 0, amp = 0.5, fr = 4;
    for (let o = 0; o < 5; o++) { fbm += vnoise(u * fr, v * fr, fr) * amp; amp *= 0.5; fr *= 2; }
    const [a1, a2] = voronoi(u, v, cells, pts);
    const [b1] = voronoi((u * 2) % 1, (v * 2) % 1, cells, pts);
    // bubbly foam: cell interiors bright, thin dark rims, plus small bubbles
    const cellEdge = Math.min(1, (a2 - a1) * 3.2);
    const bubbles = Math.min(1, b1 * 1.6);
    let foam = Math.pow(cellEdge, 0.6) * 0.65 + bubbles * 0.35;
    foam = foam * (0.55 + fbm * 0.9);
    const [c1, c2] = voronoi(u, v, cells2, pts2);
    const caustic = Math.pow(Math.max(0, 1 - (c2 - c1) * 2.4), 5);
    const i = (y * size + x) * 4;
    data[i] = Math.max(0, Math.min(255, Math.round(foam * 255)));
    data[i + 1] = Math.round(Math.min(1, fbm) * 255);
    data[i + 2] = Math.round(caustic * 255);
    data[i + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}
