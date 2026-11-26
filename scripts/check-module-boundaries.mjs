#!/usr/bin/env node
// Orbitographer module-boundary and import-cycle guard (M5 Package F).
// Zero dependencies; runs as part of `npm run check` (`npm run check:boundaries`).
//
// Layers (src/):
//   domain/     Pure astronomy, data and appearance logic. No packages, no
//               other layer. Runs in Node tests and Web Workers unchanged.
//   data/       Lazily loaded runtime data + its worker client. Imports domain.
//   services/   Tauri command wrappers (the only invoke() caller). Imports domain.
//   rendering/  Three.js scene, materials, GPU lifecycle, bake workers.
//               Imports domain. React only for the two viewer components.
//   ui/         React application shell and panels. May import every layer.
//   main.tsx    Entry point (ui only).
// Additional rules:
//   - *.worker.ts files must not reach three, react or @tauri-apps
//     transitively (worker bundles stay DOM-free and small).
//   - No runtime import cycles anywhere under src/ (type-only imports ignored).
// See CONTRIBUTING.md ("Module boundaries") before changing these rules.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? 'src');
const rel = file => relative(root, file).replace(/\\/g, '/');
const layerOf = file => { const r = rel(file); return r.includes('/') ? r.split('/')[0] : r; };

/** Which src layers and which packages each layer may import (runtime or type). */
const RULES = {
  domain: { layers: ['domain'], packages: [] },
  data: { layers: ['data', 'domain'], packages: [] },
  services: { layers: ['services', 'domain'], packages: ['@tauri-apps/api/core'] },
  rendering: { layers: ['rendering', 'domain'], packages: ['three', 'three/addons/', 'react'] },
  ui: { layers: ['ui', 'rendering', 'domain', 'data', 'services', 'appVersion.ts'], packages: ['react', 'react-dom'] },
  'main.tsx': { layers: ['ui'], packages: ['react', 'react-dom', 'react-dom/client'] },
  'appVersion.ts': { layers: [], packages: [] }
};
/** Narrow, documented exceptions: file -> extra packages. */
const PACKAGE_EXCEPTIONS = {
  // The catalog service owns the Activity bridge and native setup window close.
  'services/catalog.ts': ['@tauri-apps/api/event', '@tauri-apps/api/window'],
  // Pauses rendering while the native window is minimised (window state only;
  // no commands). Kept in rendering because the render loop owns visibility.
  'rendering/renderVisibility.ts': ['@tauri-apps/api/core', '@tauri-apps/api/window']
};
const WORKER_FORBIDDEN = /^(three|react|react-dom|@tauri-apps)(\/|$)/;

const files = [];
const walk = dir => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) files.push(path);
  }
};
walk(root);

const IMPORT = /(?:^|[\n;])\s*(import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|new\s+URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url/g;
const resolveLocal = (from, spec) => {
  let target = resolve(dirname(from), spec.split('?')[0]);
  if (!existsSync(target) || statSync(target).isDirectory()) {
    for (const ext of ['.ts', '.tsx', '/index.ts']) if (existsSync(target + ext)) { target += ext; break; }
  }
  return target;
};

const problems = [];
const runtimeEdges = new Map();
const packagesOf = new Map();
for (const file of files) {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
  const layer = layerOf(file);
  const rule = RULES[layer];
  if (!rule) { problems.push(`${rel(file)}: file outside the known layers (${Object.keys(RULES).join(', ')})`); continue; }
  const edges = new Set(); const packages = new Set();
  for (const m of text.matchAll(IMPORT)) {
    const spec = m[3] ?? m[4] ?? m[5];
    const typeOnly = !!m[2];
    if (spec.startsWith('.')) {
      const target = resolveLocal(file, spec);
      if (!target.startsWith(root)) {
        // The only file read from outside src/: the app version from package.json.
        if (!(rel(file) === 'appVersion.ts' && target === resolve(root, '..', 'package.json'))) problems.push(`${rel(file)}: imports outside src/: ${spec}`);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(target)) continue; // JSON data, CSS, assets
      const to = layerOf(target);
      if (!rule.layers.includes(to)) problems.push(`${rel(file)}: ${layer} must not import ${to} (${spec})`);
      if (!typeOnly) edges.add(target);
    } else {
      const allowed = [...rule.packages, ...(PACKAGE_EXCEPTIONS[rel(file)] ?? [])];
      if (!allowed.some(p => spec === p || (p.endsWith('/') && spec.startsWith(p)))) {
        problems.push(`${rel(file)}: ${layer} must not import package '${spec}'`);
      }
      if (!typeOnly) packages.add(spec);
    }
  }
  runtimeEdges.set(file, edges);
  packagesOf.set(file, packages);
}

// Workers: no forbidden package anywhere in the transitive runtime closure.
for (const worker of files.filter(f => f.endsWith('.worker.ts'))) {
  const seen = new Set(); const stack = [worker];
  while (stack.length) {
    const f = stack.pop(); if (seen.has(f)) continue; seen.add(f);
    for (const p of packagesOf.get(f) ?? []) if (WORKER_FORBIDDEN.test(p)) problems.push(`${rel(worker)}: worker reaches '${p}' via ${rel(f)}`);
    for (const next of runtimeEdges.get(f) ?? []) stack.push(next);
  }
}

// Runtime import cycles (Tarjan's strongly connected components).
let counter = 0; const index = new Map(), low = new Map(), stack = [], onStack = new Set();
const connect = v => {
  index.set(v, counter); low.set(v, counter++); stack.push(v); onStack.add(v);
  for (const w of runtimeEdges.get(v) ?? []) {
    if (!index.has(w)) { connect(w); low.set(v, Math.min(low.get(v), low.get(w))); }
    else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
  }
  if (low.get(v) === index.get(v)) {
    const component = []; let w;
    do { w = stack.pop(); onStack.delete(w); component.push(rel(w)); } while (w !== v);
    if (component.length > 1) problems.push(`import cycle: ${component.sort().join(' <-> ')}`);
  }
};
for (const file of files) if (!index.has(file)) connect(file);

if (problems.length) {
  console.error(`Module boundaries FAIL (${problems.length}):`);
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log(`Module boundaries PASS: ${files.length} files, layers ${Object.keys(RULES).join(' / ')}, no runtime import cycles, workers DOM-free.`);
