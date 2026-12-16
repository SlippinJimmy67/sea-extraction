// Copies the shared Poly Haven PBR texture set (CC0) into client/public/assets/textures at game resolution.
// Usage: node tools/assets/build-textures.mjs <polyhavenTexDir> <outDir>
import sharp from 'sharp';
import path from 'node:path';
import fs from 'node:fs';
export const TEXTURES = ['weathered_planks', 'weathered_brown_planks', 'blue_painted_planks', 'distressed_painted_planks', 'dark_planks',
  'rough_wood', 'rusty_metal_02', 'rusty_painted_metal', 'rust_coarse_01', 'rusty_metal_sheet', 'rusty_corrugated_iron', 'corrugated_iron_02',
  'metal_plate', 'metal_grate_rusty', 'green_metal_rust', 'blue_metal_plate', 'hessian_230', 'castle_wall_slates', 'old_stone_wall',
  'white_rough_plaster', 'fabric_leather_02'];
const [src, out] = process.argv.slice(2);
if (src) {
  fs.mkdirSync(out, { recursive: true });
  for (const t of TEXTURES) {
    for (const [m, size, q] of [['diff', 1024, 82], ['nor_gl', 512, 88], ['arm', 512, 80]]) {
      const o = path.join(out, `${t}_${m === 'nor_gl' ? 'nor' : m}.jpg`);
      await sharp(path.join(src, `${t}_${m}_1k.jpg`)).resize(size, size).jpeg({ quality: q, mozjpeg: true }).toFile(o);
    }
  }
  console.log('textures done');
}
