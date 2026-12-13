#!/usr/bin/env node
/**
 * M6 Package A: dependency licence inventory and third-party notices.
 *
 * Inventories the LOCKED npm graph (package-lock.json) and the LOCKED Cargo
 * graph (src-tauri/Cargo.lock via `cargo metadata --locked --offline`), splits
 * each into code that ships in the application ("runtime") and code that only
 * builds or tests it, evaluates every SPDX expression, and finds the licence
 * files each package ships. It is an engineering inventory. It is NOT a legal
 * opinion and never certifies clearance.
 *
 * Usage (from the repository root, Node 24):
 *   node scripts/m6/dependency-licenses.mjs audit
 *   node scripts/m6/dependency-licenses.mjs notices --out <file>
 *   node scripts/m6/dependency-licenses.mjs inventory --out <file.md>
 *
 * `audit` exits non-zero when a RUNTIME package has no licence expression, an
 * unrecognised licence, no permitted alternative, or no licence text anywhere
 * in its published files (so the notice obligation could not be met).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Licences accepted for the Windows binary with notice. Each still needs
// its copyright/licence text reproduced; none is copyleft on its own.
const PERMISSIVE = new Set([
  'MIT', 'MIT-0', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'Zlib',
  'Unicode-3.0', 'Unicode-DFS-2016', '0BSD', 'Unlicense', 'CC0-1.0', 'BSL-1.0'
]);
// File-level weak copyleft: allowed, but the source-availability condition is
// recorded as an obligation for the owner to review.
const WEAK_COPYLEFT = new Set(['MPL-2.0']);
// Non-code licences that are acceptable only on build/test-only packages.
const DEV_ONLY_OK = new Set(['CC-BY-4.0']);

const LICENSE_FILE = /^(licen[sc]e|copying|unlicense|notice|copyright)([-_. ].*)?$/i;

// ---------------------------------------------------------------- SPDX ----

/** Parses an SPDX expression (also the legacy `A/B` form meaning OR). */
export function parseSpdx(expression) {
  const tokens = expression
    .replace(/\//g, ' OR ')
    .replace(/\(/g, ' ( ').replace(/\)/g, ' ) ')
    .split(/\s+/).filter(Boolean);
  let i = 0;
  function atom() {
    const t = tokens[i++];
    if (t === '(') { const n = orExpr(); if (tokens[i++] !== ')') throw new Error('Unbalanced SPDX: ' + expression); return n; }
    if (!t || t === ')' || t === 'AND' || t === 'OR') throw new Error('Malformed SPDX: ' + expression);
    if (tokens[i] === 'WITH') { i += 2; }
    return { id: t.replace(/\+$/, '') };
  }
  function andExpr() {
    const parts = [atom()];
    while (tokens[i] === 'AND') { i++; parts.push(atom()); }
    return parts.length === 1 ? parts[0] : { and: parts };
  }
  function orExpr() {
    const parts = [andExpr()];
    while (tokens[i] === 'OR') { i++; parts.push(andExpr()); }
    return parts.length === 1 ? parts[0] : { or: parts };
  }
  const node = orExpr();
  if (i !== tokens.length) throw new Error('Trailing SPDX tokens: ' + expression);
  return node;
}

function rank(id) { return PERMISSIVE.has(id) ? 0 : WEAK_COPYLEFT.has(id) ? 1 : DEV_ONLY_OK.has(id) ? 2 : 9; }

/** Returns { ids: string[], worst: rank } for the least-restrictive way to satisfy the expression. */
function effective(node) {
  if (node.id) return { ids: [node.id], worst: rank(node.id) };
  if (node.and) {
    const parts = node.and.map(effective);
    return { ids: parts.flatMap(p => p.ids), worst: Math.max(...parts.map(p => p.worst)) };
  }
  const parts = node.or.map(effective);
  return parts.reduce((best, p) => (p.worst < best.worst || (p.worst === best.worst && p.ids.length < best.ids.length)) ? p : best);
}

// ------------------------------------------------------------- helpers ----

function readLicenseFiles(dir) {
  if (!dir || !existsSync(dir)) return [];
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && LICENSE_FILE.test(entry.name)) {
      const text = readFileSync(path.join(dir, entry.name), 'utf8').replace(/\r\n/g, '\n').trim();
      if (text.length > 20) files.push({ name: entry.name, text });
    }
  }
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

function sha(text) { return createHash('sha256').update(text).digest('hex'); }

// Licence texts for crates whose published package has none (see manifest.json).
function supplementalFor(ecosystem, name, version) {
  const dir = path.join(repoRoot, 'scripts', 'm6', 'supplemental-licenses');
  const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const entry = manifest.entries.find(e => e.ecosystem === ecosystem && e.name === name && e.version === version);
  if (!entry) return null;
  const text = readFileSync(path.join(dir, entry.file), 'utf8').replace(/\r\n/g, '\n').trim();
  return { files: [{ name: 'LICENSE (from upstream repository, not the published crate)', text }], source: entry.source };
}

// --------------------------------------------------------------- npm ------

export function collectNpm() {
  const lock = JSON.parse(readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'));
  const out = [];
  for (const [key, meta] of Object.entries(lock.packages)) {
    if (!key) continue;
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const dir = path.join(repoRoot, key);
    out.push({
      ecosystem: 'npm', name, version: meta.version,
      license: meta.license ?? null,
      runtime: !meta.dev && !meta.optional,
      repository: null,
      files: readLicenseFiles(dir),
      installed: existsSync(dir)
    });
  }
  return out;
}

// ------------------------------------------------------------- cargo ------

export const DEFAULT_CARGO_TARGET = 'x86_64-pc-windows-msvc';

export function collectCargo(target = DEFAULT_CARGO_TARGET) {
  const manifest = path.join(repoRoot, 'src-tauri', 'Cargo.toml');
  const run = spawnSync('cargo', ['metadata', '--locked', '--offline', '--format-version', '1',
    '--filter-platform', target, '--manifest-path', manifest],
  { encoding: 'utf8', maxBuffer: 1 << 28, cwd: repoRoot });
  if (run.status !== 0) throw new Error('cargo metadata failed: ' + run.stderr);
  const meta = JSON.parse(run.stdout);
  const byId = new Map(meta.packages.map(p => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map(n => [n.id, n]));
  const isProcMacro = p => p.targets.some(t => t.kind.includes('proc-macro'));
  // Code that is linked into the executable: the NORMAL-dependency closure of
  // the root for this target. Proc-macros run at build time and are not expanded.
  const runtime = new Set();
  const stack = [meta.resolve.root];
  while (stack.length) {
    const id = stack.pop();
    if (runtime.has(id)) continue;
    runtime.add(id);
    if (id !== meta.resolve.root && isProcMacro(byId.get(id))) continue;
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some(k => k.kind === null)) stack.push(dep.pkg);
    }
  }
  const out = [];
  for (const p of meta.packages) {
    if (p.id === meta.resolve.root) continue;
    const linked = runtime.has(p.id) && !isProcMacro(p);
    out.push({
      ecosystem: 'cargo', name: p.name, version: p.version,
      license: p.license ?? null,
      licenseFileField: p.license_file ?? null,
      runtime: linked,
      kind: linked ? 'linked' : isProcMacro(p) ? 'proc-macro' : 'build-only',
      repository: p.repository ?? null,
      files: readLicenseFiles(path.dirname(p.manifest_path)),
      installed: existsSync(p.manifest_path)
    });
    const last = out[out.length - 1];
    if (last.files.length === 0) {
      const extra = supplementalFor('cargo', p.name, p.version);
      if (extra) { last.files = extra.files; last.supplemental = extra.source; }
    }
  }
  return out;
}

// -------------------------------------------------------------- audit -----

export function evaluate(pkg) {
  const findings = [];
  let eff = null;
  if (!pkg.license) {
    findings.push({ level: pkg.runtime ? 'error' : 'warn', text: 'no SPDX licence expression' });
  } else {
    try {
      eff = effective(parseSpdx(pkg.license));
      if (eff.worst === 9) findings.push({ level: pkg.runtime ? 'error' : 'warn', text: 'licence not in the reviewed set: ' + eff.ids.join(', ') });
      else if (eff.worst === 2 && pkg.runtime) findings.push({ level: 'error', text: 'build/test-only licence on a runtime package: ' + eff.ids.join(', ') });
      else if (eff.worst === 1) findings.push({ level: 'info', text: 'weak copyleft (' + eff.ids.filter(i => WEAK_COPYLEFT.has(i)).join(', ') + '): source-availability and licence notice conditions apply' });
    } catch (error) {
      findings.push({ level: pkg.runtime ? 'error' : 'warn', text: error.message });
    }
  }
  if (pkg.supplemental) {
    findings.push({ level: 'info', text: 'published crate has no licence file; text supplied from ' + pkg.supplemental });
  }
  if (pkg.runtime && pkg.files.length === 0) {
    findings.push({ level: pkg.installed ? 'error' : 'error', text: pkg.installed ? 'no licence/notice file in the published package: the licence text cannot be reproduced from the package' : 'package is not installed locally; licence files not inspected' });
  }
  return { eff, findings };
}

export function inventory(target = DEFAULT_CARGO_TARGET) {
  const all = [...collectNpm(), ...collectCargo(target)];
  for (const pkg of all) Object.assign(pkg, evaluate(pkg));
  return all;
}

function summarize(all) {
  const byEco = {};
  for (const p of all) {
    const e = byEco[p.ecosystem] ??= { total: 0, runtime: 0, errors: 0, warnings: 0, infos: 0, licenses: {} };
    e.total++;
    if (p.runtime) {
      e.runtime++;
      const key = p.eff ? p.eff.ids.join(' + ') : '(none)';
      e.licenses[key] = (e.licenses[key] ?? 0) + 1;
    }
    for (const f of p.findings) {
      if (!p.runtime && f.level !== 'error') continue;
      if (f.level === 'error') e.errors++; else if (f.level === 'warn') e.warnings++; else e.infos++;
    }
  }
  return byEco;
}

// ------------------------------------------------------------ notices -----

const HEADER = `ORBITOGRAPHER - THIRD-PARTY NOTICES (public Beta)
==================================================

Orbitographer is an unofficial, independent exploration companion for Elite
Dangerous. It is not affiliated with or endorsed by Frontier Developments.
"Elite Dangerous" and related names are trademarks of Frontier Developments plc.

Original Orbitographer application code is under GNU GPLv3 only;
see the complete GPL terms included in PART 4 below. Third-party
rights and licences (including MPL-2.0) remain unchanged.

This file lists third-party material that is included in, or was adapted for,
this build, with the licence texts the licences require us to reproduce. It is
generated by scripts/m6/dependency-licenses.mjs from the locked dependency
graphs. It is an engineering notice, not legal advice or a clearance.
`;

// Source-specific licence notices; the curated THIRD-PARTY.md reproduces this block.
const ADAPTED_CODE_NOTICES = `1.4 TerjeRu/orrery — display scaling (MIT)
The parent-relative logarithmic display compression in src/domain/kepler.ts
(compressDistance and compressOffset) is adapted from TerjeRu/orrery,
shared/src/display-scale.js, revision 891ac46dcab1d24cb1339ef26c3f34321b9009b0.
Orbitographer substantially revised the original scaling and orbital code;
its near-orbit allowance is smooth, and display scaling is not physical
orbital motion. This credit covers the adapted code, not the ownership of
standard Keplerian mathematics.
Source: https://github.com/TerjeRu/orrery/blob/891ac46dcab1d24cb1339ef26c3f34321b9009b0/shared/src/display-scale.js

MIT License

Copyright (c) 2026 Terje

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

1.5 Three.js and Stephen Hill — fitted ACES tone mapping
Orbitographer adapts the ACESFilmicToneMapping fit and matrices from Three.js
(r181 source; locked package three@0.181.2) in src/rendering/blackHoleLens.ts,
src/rendering/stellarMaterial.ts, src/rendering/atmosphereToneMap.ts and
src/domain/photosphereShading.ts.
This keeps custom shaders and the CPU mirror consistent with the renderer.
Three.js references the matching fit in the LTC research repository.
Baking Lab credits Stephen Hill for developing and implementing the fit.
Preserve both upstream notices and the LTC paper reference.
Three.js source: https://github.com/mrdoob/three.js/blob/r181/src/renderers/shaders/ShaderChunk/tonemapping_pars_fragment.glsl.js
LTC source: https://github.com/selfshadow/ltc_code/blob/31e5e96b54f98f33098f8503003119ba2231a1c6/webgl/shaders/ltc/ltc_blit.fs
Authorship reference: https://github.com/TheRealMJP/BakingLab/blob/master/BakingLab/ACES.hlsl

The MIT License

Copyright © 2010-2025 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

Copyright (c) 2017, Eric Heitz, Jonathan Dupuy, Stephen Hill and David Neubelt.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

* If you use (or adapt) the source code in your own work, please include a
  reference to the paper:

  Real-Time Polygonal-Light Shading with Linearly Transformed Cosines.
  Eric Heitz, Jonathan Dupuy, Stephen Hill and David Neubelt.
  ACM Transactions on Graphics (Proceedings of ACM SIGGRAPH 2016) 35(4), 2016.
  Project page: https://eheitzresearch.wordpress.com/415-2/

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

1.6 Deterministic procedural algorithms and integer mixers
- Mulberry32: Tommy Ettinger (2017), public-domain dedication (CC0 1.0).
  src/domain/seededRandom.ts; the integer recurrence is retained.
  https://gist.github.com/tommyettinger/46a874533244883189143505d203312c
- Lowbias32: Chris Wellons, public-domain code; the final mixing operations
  appear in the CPU and GLSL implementations of galacticSky.ts.
  https://nullprogram.com/blog/2018/07/31/
  https://nullprogram.com/
- FNV-1a: Fowler, Noll and Vo; see the informational RFC 9923 (2026).
  src/domain/seededRandom.ts hashes UTF-16 code units, not standard octets.
  This is an algorithm reference, not a claim that RFC sample code was copied.
  https://www.rfc-editor.org/rfc/rfc9923.html
- SplitMix64: Guy L. Steele Jr., Doug Lea and Christine H. Flood (2014),
  and Sebastiano Vigna's 2015 public-domain reference implementation.
  src/domain/systemOrientation.ts uses BigInt arithmetic to preserve exact IDs.
  https://doi.org/10.1145/2714064.2660195
  https://prng.di.unimi.it/splitmix64.c
- Linear congruential generation: the recurrence described by Donald E. Knuth
  in The Art of Computer Programming, Vol. 2, section 3.2.1, is used in
  src/rendering/stellarFilaments.ts, src/rendering/backgroundStars.ts and
  src/domain/terrestrialSurface.ts.
  https://cs.stanford.edu/~knuth/taocp.html
- MurmurHash3: Austin Appleby, public-domain algorithm and reference code.
  Some constants in src/domain/terrestrialRecipe.ts and
  src/domain/terrestrialSurface.ts resemble its integer mixers; these are
  algorithm references, not claims of a copied complete implementation.
  https://github.com/aappleby/smhasher/blob/master/src/MurmurHash3.cpp
- xxHash32-style mixing: Yann Collet. The coordinate hashes in
  src/domain/planetaryRings.ts and src/domain/asteroidBelts.ts use recognizable
  xxHash32 constants and mixing operations, not a full xxHash implementation.
  The lattice hashes in src/domain/gasAppearance.ts, src/domain/stellarSurface.ts
  and src/rendering/gasGpuPrototype.ts multiply by two of the same xxHash32
  prime constants.
  Retain the upstream BSD 2-Clause notice conservatively.
  https://github.com/Cyan4973/xxHash/blob/v0.8.3/LICENSE

xxHash Library
Copyright (c) 2012-2021 Yann Collet
All rights reserved.

BSD 2-Clause License (https://www.opensource.org/licenses/bsd-license.php)

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice, this
  list of conditions and the following disclaimer in the documentation and/or
  other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

1.7 Inigo Quilez — GLSL value-noise hash (MIT)
The skyHash and youngHash helpers in src/rendering/blackHoleLens.ts and
src/rendering/youngStarEnvironment.ts reproduce the 3D value-noise hash from
Inigo Quilez's Shadertoy shader 4sfGzS, whose header carries the MIT licence
below (original header verified on 2026-12-07). The Godot sky shader demo
reproduces the same hash with a credit to Inigo Quilez. The surrounding
Orbitographer rendering systems were independently authored; this notice
covers the hash.
Source: https://www.shadertoy.com/view/4sfGzS
Also credited in: https://github.com/godotengine/godot-demo-projects/blob/master/3d/sky_shaders/sky_volumetric_clouds.gdshader

The MIT License
Copyright © 2013 Inigo Quilez
https://www.youtube.com/c/InigoQuilez
https://iquilezles.org/

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

function attributions() {
  const apache = readFileSync(path.join(repoRoot, 'licenses', 'Apache-2.0.txt'), 'utf8').replace(/\r\n/g, '\n').trim();
  return `
PART 1 - DATA, ASSETS AND ADAPTED LOGIC
---------------------------------------

1.1 EDAstro Nebulae Coordinates Catalogue
    The nebula catalogue bundled with the application is derived from the
    EDAstro Nebulae Coordinates Catalogue. Orbitographer's owner reports
    receiving direct permission from the owner of EDAstro to use and include
    the source CSV, with credit to EDAstro, CMDR Orvidius and CMDR Marx.
    The approved full derived JSON is included as an app resource in
    the public source repository and installer; the original CSV is private.

1.2 Planetary material textures
    The processed planetary composite maps and detail tiles were authored for
    Orbitographer from Quixel Megascans surfaces used under the Fab Standard
    License. Only processed, incorporated derivatives are included. Original
    scans, source archives and standalone texture packs are NOT included, and
    these textures must not be extracted and redistributed as a texture pack.

1.3 EDDiscovery / EliteDangerousCore (Apache License 2.0)
    The planetary reference-selection logic in the application is adapted from
    EDDiscovery/EliteDangerousCore (commit dbc884d0c9fb8c93d6eecdcd3098e526b88be403):
    BodyDefinitions.cs, copyright 2023-2025 EDDiscovery development team, and
    Planets.cs, copyright 2016-2023 EDDiscovery development team. The adaptation
    changes behaviour (see THIRD-PARTY.md in the public source repository). No EDDiscovery or Frontier artwork is included. The
    complete licence text follows.

${apache}

${ADAPTED_CODE_NOTICES}

1.8 EDGGG - confirmed Green Gas Giant catalogue data
    The confirmed Green Gas Giant catalogue bundled with the application is
    derived from the EDGGG catalogue (https://ed-ggg.github.io/edggg/) and used
    with the EDGGG maintainer's permission, with attribution to the site. Only
    catalogue data is included: no EDGGG photographs, artwork or source code.
`;
}

function renderGroup(title, pkgs) {
  // De-duplicate identical licence texts across packages.
  const groups = new Map();
  for (const pkg of pkgs) {
    const key = pkg.files.map(f => sha(f.text)).join('+');
    const entry = groups.get(key) ?? { packages: [], files: pkg.files };
    entry.packages.push(pkg);
    groups.set(key, entry);
  }
  let out = '\n' + title + '\n' + '-'.repeat(title.length) + '\n';
  let n = 0;
  for (const entry of [...groups.values()].sort((a, b) => a.packages[0].name.localeCompare(b.packages[0].name))) {
    n++;
    out += '\n[' + n + '] Applies to:\n';
    for (const p of entry.packages.sort((a, b) => a.name.localeCompare(b.name))) {
      out += '    ' + p.name + ' ' + p.version + '  (' + (p.license ?? 'no SPDX expression') + ')' + (p.repository ? '  ' + p.repository : '') + '\n';
    }
    for (const f of entry.files) out += '\n--- ' + f.name + ' ---\n' + f.text + '\n';
    if (!entry.files.length) out += '\n    (no licence file in the published package; see the SPDX identifier above)\n';
  }
  return out;
}

export function noticesText(all) {
  const runtime = all.filter(p => p.runtime);
  const cargo = runtime.filter(p => p.ecosystem === 'cargo');
  const npm = runtime.filter(p => p.ecosystem === 'npm');
  let out = HEADER + attributions();
  out += '\nPART 2 - FRONTEND (npm) PACKAGES BUNDLED INTO THE USER INTERFACE\n' +
         '------------------------------------------------------------------\n';
  out += renderGroup('npm runtime packages (' + npm.length + ')', npm);
  out += '\n\nPART 3 - NATIVE (Rust/Cargo) CRATES LINKED INTO THE EXECUTABLE\n' +
         '------------------------------------------------------------------\n';
  out += 'SQLite (via the bundled libsqlite3-sys amalgamation) is in the public domain.\n';
  // MPL-2.0 section 3.2 requires notice of how recipients can obtain the exact
  // covered source. The published .crate archive is the corresponding source
  // form of each unmodified locked dependency, not Orbitographer-owned code.
  const mplCrates = cargo.filter(p => /(^|\W)MPL-2\.0(\W|$)/.test(p.license ?? ''));
  if (mplCrates.length) {
    out += 'MPL-2.0 covered-source access (unmodified upstream dependency crates):\n';
    out += 'These files are under MPL-2.0; the recipient retains every right under\n';
    out += 'that licence. Obtain the corresponding exact-version source archives:\n';
    for (const p of mplCrates.sort((a, b) => a.name.localeCompare(b.name))) {
      out += '  ' + p.name + ' ' + p.version + ': https://static.crates.io/crates/' +
        p.name + '/' + p.name + '-' + p.version + '.crate\n';
    }
    out += 'MPL 2.0 licence: https://www.mozilla.org/en-US/MPL/2.0/\n';
  }
  out += renderGroup('Cargo runtime crates (' + cargo.length + ')', cargo);
  const installerNotice = path.join(repoRoot, 'src-tauri', 'installer', 'TAURI-TEMPLATE-LICENSE.txt');
  if (existsSync(installerNotice)) {
    out += '\n\nTAURI NSIS INSTALLER TEMPLATE (Tauri CLI 2.12.4, MIT)\n\n' +
      readFileSync(installerNotice, 'utf8').trim() + '\n';
  }
  return out.replace(/\n{4,}/g, '\n\n\n') + '\n\nPART 4 - ORBITOGRAPHER GNU GPLv3-ONLY APPLICATION LICENSE\n' + readFileSync(path.join(repoRoot, 'LICENSE'), 'utf8');
}

// ----------------------------------------------------------- markdown -----

export function inventoryMarkdown(all, target = DEFAULT_CARGO_TARGET) {
  const s = summarize(all);
  const lines = [];
  const isDefaultWin = target === DEFAULT_CARGO_TARGET;
  const targetLabel = isDefaultWin ? 'Windows MSVC target' : `\`${target}\` target`;
  const targetFlag = isDefaultWin ? '' : ` --target ${target}`;
  lines.push('# Dependency licence inventory (M6 Package A)');
  lines.push('');
  lines.push(`Generated by \`node scripts/m6/dependency-licenses.mjs inventory${targetFlag} --out docs/third-party/dependency-licenses-m6.md\` from \`package-lock.json\` and \`src-tauri/Cargo.lock\` (\`cargo metadata --locked --offline --filter-platform ${target}\`). **This is an engineering inventory, not a legal opinion or a clearance.** Regenerate it when either lockfile changes.`);
  lines.push('');
  lines.push(`"Runtime" means code that ships in the application: the npm packages bundled into the UI (non-dev, non-optional) and the Cargo normal-dependency closure for the ${targetLabel}, excluding proc-macro crates (which run at build time only). Build-only and test-only packages are listed in counts but do not ship.`);
  lines.push('');
  lines.push('| Ecosystem | Locked packages | Runtime (ships) | Runtime errors | Runtime weak-copyleft |');
  lines.push('|---|---:|---:|---:|---:|');
  for (const [eco, e] of Object.entries(s)) {
    const weak = all.filter(p => p.ecosystem === eco && p.runtime && p.findings.some(f => f.level === 'info')).length;
    lines.push('| ' + eco + ' | ' + e.total + ' | ' + e.runtime + ' | ' + e.errors + ' | ' + weak + ' |');
  }
  lines.push('');
  for (const eco of ['npm', 'cargo']) {
    lines.push('## ' + eco + ' runtime licences (effective, after choosing the least restrictive `OR` option)');
    lines.push('');
    lines.push('| Effective licence(s) | Runtime packages |');
    lines.push('|---|---:|');
    for (const [k, v] of Object.entries(s[eco].licenses).sort((a, b) => b[1] - a[1])) lines.push('| ' + k + ' | ' + v + ' |');
    lines.push('');
  }
  const weak = all.filter(p => p.runtime && p.findings.some(f => f.level === 'info'));
  lines.push('## Packages needing owner or legal review (runtime)');
  lines.push('');
  if (!weak.length) lines.push('None.');
  for (const p of weak) lines.push('- `' + p.ecosystem + ':' + p.name + ' ' + p.version + '` (' + p.license + '): ' + p.findings.filter(f => f.level === 'info').map(f => f.text).join('; '));
  lines.push('');
  const noFile = all.filter(p => p.runtime && (p.files.length === 0 || p.supplemental));
  lines.push('## Runtime packages without a licence file in the published package');
  lines.push('');
  if (!noFile.length) lines.push('None. Every runtime package ships a licence or notice file that the generated notices reproduce.');
  else lines.push('The text below was taken from the upstream source recorded in `scripts/m6/supplemental-licenses/manifest.json` and is reproduced in the generated notices. Confirm these before any public release.');
  lines.push('');
  for (const p of noFile) lines.push('- `' + p.ecosystem + ':' + p.name + ' ' + p.version + '` (' + p.license + ')' + (p.supplemental ? ': ' + p.supplemental : ': NO TEXT AVAILABLE'));
  lines.push('');
  const unusual = all.filter(p => p.runtime).filter(p => p.eff && p.eff.worst !== 0 && p.eff.worst !== 1);
  lines.push('## Runtime packages outside the reviewed permissive/weak-copyleft set');
  lines.push('');
  if (!unusual.length) lines.push('None.');
  for (const p of unusual) lines.push('- `' + p.ecosystem + ':' + p.name + ' ' + p.version + '` (' + p.license + ')');
  lines.push('');
  lines.push('## Runtime package list');
  lines.push('');
  lines.push('| Package | Version | Licence expression | Effective | Licence files |');
  lines.push('|---|---|---|---|---:|');
  for (const p of all.filter(x => x.runtime).sort((a, b) => (a.ecosystem + a.name).localeCompare(b.ecosystem + b.name))) {
    lines.push('| ' + p.ecosystem + ':' + p.name + ' | ' + p.version + ' | ' + (p.license ?? '-') + ' | ' + (p.eff ? p.eff.ids.join(' + ') : '-') + ' | ' + p.files.length + ' |');
  }
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------- CLI -----

function main() {
  const [command, ...rest] = process.argv.slice(2);
  let out = null;
  let target = DEFAULT_CARGO_TARGET;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--out' && rest[i + 1]) out = path.resolve(rest[++i]);
    else if (rest[i] === '--target' && rest[i + 1]) target = rest[++i];
    else throw new Error('Unknown argument: ' + rest[i]);
  }
  const all = inventory(target);
  if (command === 'notices') {
    if (!out) throw new Error('--out <file> required');
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, noticesText(all), 'utf8');
    const text = noticesText(all);
    console.log('Notices written: ' + out + ' (' + Buffer.byteLength(text) + ' bytes, ' + all.filter(p => p.runtime).length + ' runtime packages)');
  } else if (command === 'inventory') {
    if (!out) throw new Error('--out <file.md> required');
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, inventoryMarkdown(all, target), 'utf8');
    console.log('Inventory written: ' + out);
  } else if (command === 'audit') {
    const s = summarize(all);
    for (const [eco, e] of Object.entries(s)) {
      console.log(eco + ': ' + e.total + ' locked, ' + e.runtime + ' runtime, ' + e.errors + ' runtime error(s)');
    }
    const errors = all.filter(p => p.runtime && p.findings.some(f => f.level === 'error'));
    for (const p of errors) console.error('ERROR ' + p.ecosystem + ':' + p.name + '@' + p.version + ': ' + p.findings.filter(f => f.level === 'error').map(f => f.text).join('; '));
    for (const p of all.filter(x => x.runtime && x.findings.some(f => f.level === 'info'))) {
      console.log('REVIEW ' + p.ecosystem + ':' + p.name + '@' + p.version + ' (' + p.license + '): ' + p.findings.filter(f => f.level === 'info').map(f => f.text).join('; '));
    }
    if (errors.length) { console.error('Dependency licence audit FAILED'); process.exitCode = 1; }
    else console.log('Dependency licence audit PASS (inventory only; no legal clearance is implied).');
  } else {
    throw new Error('Usage: dependency-licenses.mjs audit | notices --out <file> | inventory --out <file.md> [--target <triple>]');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try { main(); } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
