// Usage: node art6-eval.mjs <url> <jsfile> [wait]
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const [url, js, wait = '4000'] = process.argv.slice(2);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--window-size=640,360'] });
const page = await browser.newPage(); await page.setViewport({ width: 640, height: 360 });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('[err]', m.text()); });
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
try { await page.waitForFunction('window.__ready === true', { timeout: 240000 }); } catch { console.log('no ready'); }
await new Promise((r) => setTimeout(r, +wait));
console.log(await page.evaluate(fs.readFileSync(js, 'utf8')));
await browser.close();
