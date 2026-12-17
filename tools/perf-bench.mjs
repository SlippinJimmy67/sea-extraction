// perf6. Headless benchmark runner: node tools/perf-bench.mjs <url-with-?bench=1> [out.json] [width] [height]
// Opens the page in headless Chrome (SwiftShader WebGL, like tools/screenshot.mjs), waits for window.__bench, prints
// the per-area table and writes the JSON. SwiftShader numbers are only relative (compare before / after, rank hot spots).
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const [url, out = 'bench.json', w = '960', h = '540'] = process.argv.slice(2);
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome', headless: 'new', protocolTimeout: 1800000,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl',
    '--enable-precise-memory-info', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', `--window-size=${w},${h}`],
});
const page = await browser.newPage();
await page.setViewport({ width: +w, height: +h });
const t0 = Date.now();
page.on('console', (m) => { const t = m.text(); if (/^\[bench\]|\[boot\]|\[world\] ready|\[perf|\[quality|\[warm/.test(t) || m.type() === 'error') console.log(`${((Date.now() - t0) / 1000).toFixed(0)}s ${t.slice(0, 400)}`); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180000 });
await page.waitForFunction('window.__bench !== undefined', { timeout: 1700000, polling: 2000 });
const res = await page.evaluate(() => window.__bench);
fs.writeFileSync(out, JSON.stringify(res, null, 1));
console.log('area        fps    p50    p95    p99  draws   ktris  gpu:frame shadow scene  ocean  post  wakes  alloc  gc');
for (const r of res.areas) {
  const g = r.gpu;
  console.log(`${r.name.padEnd(10)}${r.fps.toFixed(2).padStart(6)}${r.p50.toFixed(0).padStart(7)}${r.p95.toFixed(0).padStart(7)}${r.p99.toFixed(0).padStart(7)}${String(r.draws).padStart(7)}${(r.tris / 1000).toFixed(0).padStart(8)}`
    + `${g.frame.toFixed(0).padStart(9)}${g.shadow.toFixed(0).padStart(7)}${g.scene.toFixed(0).padStart(6)}${g.ocean.toFixed(0).padStart(7)}${g.post.toFixed(0).padStart(6)}${g.wakes.toFixed(0).padStart(6)}${r.allocMBs.toFixed(1).padStart(7)}${String(r.gcs).padStart(4)}`);
}
console.log(`total ${res.totalSec}s  preset ${res.preset} scale ${res.scale} dpr ${res.dpr}`);
await browser.close();
