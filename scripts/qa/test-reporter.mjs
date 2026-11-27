// Compact node:test reporter for local verification (Issue #83).
//
// Usage: node --experimental-strip-types --test --test-reporter=./scripts/qa/test-reporter.mjs tests/*.test.ts
//
// Output: one line per FAILED test (file, name, first error lines), then a
// summary with the slowest files and tests. Passing tests are not listed, so a
// failure is never buried under hundreds of ok-lines. Set TEST_REPORT_SLOW=<n>
// to change how many slow files/tests are shown (default 8) and
// TEST_REPORT_VERBOSE=1 to also echo every passing test.
//
// Timing notes: node:test runs each test file in its own process and runs
// files concurrently, so per-file durations OVERLAP. Do not sum them as wall
// clock; the "suite wall" figure is the real elapsed time.
import path from 'node:path';

const slowCount = Math.max(1, Number(process.env.TEST_REPORT_SLOW) || 8);
const verbose = process.env.TEST_REPORT_VERBOSE === '1';
const relative = file => (file ? path.relative(process.cwd(), file).replaceAll('\\', '/') : '(unknown file)');

export default async function* reporter(source) {
  const startedAt = Date.now();
  const files = new Map(); // file -> { ms, tests, failed }
  const tests = []; // leaf tests: { file, name, ms }
  const failures = [];
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let todo = 0;
  let diagnostics = [];

  for await (const event of source) {
    const { type, data } = event;
    if (type === 'test:diagnostic') {
      diagnostics.push(data.message);
      continue;
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    // Skip suite/file wrappers: they carry no assertion of their own.
    if (data.details?.type === 'suite') continue;
    const file = relative(data.file);
    const ms = data.details?.duration_ms ?? 0;
    const entry = files.get(file) ?? { ms: 0, tests: 0, failed: 0 };
    // Only top-level tests add to a file's busy time (nested subtests are
    // already inside their parent's duration).
    if (data.nesting === 0) entry.ms += ms;
    entry.tests += 1;
    files.set(file, entry);
    tests.push({ file, name: data.name, ms });
    if (type === 'test:pass') {
      if (data.skip !== undefined) skipped += 1;
      else if (data.todo !== undefined) todo += 1;
      else passed += 1;
      if (verbose) yield `ok   ${file} :: ${data.name} (${ms.toFixed(0)} ms)\n`;
    } else {
      failed += 1;
      entry.failed += 1;
      const error = data.details?.error;
      const cause = error?.cause ?? error;
      const text = String(cause?.stack ?? cause?.message ?? error ?? 'failed').split('\n').slice(0, 12).join('\n    ');
      failures.push({ file, name: data.name, text });
      yield `FAIL ${file} :: ${data.name}\n    ${text}\n`;
    }
  }

  const wall = (Date.now() - startedAt) / 1000;
  const fmt = ms => (ms / 1000).toFixed(2).padStart(7) + ' s';
  const top = (list, key) => [...list].sort((a, b) => b.ms - a.ms).slice(0, slowCount).map(key);
  let out = '\n';
  out += `tests ${passed + failed + skipped + todo}  pass ${passed}  fail ${failed}  skipped ${skipped}  todo ${todo}\n`;
  out += `files ${files.size}  suite wall ${wall.toFixed(1)} s (reporter-observed; files overlap)\n`;
  out += `\nslowest files (busy time, overlapping):\n`;
  out += top([...files].map(([file, v]) => ({ file, ms: v.ms })), v => `  ${fmt(v.ms)}  ${v.file}`).join('\n') + '\n';
  out += `\nslowest tests:\n`;
  out += top(tests, v => `  ${fmt(v.ms)}  ${v.file} :: ${v.name}`).join('\n') + '\n';
  if (failures.length > 0) {
    out += `\nFAILED (${failures.length}):\n`;
    for (const item of failures) out += `  ${item.file} :: ${item.name}\n`;
    const failedFiles = [...new Set(failures.map(f => f.file))];
    out += `\nre-run only the failing file(s):\n  node --experimental-strip-types --test ${failedFiles.join(' ')}\n`;
  }
  yield out;
}
