#!/usr/bin/env node
// Orbitographer cross-platform filename, casing and path validation gate (Issue #166).
// Zero dependencies; invoked by `npm run check` (`npm run check:paths`), `check:all` and `check:quick`.
//
// Why this exists:
//   Typical Windows filesystems are case-insensitive while Linux filesystems are case-sensitive.
//   This gate detects case-insensitive path collisions and exact-case reference mismatches on BOTH
//   Windows and Linux by reading exact directory entries (`readdirSync`) rather than trusting
//   case-insensitive `existsSync`.
//
// Static coverage:
//   1. Tracked paths:
//      - In a Git checkout (`.git` present): enumerates via `git -c core.quotepath=off ls-files -z`
//        and FAILS CLOSED if Git-index enumeration errors (never silently falls back to filesystem
//        scanning, which would mask Git-index vs disk casing drift on Windows).
//      - In non-Git trees (synthetic test fixtures or `git archive` source exports without `.git`):
//        falls back to a documented filesystem walk (`source: 'fs'`).
//      - Checks case-insensitive collisions across files and directory prefixes, Git-index vs disk
//        exact spelling drift, and cross-platform path hygiene (no backslashes, reserved Windows
//        device names, trailing dot/space, or forbidden filename characters).
//   2. Exact-case static source & resource references (no backslash separators):
//      - JS/TS/TSX/MJS/MTS (`src/`, `tests/`, `scripts/`, `vite.config.ts`): static `import`/`export`,
//        dynamic `import(...)`, and `new URL(..., import.meta.url)` relative and Vite root-relative
//        (`/...`) specifiers, stripping query strings (`?...`) and fragments (`#...`), AND verifying
//        exact directory casing for static directory URLs ending in `/`;
//      - root-relative static runtime asset literals in `src/` (`/textures/...` and recognizable
//        non-texture runtime assets such as `.svg`, `.png`, `.webp`, `.json`, `.glsl`, `.wasm`,
//        `.woff2`, `.css`, `.html`, etc., with optional `?query` and `#fragment`), resolved against
//        `public/` or repo root (and the local M3 archive directory when present);
//      - M3 runtime manifests (`public/textures/` and the local M3 archive when present);
//      - `index.html` local `src`/`href` attributes (supporting `?query` and `#fragment`);
//      - `src/**/*.css` local `url(...)` and `@import` paths (supporting `?query` and `#fragment`);
//      - Rust (`src-tauri/src/**/*.rs`, `src-tauri/build.rs`): `mod`, `#[path = "..."]`,
//        `include_str!(...)`, and `include_bytes!(...)` (standard and `r#"..."#` raw strings);
//      - `src-tauri/Cargo.toml` (`license-file`) and `src-tauri/tauri*.conf.json` (`version`, icons).
//
// Documented lightweight-lexer and static-analysis limitations (require build + Linux runtime QA):
//   - Uses a zero-dependency lexical scanner (comments, quoted strings, template literals, and
//     regex literals after expression-leading tokens) rather than a full TypeScript/Rust AST parser;
//     unusual contextual `/` or JSX/TS grammar ambiguities outside standard statements are not parsed.
//   - Does not statically resolve arbitrary runtime-computed paths (e.g., `root + row.filename` from
//     fetched manifests, `import.meta.glob(...)` wildcards, `path.join(...)` with variables, Vite
//     custom alias plugins, or Rust macro-generated `mod`/`include_*!` paths).
//   - Skips `scripts/m7/public-tests/` (staged into `tests/` of the curated public repository) and
//     git-ignored `.local/` QA artifact paths.
//   - Allows `existsSync(new URL(...))` negative-existence assertions in `tests/` when the target is
//     genuinely absent in every case (still fails if a wrong-case match exists on disk).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RESERVED_WIN_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const FORBIDDEN_CHARS = /[<>:"|?*\x00-\x1f\\]/;
const TS_JS_EXTS = ['.ts', '.tsx', '.mts', '.mjs', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js'];
const STATIC_ASSET_EXT_RE = /\.(?:svg|png|jpe?g|webp|ktx2|gif|ico|json|glsl|vert|frag|wgsl|wasm|woff2?|ttf|otf|css|html|mp3|ogg|wav)$/i;
const BACKSLASH_WEB_ASSET_RE = /(?:^|[\\/])(?:textures|assets|icons|shaders|fonts|audio)\\/i;
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'target', '.local', '.vite', '__pycache__', 'coverage']);
const SKIP_SCAN_PREFIXES = ['scripts/m7/public-tests/'];
const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'case', 'throw', 'in', 'of', 'typeof', 'void', 'delete', 'new', 'yield', 'await', 'else', 'do'
]);

/** Cache exact directory entries per absolute directory so lookups are fast and exact-case. */
function createExactFs(rootDir) {
  const dirCache = new Map();
  const listDir = (dir) => {
    let map = dirCache.get(dir);
    if (map !== undefined) return map;
    try {
      const entries = readdirSync(dir);
      const exact = new Set(entries);
      const lower = new Map();
      for (const name of entries) {
        const key = name.toLowerCase();
        if (!lower.has(key)) lower.set(key, []);
        lower.get(key).push(name);
      }
      map = { exact, lower };
    } catch {
      map = null;
    }
    dirCache.set(dir, map);
    return map;
  };

  /**
   * Check a root-relative POSIX path component-by-component against exact directory entries.
   * Returns:
   *   { status: 'ok', path }                 — every component matches exact case on disk
   *   { status: 'case-mismatch', actual }    — exists on disk with different casing
   *   { status: 'missing' }                  — does not exist in any case
   */
  const checkRelPath = (relPosix) => {
    const clean = relPosix.replace(/^\/+/, '').replace(/\/+$/, '');
    if (!clean) return { status: 'ok', path: '' };
    const parts = clean.split('/');
    let cur = rootDir;
    const actualParts = [];
    let mismatch = false;
    for (const part of parts) {
      if (part === '' || part === '.') continue;
      if (part === '..') return { status: 'outside' };
      const listing = listDir(cur);
      if (!listing) return { status: 'missing' };
      if (listing.exact.has(part)) {
        actualParts.push(part);
        cur = path.join(cur, part);
      } else {
        const ci = listing.lower.get(part.toLowerCase());
        if (ci && ci.length > 0) {
          mismatch = true;
          actualParts.push(ci[0]);
          cur = path.join(cur, ci[0]);
        } else {
          return { status: 'missing' };
        }
      }
    }
    if (mismatch) return { status: 'case-mismatch', actual: actualParts.join('/') };
    return { status: 'ok', path: actualParts.join('/') };
  };

  const isDirExact = (relPosix) => {
    const res = checkRelPath(relPosix);
    if (res.status !== 'ok') return false;
    try { return statSync(res.path ? path.join(rootDir, ...res.path.split('/')) : rootDir).isDirectory(); }
    catch { return false; }
  };

  const isFileExact = (relPosix) => {
    const res = checkRelPath(relPosix);
    if (res.status !== 'ok') return false;
    try { return statSync(path.join(rootDir, ...res.path.split('/'))).isFile(); }
    catch { return false; }
  };

  return { checkRelPath, isDirExact, isFileExact };
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walkFilesystemPaths(rootDir) {
  const paths = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else if (entry.isFile() || entry.isSymbolicLink()) paths.push(rel);
    }
  };
  walk(rootDir, '');
  return paths;
}

function listTrackedPaths(rootDir, options = {}) {
  if (Array.isArray(options.trackedPaths)) {
    return { paths: options.trackedPaths, source: 'explicit', error: null };
  }
  if (existsSync(path.join(rootDir, '.git'))) {
    try {
      const out = execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-z'], {
        cwd: rootDir,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      return { paths: out.split('\0').filter(Boolean), source: 'git', error: null };
    } catch (err) {
      if (options.allowFilesystemFallback === true) {
        return { paths: walkFilesystemPaths(rootDir), source: 'fs', error: null };
      }
      const stderr = typeof err?.stderr === 'string' && err.stderr.trim()
        ? err.stderr.trim().split(/\r?\n/)[0]
        : (err instanceof Error ? err.message : String(err));
      return {
        paths: [],
        source: 'git-error',
        error: `Git-index enumeration failed in Git checkout (${stderr}); refusing silent fallback to filesystem scanning`
      };
    }
  }
  return { paths: walkFilesystemPaths(rootDir), source: 'fs', error: null };
}

/** Audit tracked paths for case-insensitive collisions, disk casing drift and portable hygiene. */
export function auditTrackedPaths(rootDir, paths, exactFs = createExactFs(rootDir)) {
  const problems = [];
  const seenLower = new Map(); // lowerPath -> Set(exactPath)

  for (const raw of paths) {
    if (raw.includes('\\')) {
      problems.push(`tracked path contains backslash: ${raw}`);
      continue;
    }
    const parts = raw.split('/');
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      if (!seg || seg === '.' || seg === '..') {
        problems.push(`invalid path segment in tracked path: ${raw}`);
        break;
      }
      if (FORBIDDEN_CHARS.test(seg)) {
        problems.push(`non-portable filename character in tracked path: ${raw}`);
      }
      if (/[ .]$/.test(seg)) {
        problems.push(`trailing space or dot in tracked path segment '${seg}': ${raw}`);
      }
      if (RESERVED_WIN_NAME.test(seg)) {
        problems.push(`Windows-reserved filename '${seg}' in tracked path: ${raw}`);
      }
      const prefix = parts.slice(0, i + 1).join('/');
      const key = prefix.toLowerCase();
      let set = seenLower.get(key);
      if (!set) { set = new Set(); seenLower.set(key, set); }
      set.add(prefix);
    }

    const disk = exactFs.checkRelPath(raw);
    if (disk.status === 'case-mismatch') {
      problems.push(`tracked path casing differs from disk: index='${raw}' disk='${disk.actual}'`);
    }
  }

  for (const variants of seenLower.values()) {
    if (variants.size > 1) {
      problems.push(`case-insensitive path collision: ${[...variants].sort().join(' <-> ')}`);
    }
  }

  return problems;
}

/**
 * Lightweight zero-dependency JS/TS lexical masker:
 * - replaces comments with whitespace (preserving newlines);
 * - replaces quoted strings and simple template literals with `"\x01<idx>"` placeholders;
 * - skips regex literals after expression-leading tokens (so quotes/slashes inside `/['"]/`
 *   cannot desynchronize string scanning);
 * - handles nested template-literal `${ ... }` interpolations via a small brace-depth stack.
 */
function maskJsSource(source) {
  const strings = [];
  let out = '';
  let i = 0;
  const n = source.length;
  let allowsRegex = true;
  const templateBraceStack = []; // each entry tracks remaining `{` depth inside an active `${ ... }`

  const scanTemplateChunk = () => {
    let val = '';
    let hasExpr = false;
    while (i < n && source[i] !== '`') {
      if (source[i] === '\\' && i + 1 < n) {
        val += source[i] + source[i + 1];
        i += 2;
      } else if (source[i] === '$' && source[i + 1] === '{') {
        hasExpr = true;
        i += 2;
        templateBraceStack.push(1);
        out += ' ';
        allowsRegex = true;
        return;
      } else {
        val += source[i];
        i++;
      }
    }
    if (i < n && source[i] === '`') i++;
    if (!hasExpr) {
      const idx = strings.length;
      strings.push(val);
      out += `"\x01${idx}"`;
    } else {
      out += '""';
    }
    allowsRegex = false;
  };

  while (i < n) {
    const ch = source[i];
    // Line comment
    if (ch === '/' && source[i + 1] === '/') {
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    // Block comment
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      i += 2;
      continue;
    }
    // Regex literal (after expression-leading operator/punctuation/keyword)
    if (ch === '/' && allowsRegex) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < n && source[j] !== '\n') {
        if (source[j] === '\\' && j + 1 < n) { j += 2; continue; }
        if (source[j] === '[') inClass = true;
        else if (source[j] === ']') inClass = false;
        else if (source[j] === '/' && !inClass) { closed = true; j++; break; }
        j++;
      }
      if (closed) {
        while (j < n && /[a-z]/i.test(source[j])) j++;
        i = j;
        out += '0';
        allowsRegex = false;
        continue;
      }
    }
    // Quoted string literal ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let val = '';
      i++;
      while (i < n && source[i] !== quote) {
        if (source[i] === '\\' && i + 1 < n) {
          val += source[i] + source[i + 1];
          i += 2;
        } else {
          if (source[i] === '\n') break;
          val += source[i];
          i++;
        }
      }
      if (i < n && source[i] === quote) i++;
      const idx = strings.length;
      strings.push(val);
      out += `"\x01${idx}"`;
      allowsRegex = false;
      continue;
    }
    // Template literal start
    if (ch === '`') {
      i++;
      scanTemplateChunk();
      continue;
    }
    // Track braces inside active template interpolations
    if (templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1]++;
        out += ch;
        i++;
        allowsRegex = true;
        continue;
      }
      if (ch === '}') {
        const top = templateBraceStack[templateBraceStack.length - 1] - 1;
        if (top === 0) {
          templateBraceStack.pop();
          i++;
          out += ' ';
          // Continue scanning the remainder of the enclosing template literal
          scanTemplateChunk();
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1] = top;
        out += ch;
        i++;
        allowsRegex = false;
        continue;
      }
    }
    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(source[j])) j++;
      const ident = source.slice(i, j);
      out += ident;
      allowsRegex = REGEX_PRECEDING_KEYWORDS.has(ident);
      i = j;
      continue;
    }
    // Numbers
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxXoObB_.]/.test(source[j])) j++;
      out += source.slice(i, j);
      allowsRegex = false;
      i = j;
      continue;
    }
    // Whitespace preserves previous allowsRegex state
    if (/\s/.test(ch)) {
      out += ch;
      i++;
      continue;
    }
    // Punctuation / operators
    out += ch;
    allowsRegex = '([{,;:=!?&|^~+-*%<>'.includes(ch);
    i++;
  }
  return { code: out, strings };
}

function unescapeStringLiteral(raw) {
  return raw.replace(/\\(.)/g, (_, c) => (c === '\\' ? '\\' : c === 'n' ? '\n' : c === 't' ? '\t' : c));
}

function stripRustComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '');
}

function resolveRelativePosix(fromRelFile, specifier) {
  const cleanSpec = specifier.split(/[?#]/)[0];
  if (!cleanSpec) return null;
  const fromDir = path.posix.dirname(fromRelFile);
  const joined = cleanSpec.startsWith('/')
    ? path.posix.normalize(cleanSpec.slice(1))
    : path.posix.normalize(path.posix.join(fromDir, cleanSpec));
  if (joined === '..' || joined.startsWith('../')) return null;
  if (joined === '.') return '';
  return joined.replace(/\/+$/, '');
}

function collectFiles(rootDir, relDirs, extRe) {
  const out = [];
  const walk = (absDir, relPrefix) => {
    let entries;
    try { entries = readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const abs = path.join(absDir, entry.name);
      if (entry.isDirectory()) walk(abs, rel);
      else if (entry.isFile() && extRe.test(entry.name)) out.push(rel);
    }
  };
  for (const relDir of relDirs) {
    const abs = path.join(rootDir, ...relDir.split('/'));
    if (!existsSync(abs)) continue;
    const st = statSync(abs);
    if (st.isFile()) out.push(relDir);
    else if (st.isDirectory()) walk(abs, relDir);
  }
  return out.sort();
}

/** Resolve a Vite root-relative `/...` asset or module path against `public/`, repo root, and M3 archive. */
function checkRootRelativeCandidate(exactFs, relFile, rawRef, kind, allowExtensionless) {
  const cleanPath = rawRef.split(/[?#]/)[0];
  const stripped = cleanPath.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!stripped) return null;
  const expectsDir = cleanPath.endsWith('/');
  const candidates = [`public/${stripped}`, stripped];

  const m3Match = /^textures\/(m3-(?:preview|library)\/.+)$/.exec(stripped);
  const localM3Root = ['assets', 'private-runtime-m3'].join('/');
  if (m3Match && exactFs.isDirExact(localM3Root)) candidates.push(`${localM3Root}/${m3Match[1]}`);

  let mismatch = null;
  for (const cand of candidates) {
    const res = exactFs.checkRelPath(cand);
    if (res.status === 'ok') {
      if (expectsDir) {
        if (exactFs.isDirExact(cand)) return null;
        return `${relFile}: ${kind} '${rawRef}' ends with '/' but '${cand}' is not a directory`;
      }
      if (!exactFs.isDirExact(cand)) return null;
      if (allowExtensionless) {
        for (const idx of ['index.ts', 'index.tsx', 'index.js']) {
          const r = exactFs.checkRelPath(`${cand}/${idx}`);
          if (r.status === 'ok') return null;
          if (r.status === 'case-mismatch') {
            return `${relFile}: ${kind} '${rawRef}' casing mismatch (disk has '${r.actual}')`;
          }
        }
      }
      return null;
    }
    if (res.status === 'case-mismatch' && !mismatch) mismatch = res.actual;
  }

  if (allowExtensionless && !expectsDir && !/\.[a-z0-9]+$/i.test(stripped)) {
    for (const ext of TS_JS_EXTS) {
      const r = exactFs.checkRelPath(stripped + ext);
      if (r.status === 'ok') return null;
      if (r.status === 'case-mismatch' && !mismatch) mismatch = r.actual;
    }
  }

  if (mismatch) {
    return `${relFile}: ${kind} '${rawRef}' casing mismatch (disk has '${mismatch}')`;
  }
  return `${relFile}: ${kind} target not found: '${rawRef}'`;
}

function checkJsTsTarget(exactFs, relFile, spec, kind, allowMissingNegativeTest) {
  if (spec.includes('\\')) {
    return `${relFile}: ${kind} uses backslash separator: '${spec}'`;
  }
  const cleanSpec = spec.split(/[?#]/)[0];
  if (!cleanSpec) return null;

  // Vite root-relative `/...` specifier (never protocol-relative `//...`)
  if (cleanSpec.startsWith('/')) {
    if (cleanSpec.startsWith('//')) return null;
    const err = checkRootRelativeCandidate(exactFs, relFile, spec, kind, kind !== 'new URL');
    if (err && allowMissingNegativeTest && err.includes('target not found')) return null;
    return err;
  }

  const target = resolveRelativePosix(relFile, cleanSpec);
  if (target === null) return null;
  if (target === '') return null; // resolves to repo root directory
  if (target.startsWith('.local/') || target === '.local') return null;

  // Static directory URL ending in '/': verify exact directory spelling and directory type.
  if (cleanSpec.endsWith('/')) {
    const dirRes = exactFs.checkRelPath(target);
    if (dirRes.status === 'ok') {
      if (!exactFs.isDirExact(target)) {
        return `${relFile}: ${kind} '${spec}' ends with '/' but '${target}' is not a directory`;
      }
      return null;
    }
    if (dirRes.status === 'case-mismatch') {
      return `${relFile}: ${kind} '${spec}' directory casing mismatch (disk has '${dirRes.actual}/')`;
    }
    if (allowMissingNegativeTest) return null;
    return `${relFile}: ${kind} directory not found: '${spec}' (resolved '${target}/')`;
  }

  const direct = exactFs.checkRelPath(target);
  if (direct.status === 'ok') {
    if (!exactFs.isDirExact(target)) return null;
    // Directory import: check index.{ts,tsx,js}
    for (const idx of ['index.ts', 'index.tsx', 'index.js']) {
      const candidate = `${target}/${idx}`;
      const r = exactFs.checkRelPath(candidate);
      if (r.status === 'ok') return null;
      if (r.status === 'case-mismatch') {
        return `${relFile}: ${kind} '${spec}' casing mismatch (expected '${r.actual}')`;
      }
    }
    return null; // Directory URL (e.g. new URL('../fixtures', import.meta.url))
  }
  if (direct.status === 'case-mismatch') {
    return `${relFile}: ${kind} '${spec}' casing mismatch (disk has '${direct.actual}')`;
  }

  // Extensionless TypeScript/JS import fallback
  if (kind !== 'new URL' && !/\.[a-z0-9]+$/i.test(target)) {
    for (const ext of TS_JS_EXTS) {
      const candidate = target + ext;
      const r = exactFs.checkRelPath(candidate);
      if (r.status === 'ok') return null;
      if (r.status === 'case-mismatch') {
        return `${relFile}: ${kind} '${spec}' casing mismatch (disk has '${r.actual}')`;
      }
    }
  }

  if (allowMissingNegativeTest) return null;
  return `${relFile}: ${kind} target not found: '${spec}' (resolved '${target}')`;
}

function auditJsTsFiles(rootDir, exactFs) {
  const problems = [];
  const files = collectFiles(rootDir, ['src', 'tests', 'scripts', 'vite.config.ts'], /\.(ts|tsx|mts|mjs|js|jsx)$/);
  const IMPORT_RE = /(?:^|[\n;{}])\s*(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?"\x01(\d+)"|\bimport\(\s*"\x01(\d+)"\s*\)|new\s+URL\(\s*"\x01(\d+)"\s*,\s*import\.meta\.url\s*\)/g;

  let checkedRefs = 0;
  for (const relFile of files) {
    if (SKIP_SCAN_PREFIXES.some(prefix => relFile.startsWith(prefix))) continue;
    const abs = path.join(rootDir, ...relFile.split('/'));
    const raw = readFileSync(abs, 'utf8');
    const { code, strings } = maskJsSource(raw);
    const inTests = relFile.startsWith('tests/');
    const checkedStringIndices = new Set();

    for (const m of code.matchAll(IMPORT_RE)) {
      const strIdx = Number(m[1] ?? m[2] ?? m[3]);
      const spec = unescapeStringLiteral(strings[strIdx] ?? '');
      if (!spec) continue;
      const isLocal = spec.startsWith('.') || (spec.startsWith('/') && !spec.startsWith('//')) || spec.includes('\\');
      if (!isLocal) continue;
      checkedStringIndices.add(strIdx);
      const kind = m[3] !== undefined ? 'new URL' : (m[2] !== undefined ? 'import()' : 'import');
      const before = code.slice(Math.max(0, (m.index ?? 0) - 24), m.index ?? 0);
      const allowMissing = inTests && kind === 'new URL' && /existsSync\(\s*$/.test(before);
      checkedRefs++;
      const err = checkJsTsTarget(exactFs, relFile, spec, kind, allowMissing);
      if (err) problems.push(err);
    }

    if (relFile.startsWith('src/')) {
      for (let idx = 0; idx < strings.length; idx++) {
        if (checkedStringIndices.has(idx)) continue;
        const value = unescapeStringLiteral(strings[idx]);
        if (!value || value.includes('$') || value.includes('\n')) continue;
        if (BACKSLASH_WEB_ASSET_RE.test(value)) {
          problems.push(`${relFile}: runtime asset URL uses backslash separator: '${value}'`);
          continue;
        }
        if (!value.startsWith('/') || value.startsWith('//')) continue;
        const cleanPath = value.split(/[?#]/)[0];
        if (!cleanPath || cleanPath.includes('\\')) {
          if (cleanPath.includes('\\') && STATIC_ASSET_EXT_RE.test(cleanPath)) {
            problems.push(`${relFile}: runtime asset URL uses backslash separator: '${value}'`);
          }
          continue;
        }
        const isTexturePath = /^\/textures\/.+\.[a-z0-9]+$/i.test(cleanPath);
        const isRecognizableAsset = STATIC_ASSET_EXT_RE.test(cleanPath);
        if (!isTexturePath && !isRecognizableAsset) continue;
        checkedRefs++;
        const err = checkRootRelativeCandidate(exactFs, relFile, value, 'runtime asset URL', false);
        if (err) problems.push(err);
      }
    }
  }
  return { problems, filesChecked: files.length, refsChecked: checkedRefs };
}

function auditHtmlAndCss(rootDir, exactFs) {
  const problems = [];
  let refsChecked = 0;

  const htmlRel = 'index.html';
  if (exactFs.isFileExact(htmlRel)) {
    const html = readFileSync(path.join(rootDir, htmlRel), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    for (const m of html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
      const ref = m[1];
      if (/^(https?:|data:|mailto:|#|\/\/)/i.test(ref)) continue;
      refsChecked++;
      if (ref.includes('\\')) {
        problems.push(`${htmlRel}: attribute uses backslash separator: '${ref}'`);
        continue;
      }
      const clean = ref.split(/[?#]/)[0];
      if (!clean) continue;
      const candidates = clean.startsWith('/') ? [clean.slice(1), `public/${clean.slice(1)}`] : [clean];
      let matched = false;
      let mismatch = null;
      for (const cand of candidates) {
        const res = exactFs.checkRelPath(cand);
        if (res.status === 'ok') { matched = true; break; }
        if (res.status === 'case-mismatch') mismatch = res.actual;
      }
      if (!matched) {
        problems.push(mismatch
          ? `${htmlRel}: reference '${ref}' casing mismatch (disk has '${mismatch}')`
          : `${htmlRel}: reference not found: '${ref}'`);
      }
    }
  }

  const cssFiles = collectFiles(rootDir, ['src'], /\.css$/);
  for (const relFile of cssFiles) {
    const css = readFileSync(path.join(rootDir, ...relFile.split('/')), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)|@import\s+['"]([^'"]+)['"]/gi)) {
      const ref = m[1] ?? m[2];
      if (!ref || /^(https?:|data:|#|\/\/)/i.test(ref)) continue;
      refsChecked++;
      if (ref.includes('\\')) {
        problems.push(`${relFile}: CSS reference uses backslash separator: '${ref}'`);
        continue;
      }
      const clean = ref.split(/[?#]/)[0];
      if (!clean) continue;
      const candidates = clean.startsWith('/')
        ? [`public/${clean.slice(1)}`, clean.slice(1)]
        : [resolveRelativePosix(relFile, clean)].filter(Boolean);
      let matched = false;
      let mismatch = null;
      for (const cand of candidates) {
        const res = exactFs.checkRelPath(cand);
        if (res.status === 'ok') { matched = true; break; }
        if (res.status === 'case-mismatch') mismatch = res.actual;
      }
      if (!matched) {
        problems.push(mismatch
          ? `${relFile}: CSS reference '${ref}' casing mismatch (disk has '${mismatch}')`
          : `${relFile}: CSS reference not found: '${ref}'`);
      }
    }
  }
  return { problems, refsChecked };
}

function auditRustFiles(rootDir, exactFs) {
  const problems = [];
  let refsChecked = 0;
  const rsFiles = collectFiles(rootDir, ['src-tauri/src', 'src-tauri/build.rs'], /\.rs$/);

  for (const relFile of rsFiles) {
    const raw = readFileSync(path.join(rootDir, ...relFile.split('/')), 'utf8');
    const text = stripRustComments(raw);
    const dir = path.posix.dirname(relFile);
    const base = path.posix.basename(relFile, '.rs');

    // include_str! / include_bytes! (standard "..." or raw r#"..."#)
    for (const m of text.matchAll(/\binclude_(?:str|bytes)!\s*\(\s*(?:r(#*)"([^"]+)"\1|"([^"]+)")\s*\)/g)) {
      const spec = m[2] ?? m[3];
      refsChecked++;
      if (spec.includes('\\')) {
        problems.push(`${relFile}: include macro uses backslash separator: '${spec}'`);
        continue;
      }
      const target = resolveRelativePosix(relFile, spec);
      if (!target) continue;
      const res = exactFs.checkRelPath(target);
      if (res.status === 'case-mismatch') {
        problems.push(`${relFile}: include macro '${spec}' casing mismatch (disk has '${res.actual}')`);
      } else if (res.status !== 'ok') {
        problems.push(`${relFile}: include macro target not found: '${spec}'`);
      }
    }

    // #[path = "..."] (optionally raw string, optionally followed by other attributes and mod foo;)
    const customPathMods = new Set();
    for (const m of text.matchAll(/#\[path\s*=\s*(?:r(#*)"([^"]+)"\1|"([^"]+)")\](?:\s*#\[[^\]]*\])*\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g)) {
      const spec = m[2] ?? m[3];
      customPathMods.add(m[4]);
      refsChecked++;
      if (spec.includes('\\')) {
        problems.push(`${relFile}: #[path] uses backslash separator: '${spec}'`);
        continue;
      }
      const target = resolveRelativePosix(relFile, spec);
      if (!target) continue;
      const res = exactFs.checkRelPath(target);
      if (res.status === 'case-mismatch') {
        problems.push(`${relFile}: #[path = "${spec}"] casing mismatch (disk has '${res.actual}')`);
      } else if (res.status !== 'ok') {
        problems.push(`${relFile}: #[path = "${spec}"] target not found`);
      }
    }

    // Bare `mod foo;` declarations (excluding inline `mod foo { ... }` and #[path] mods)
    for (const m of text.matchAll(/(?:^|\n)\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g)) {
      const modName = m[1];
      if (customPathMods.has(modName)) continue;
      refsChecked++;
      const candidates = (base === 'main' || base === 'lib' || base === 'mod')
        ? [`${dir}/${modName}.rs`, `${dir}/${modName}/mod.rs`]
        : [`${dir}/${base}/${modName}.rs`, `${dir}/${base}/${modName}/mod.rs`, `${dir}/${modName}.rs`, `${dir}/${modName}/mod.rs`];
      let matched = false;
      let mismatch = null;
      for (const cand of candidates) {
        const res = exactFs.checkRelPath(cand);
        if (res.status === 'ok') { matched = true; break; }
        if (res.status === 'case-mismatch') mismatch = res.actual;
      }
      if (!matched) {
        problems.push(mismatch
          ? `${relFile}: mod ${modName}; casing mismatch (disk has '${mismatch}')`
          : `${relFile}: mod ${modName}; file not found`);
      }
    }
  }
  return { problems, refsChecked };
}

function auditConfigsAndManifests(rootDir, exactFs) {
  const problems = [];
  let refsChecked = 0;

  // src-tauri/Cargo.toml: license-file
  const cargoRel = 'src-tauri/Cargo.toml';
  if (exactFs.isFileExact(cargoRel)) {
    const cargo = readFileSync(path.join(rootDir, cargoRel), 'utf8');
    const lic = /^\s*license-file\s*=\s*"([^"]+)"/m.exec(cargo);
    if (lic) {
      refsChecked++;
      const spec = lic[1];
      if (spec.includes('\\')) problems.push(`${cargoRel}: license-file uses backslash separator: '${spec}'`);
      else {
        const target = resolveRelativePosix(cargoRel, spec);
        if (target) {
          const res = exactFs.checkRelPath(target);
          if (res.status === 'case-mismatch') problems.push(`${cargoRel}: license-file '${spec}' casing mismatch (disk has '${res.actual}')`);
          else if (res.status !== 'ok') problems.push(`${cargoRel}: license-file not found: '${spec}'`);
        }
      }
    }
  }

  // src-tauri/tauri*.conf.json
  const tauriDir = path.join(rootDir, 'src-tauri');
  if (existsSync(tauriDir)) {
    for (const name of readdirSync(tauriDir)) {
      if (!/^tauri(?:\.[^.]+)?\.conf\.json$/.test(name)) continue;
      const relFile = `src-tauri/${name}`;
      let cfg;
      try { cfg = JSON.parse(readFileSync(path.join(tauriDir, name), 'utf8')); }
      catch { continue; }
      if (typeof cfg.version === 'string' && cfg.version.endsWith('.json')) {
        refsChecked++;
        const target = resolveRelativePosix(relFile, cfg.version);
        if (target) {
          const res = exactFs.checkRelPath(target);
          if (res.status === 'case-mismatch') problems.push(`${relFile}: version path '${cfg.version}' casing mismatch (disk has '${res.actual}')`);
          else if (res.status !== 'ok') problems.push(`${relFile}: version path not found: '${cfg.version}'`);
        }
      }
      const icons = [
        ...(Array.isArray(cfg.bundle?.icon) ? cfg.bundle.icon : []),
        ...(typeof cfg.bundle?.windows?.nsis?.installerIcon === 'string' ? [cfg.bundle.windows.nsis.installerIcon] : [])
      ];
      for (const icon of icons) {
        refsChecked++;
        if (icon.includes('\\')) {
          problems.push(`${relFile}: icon path uses backslash separator: '${icon}'`);
          continue;
        }
        const target = resolveRelativePosix(relFile, icon);
        if (target) {
          const res = exactFs.checkRelPath(target);
          if (res.status === 'case-mismatch') problems.push(`${relFile}: icon '${icon}' casing mismatch (disk has '${res.actual}')`);
          else if (res.status !== 'ok') problems.push(`${relFile}: icon not found: '${icon}'`);
        }
      }
    }
  }

  // M3 runtime manifests (locally installed public folders + local M3 archive when present)
  const localM3Root = ['assets', 'private-runtime-m3'].join('/');
  const manifestDirs = [
    ...(exactFs.isDirExact(localM3Root) ? [`${localM3Root}/m3-preview`, `${localM3Root}/m3-library`] : []),
    'public/textures/m3-preview',
    'public/textures/m3-library'
  ];
  for (const dirRel of manifestDirs) {
    const manifestRel = `${dirRel}/manifest.json`;
    if (!exactFs.isFileExact(manifestRel)) continue;
    let data;
    try { data = JSON.parse(readFileSync(path.join(rootDir, ...manifestRel.split('/')), 'utf8')); }
    catch { continue; }
    const rows = Array.isArray(data.files) ? data.files : Array.isArray(data.materials) ? data.materials : [];
    for (const row of rows) {
      if (typeof row?.filename !== 'string') continue;
      refsChecked++;
      if (row.filename.includes('\\') || row.filename.includes('/')) {
        problems.push(`${manifestRel}: manifest filename must be a plain basename: '${row.filename}'`);
        continue;
      }
      const res = exactFs.checkRelPath(`${dirRel}/${row.filename}`);
      if (res.status === 'case-mismatch') {
        problems.push(`${manifestRel}: '${row.filename}' casing mismatch (disk has '${res.actual}')`);
      } else if (res.status !== 'ok') {
        problems.push(`${manifestRel}: referenced asset missing: '${dirRel}/${row.filename}'`);
      }
    }
  }

  return { problems, refsChecked };
}

/** Run the full cross-platform filename, casing and path validation gate on a repository root. */
export function auditPathCasing(rootDir, options = {}) {
  const absRoot = path.resolve(rootDir);
  const exactFs = createExactFs(absRoot);
  const { paths, source, error } = listTrackedPaths(absRoot, options);
  const trackedProblems = error ? [error] : auditTrackedPaths(absRoot, paths, exactFs);
  const js = auditJsTsFiles(absRoot, exactFs);
  const web = auditHtmlAndCss(absRoot, exactFs);
  const rust = auditRustFiles(absRoot, exactFs);
  const cfg = auditConfigsAndManifests(absRoot, exactFs);
  const problems = [...trackedProblems, ...js.problems, ...web.problems, ...rust.problems, ...cfg.problems];
  return {
    ok: problems.length === 0,
    problems,
    stats: {
      trackedPaths: paths.length,
      trackedSource: source,
      jsTsFiles: js.filesChecked,
      refsChecked: js.refsChecked + web.refsChecked + rust.refsChecked + cfg.refsChecked
    }
  };
}

const isCli = process.argv[1] && toPosix(path.resolve(process.argv[1])) === toPosix(fileURLToPath(import.meta.url));
if (isCli) {
  const root = path.resolve(process.argv[2] ?? '.');
  const result = auditPathCasing(root);
  if (!result.ok) {
    console.error(`Path casing FAIL (${result.problems.length}):`);
    for (const problem of result.problems) console.error('  ' + problem);
    process.exit(1);
  }
  console.log(
    `Path casing PASS: ${result.stats.trackedPaths} tracked paths (${result.stats.trackedSource}), ` +
    `${result.stats.refsChecked} static/config/manifest references verified with exact case.`
  );
}
