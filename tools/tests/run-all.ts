/** Runs every headless test: `npx tsx tools/tests/run-all.ts`. */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const tests = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.startsWith('_') && f !== 'run-all.ts');
let failed = 0;
for (const t of tests) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['--import', 'tsx', path.join(dir, t)], { stdio: 'inherit' });
  console.log(`--- ${t}: ${r.status === 0 ? 'PASS' : 'FAIL'} (${((Date.now() - t0) / 1000).toFixed(1)} s)\n`);
  if (r.status !== 0) failed++;
}
console.log(failed ? `${failed} test file(s) failed` : `all ${tests.length} test files passed`);
process.exit(failed ? 1 : 0);
