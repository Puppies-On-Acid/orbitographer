#!/usr/bin/env node
/**
 * Curated public documentation link/visibility check. No network, no writes.
 * Run against a newly staged public checkout.
 */
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const failures = [];
const docs = [];
function walk(dir) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, e.name);
    if (lstatSync(file).isSymbolicLink()) {
      failures.push({ file: path.relative(root, file), issue: 'symlink' });
    } else if (e.isDirectory()) {
      walk(file);
    } else if (e.isFile() && e.name.endsWith('.md')) {
      docs.push(file);
    }
  }
}
walk(path.join(root, 'docs'));
for (const file of ['README.md', 'CONTRIBUTING.md', 'SECURITY.md']) {
  const full = path.join(root, file);
  if (existsSync(full)) docs.push(full);
}
for (const filename of docs) {
  const rel = path.relative(root, filename).split(path.sep).join('/');
  const text = readFileSync(filename, 'utf8');
  if (/Puppies-On-Acid\/orbitographer-dev|[A-Za-z]:\\Projects\\Orbitographer|docs\/reference\//i.test(text)) {
    failures.push({ file: rel, issue: 'private development source reference' });
  }
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const match of line.matchAll(/\]\(([^)\s]+)(?:\s+["'][^)]*["'])?\)/g)) {
      const href = match[1];
      if (/^(?:https?:|mailto:|#|data:)/i.test(href)) continue;
      const dest = href.split('#')[0].split('?')[0];
      if (!dest) continue;
      const target = path.resolve(path.dirname(filename), decodeURIComponent(dest));
      const relativeToRoot = path.relative(root, target);
      if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
        failures.push({ file: rel, line: i+1, issue: 'relative link escapes public checkout' });
      } else if (!existsSync(target)) {
        failures.push({ file: rel, line: i+1, issue: 'broken local link', target: relativeToRoot.replaceAll('\\','/') });
      }
    }
  });
}
if (failures.length) {
  console.error(JSON.stringify({ status: 'FAIL', scannedDocuments: docs.length, failures }, null, 2));
  process.exitCode = 1;
} else {
  console.log('Public documentation checks PASS: ' + docs.length + ' Markdown files; all local links resolve and no private development links found.');
}
