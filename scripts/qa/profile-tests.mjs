// Per-file wall-clock profiler for the frontend suite (Issue #83).
//
// Usage: node scripts/qa/profile-tests.mjs [--jobs <n>] [--top <n>] [files...]
//
// Runs every tests/*.test.ts (or the given files) as its own `node --test`
// process, at most <n> at once (default 4), and prints each file's wall time
// including process start and module loading, which the in-process test
// reporter cannot see. With --jobs 1 the numbers are an uncontended per-file
// cost; with higher values files overlap and slow each other down. Exit status
// is non-zero if any file fails. This is a diagnostic: `npm test` is the gate.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  const [, value] = args.splice(at, 2);
  return Number(value) || fallback;
};
const jobs = option('--jobs', 4);
const top = option('--top', 15);
const files = args.length > 0 ? args : readdirSync('tests').filter(f => f.endsWith('.test.ts')).sort().map(f => 'tests/' + f);

const results = [];
let next = 0;
const started = performance.now();

function runOne(file) {
  return new Promise(resolve => {
    const t0 = performance.now();
    const child = spawn(process.execPath, ['--experimental-strip-types', '--test', '--test-reporter=dot', file], {
      stdio: ['ignore', 'ignore', 'ignore']
    });
    child.on('exit', code => {
      results.push({ file, ms: performance.now() - t0, code });
      resolve();
    });
  });
}
async function worker() {
  while (next < files.length) await runOne(files[next++]);
}
await Promise.all(Array.from({ length: Math.min(jobs, files.length) }, worker));

const wall = (performance.now() - started) / 1000;
const total = results.reduce((sum, r) => sum + r.ms, 0) / 1000;
console.log(`files ${files.length}  jobs ${jobs}  wall ${wall.toFixed(1)} s  sum of file times ${total.toFixed(1)} s`);
for (const r of results.sort((a, b) => b.ms - a.ms).slice(0, top)) {
  console.log(`${(r.ms / 1000).toFixed(2).padStart(7)} s  ${r.code === 0 ? 'ok  ' : 'FAIL'}  ${path.posix.normalize(r.file)}`);
}
if (results.some(r => r.code !== 0)) process.exitCode = 1;
