/** Tiny test helpers (no framework). Run tests with `npx tsx tools/tests/<name>.ts` or `npx tsx tools/tests/run-all.ts`. */
export let failures = 0;
export function check(cond: boolean, msg: string): void {
  if (cond) console.log(`  ok   ${msg}`);
  else { failures++; console.log(`  FAIL ${msg}`); }
}
export function finish(name: string): void {
  if (failures) { console.log(`${name}: ${failures} failure(s)`); process.exitCode = 1; }
  else console.log(`${name}: all passed`);
}
