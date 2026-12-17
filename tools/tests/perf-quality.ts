/**
 * perf6: auto quality. GPU classification (renderer strings as Chromium reports them on Windows / ANGLE) and the
 * adaptive controller: dynamic resolution steps down under load, climbs back slowly, doesn't thrash when the
 * frame time sits on the edge, and Auto drops a preset only after a sustained < 45 fps at the lowest scale.
 */
import { classifyGpu, AdaptiveQuality, PRESETS, QUALITIES } from '../../client/src/render/perfQuality';
import { check, finish } from './_util';

console.log('perf-quality');
const cases: [string, string, string][] = [
  ['ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'low'],
  ['ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'medium'],
  ['ANGLE (Intel, Intel(R) Arc(TM) Graphics (0x00007D55) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'medium'],
  ['ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics (0x000056A0) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'discrete', 'high'],
  ['ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'low'],
  ['ANGLE (AMD, AMD Radeon 780M Graphics (0x000015BF) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'integrated', 'medium'],
  ['ANGLE (AMD, AMD Radeon RX 6600M (0x000073FF) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'discrete', 'high'],
  ['ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Laptop GPU (0x00002560) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'discrete', 'high'],
  ['ANGLE (NVIDIA, NVIDIA GeForce GTX 1050 (0x00001C8D) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'discrete', 'medium'],
  ['ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 Ti (0x00002191) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'discrete', 'high'],
  ['ANGLE (NVIDIA, NVIDIA GeForce MX450 (0x00001F9D) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'discrete', 'medium'],
  ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', 'software', 'low'],
  ['ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)', 'software', 'low'],
];
for (const [name, kind, q] of cases) {
  const c = classifyGpu(name);
  check(c.kind === kind && c.suggested === q, `${name.replace(/^ANGLE \([^,]+, /, '').slice(0, 52)} → ${c.kind} / ${c.suggested} (want ${kind} / ${q})`);
}
check(QUALITIES.every((q, i) => i === 0 || PRESETS[q].shadowMap >= PRESETS[QUALITIES[i - 1]].shadowMap && PRESETS[q].vegShadow >= PRESETS[QUALITIES[i - 1]].vegShadow), 'presets are monotonic (shadows, vegetation shadow range)');

// ---- adaptive controller ----
function sim(frameMs: (scale: number, t: number) => number, seconds: number, opts: { auto?: boolean } = {}) {
  let drops = 0; const scales: number[] = [];
  const a = new AdaptiveQuality({ targetFps: () => 60, dynamic: () => true, autoDrop: () => !!opts.auto, onScale: (s) => scales.push(s), onDrop: () => { drops++; return true; } });
  a.active = true;
  let t = 0;
  while (t < seconds) { const ms = Math.max(1000 / 60, frameMs(a.scale, t)); a.frame(ms / 1000); t += ms / 1000; }
  return { a, drops, changes: scales.length, scales };
}
// heavy scene: 28 ms at full res, scales with pixel count
const heavy = sim((s) => 6 + 22 * s * s, 30);
check(heavy.a.scale <= 0.8 + 1e-6, `heavy scene: scale drops (now ${heavy.a.scale.toFixed(1)})`);
check(heavy.changes <= 6, `heavy scene: ${heavy.changes} scale changes in 30 s (no thrash)`);
// edge case: right at the budget at full res, comfortably under at 0.9 → must settle, not oscillate
const edge = sim((s) => 10 + 9.5 * s * s, 240);
check(edge.changes <= 10, `edge-of-budget scene: ${edge.changes} scale changes in 4 min (hysteresis + back-off)`);
// light scene: vsync-bound; starts low after a heavy moment then climbs back to 1.0
const light = sim((s, t) => (t < 10 ? 30 : 12) * (0.5 + 0.5 * s * s), 120);
check(Math.abs(light.a.scale - 1) < 1e-6, `light scene after a heavy moment: back to full resolution (${light.a.scale.toFixed(1)})`);
// hopeless: 35 fps even at 0.6 → Auto drops a preset, manual presets never do
const slow = sim(() => 1000 / 35, 40, { auto: true });
check(slow.drops >= 1, `sustained 35 fps at minimum scale: Auto drops a preset (${slow.drops})`);
const slowManual = sim(() => 1000 / 35, 40, { auto: false });
check(slowManual.drops === 0, 'manual preset: never dropped');
// short hitches (loading a model, a GC) don't move anything
const hitchy = sim((_s, t) => (Math.floor(t * 10) % 50 === 0 ? 300 : 16.7), 60);
check(hitchy.changes === 0 && hitchy.drops === 0, `isolated hitches: no change (${hitchy.changes})`);
finish('perf-quality');
