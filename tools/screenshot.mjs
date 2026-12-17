// Usage: node tools/screenshot.mjs <url> <out.png> [width] [height] [waitMs]
// Renders a page in headless Chrome (SwiftShader WebGL) and saves a PNG. Prints console errors.
import puppeteer from 'puppeteer-core';
const [url, out = 'shots/shot.png', w = '1280', h = '720', wait = '2500'] = process.argv.slice(2);
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', `--window-size=${w},${h}`],
});
const page = await browser.newPage();
await page.setViewport({ width: +w, height: +h });
const errs = [];
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errs.push(`[pageerror] ${e.message}`));
page.on('response', (r) => { if (r.status() >= 400) errs.push(`[http ${r.status()}] ${r.url()}`); });
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
try { await page.waitForFunction('window.__ready === true', { timeout: 240000 }); } catch { errs.push('[shot] __ready never set'); }
await new Promise((r) => setTimeout(r, +wait));
await page.screenshot({ path: out, timeout: 180000 });
console.log(`saved ${out}`); if (errs.length) console.log(errs.slice(0, 30).join('\n'));
await browser.close();
