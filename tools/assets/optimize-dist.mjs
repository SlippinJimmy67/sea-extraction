// perf6. Build-time asset optimisation of the *built* client (dist-client/assets), so the sources in client/public stay
// as authored (other workers keep editing them) and every build ships the lean versions.
// Usage: node tools/assets/optimize-dist.mjs [dist-client]      (run by `npm run build:client`)
//
// Per GLB (results cached by content hash in node_modules/.cache/saltwake-optimize, so rebuilds are instant):
//  - dedup + prune;
//  - embedded textures → WebP (EXT_texture_webp, loaded natively by three's GLTFLoader), capped at 1024 px for props
//    and 2048 px elsewhere;
//  - props / buildings / nature: weld + meshoptimizer simplification (target 50 %, error bound 0.4 % of the mesh's
//    extent for props, 0.2 % for buildings: a few mm on a crate, invisible at play distances; the 12-14 k-triangle chests / generators were being merged into POI meshes
//    and drawn twice per frame with the shadow pass). Skinned / morphing meshes, characters, weapons and boats untouched;
//  - animation library: keyframe resampling (drops redundant keys, lossless within 1e-4).
// No EXT_meshopt_compression / quantisation: runtime code clones and merges these geometries (pois.ts applyMatrix4 +
// mergeGeometries), which needs plain float attributes. The installer's LZMA compresses float geometry well anyway.
// Loose PNG textures (alpha-tested foliage) are re-encoded as palette PNG (same file names).
// If @gltf-transform / sharp aren't installed the step is skipped with a warning (the build still succeeds).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const dist = path.resolve(process.argv[2] ?? 'dist-client');
const root = path.join(dist, 'assets');
const VERSION = 'v6';
const cacheDir = path.resolve('node_modules/.cache/saltwake-optimize');

let mods;
try {
  const [core, ext, fn, sharp, mo] = await Promise.all([
    import('@gltf-transform/core'), import('@gltf-transform/extensions'), import('@gltf-transform/functions'), import('sharp'), import('meshoptimizer'),
  ]);
  mods = { core, ext, fn, sharp: sharp.default, MeshoptSimplifier: mo.MeshoptSimplifier };
} catch (e) {
  console.warn(`[optimize] skipped: optimisation tools not installed (${e.message.split('\n')[0]})`);
  process.exit(0);
}
if (!fs.existsSync(root)) { console.warn(`[optimize] no ${root}`); process.exit(0); }
fs.mkdirSync(cacheDir, { recursive: true });
const { core, ext, fn, sharp, MeshoptSimplifier } = mods;
await MeshoptSimplifier.ready;
const io = new core.NodeIO().registerExtensions(ext.ALL_EXTENSIONS).setLogger(new core.Logger(core.Logger.Verbosity.WARN));

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const files = walk(root);
const rel = (f) => path.relative(root, f).split(path.sep).join('/');

async function optimizeGlb(file) {
  const r = rel(file); const top = r.split('/')[0];
  // procedural GLBs reference shared texture files by URI (fetched once, THREE.Cache): writing a GLB would embed copies
  const json = readGlbJson(file);
  if ((json.images ?? []).some((im) => im.uri && !im.uri.startsWith('data:'))) return null;
  const doc = await io.read(file);
  const rootDoc = doc.getRoot();
  const skinned = rootDoc.listSkins().length > 0;
  const morph = rootDoc.listMeshes().some((m) => m.listPrimitives().some((p) => p.listTargets().length));
  // keepLeaves: marker nodes (muzzle, grip, seats) and kit pieces are empty named nodes the game looks up
  const tasks = [fn.dedup(), fn.prune({ keepLeaves: true, keepAttributes: true, keepExtras: true, keepSolidTextures: true })];
  if (rootDoc.listAnimations().length) tasks.push(fn.resample());
  const simplifiable = ['props', 'buildings', 'nature'].includes(top) && !skinned && !morph;
  if (simplifiable) {
    let tris = 0; for (const m of rootDoc.listMeshes()) for (const p of m.listPrimitives()) { const i = p.getIndices(); tris += (i ? i.getCount() : p.getAttribute('POSITION').getCount()) / 3; }
    if (tris > 3000) tasks.push(fn.weld(), fn.simplify({ simplifier: MeshoptSimplifier, ratio: 0.5, error: top === 'props' ? 0.004 : 0.002 }));
  }
  if (rootDoc.listTextures().length) {
    const cap = top === 'props' || top === 'weapons' ? 1024 : 2048;
    tasks.push(fn.textureCompress({ encoder: sharp, targetFormat: 'webp', quality: 85, resize: [cap, cap] }));
  }
  await doc.transform(...tasks);
  return Buffer.from(await io.writeBinary(doc));
}

function readGlbJson(file) {
  const b = fs.readFileSync(file); const len = b.readUInt32LE(12);
  return JSON.parse(b.subarray(20, 20 + len).toString('utf8'));
}

async function optimizePng(file) {
  const src = fs.readFileSync(file);
  const out = await sharp(src).png({ palette: true, quality: 92, effort: 10, compressionLevel: 9, dither: 0.5 }).toBuffer();
  return out.length < src.length * 0.9 ? out : src;
}

let before = 0, after = 0, n = 0, cached = 0;
const t0 = Date.now();
for (const f of files) {
  const isGlb = f.endsWith('.glb'), isPng = f.endsWith('.png') && !rel(f).startsWith('fonts/');
  if (!isGlb && !isPng) continue;
  const src = fs.readFileSync(f);
  const key = crypto.createHash('sha1').update(VERSION).update(rel(f)).update(src).digest('hex');
  const cf = path.join(cacheDir, key);
  let out;
  if (fs.existsSync(cf)) { out = fs.readFileSync(cf); cached++; }
  else {
    try { out = (isGlb ? await optimizeGlb(f) : await optimizePng(f)) ?? src; if (out.length >= src.length) out = src; }
    catch (e) { console.warn(`[optimize] ${rel(f)} kept as is: ${e.message}`); out = src; }
    fs.writeFileSync(cf, out);
  }
  before += src.length; after += out.length; n++;
  if (process.env.OPT_VERBOSE) console.info(`  ${rel(f).padEnd(44)} ${(src.length / 1024).toFixed(0).padStart(7)} KB → ${(out.length / 1024).toFixed(0).padStart(7)} KB`);
  if (out !== src) fs.writeFileSync(f, out);
}
const mb = (b) => (b / 1048576).toFixed(1);
console.info(`[optimize] ${n} files: ${mb(before)} MB → ${mb(after)} MB (${cached} cached) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
