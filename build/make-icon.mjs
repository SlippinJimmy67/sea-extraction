// Generates build/icon.png (512) + build/icon.ico (16..256, PNG-compressed entries)
// from an inline SVG emblem: an off-white anchor riding a wake curve on deep teal.
// Run: node build/make-icon.mjs
import sharp from 'sharp';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const bone = '#EDE6D6';
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <radialGradient id="bg" cx="0.38" cy="0.3" r="0.85">
      <stop offset="0" stop-color="#1F5E63"/>
      <stop offset="0.65" stop-color="#123F45"/>
      <stop offset="1" stop-color="#0A2A30"/>
    </radialGradient>
  </defs>
  <rect x="16" y="16" width="480" height="480" rx="104" fill="url(#bg)"/>
  <rect x="16" y="16" width="480" height="480" rx="104" fill="none" stroke="#0A2227" stroke-width="6"/>
  <rect x="34" y="34" width="444" height="444" rx="88" fill="none" stroke="${bone}" stroke-opacity="0.16" stroke-width="3"/>
  <g fill="none" stroke="${bone}" stroke-linecap="round" stroke-linejoin="round">
    <!-- ring + shank + stock -->
    <circle cx="256" cy="112" r="26" stroke-width="18"/>
    <line x1="256" y1="138" x2="256" y2="372" stroke-width="22"/>
    <line x1="194" y1="176" x2="318" y2="176" stroke-width="20"/>
    <!-- arms -->
    <path d="M140 292 C150 352 196 384 256 386 C316 384 362 352 372 292" stroke-width="22"/>
  </g>
  <g fill="${bone}">
    <!-- flukes -->
    <path d="M124 300 L140 262 L164 304 Z"/>
    <path d="M388 300 L372 262 L348 304 Z"/>
  </g>
  <!-- wake lines -->
  <g fill="none" stroke="${bone}" stroke-linecap="round">
    <path d="M84 430 C150 408 196 408 256 424 C316 440 362 440 428 418" stroke-width="12" stroke-opacity="0.9"/>
    <path d="M128 462 C176 448 212 448 256 458 C300 468 336 468 384 454" stroke-width="7" stroke-opacity="0.45"/>
  </g>
</svg>`;

const png512 = await sharp(Buffer.from(svg)).resize(512, 512).png().toBuffer();
writeFileSync(path.join(here, 'icon.png'), png512);
writeFileSync(path.join(here, 'icon.svg'), svg);

const sizes = [16, 24, 32, 48, 64, 128, 256];
const imgs = await Promise.all(sizes.map((s) => sharp(Buffer.from(svg), { density: Math.max(72, s * 0.75) }).resize(s, s).png().toBuffer()));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
const dir = Buffer.alloc(16 * sizes.length);
let offset = 6 + dir.length;
sizes.forEach((s, i) => {
  const o = i * 16;
  dir.writeUInt8(s >= 256 ? 0 : s, o); dir.writeUInt8(s >= 256 ? 0 : s, o + 1);
  dir.writeUInt8(0, o + 2); dir.writeUInt8(0, o + 3);
  dir.writeUInt16LE(1, o + 4); dir.writeUInt16LE(32, o + 6);
  dir.writeUInt32LE(imgs[i].length, o + 8); dir.writeUInt32LE(offset, o + 12);
  offset += imgs[i].length;
});
writeFileSync(path.join(here, 'icon.ico'), Buffer.concat([header, dir, ...imgs]));
console.log('wrote build/icon.png, build/icon.ico, build/icon.svg');
