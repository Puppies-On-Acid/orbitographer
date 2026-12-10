#!/usr/bin/env node
/**
 * Beta NSIS payload verifier.
 * Runs only against an already-built, unsigned per-user Windows installer.
 * Uses approved application asset pins, NEVER private Quixel source scans.
 * Does not install, sign, upload, publish, merge or modify source files.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { auditPublicAssets, documentationImageFor } from './check-public-assets.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pins = JSON.parse(readFileSync(new URL('./approved-public-runtime-assets.v1.json', import.meta.url), 'utf8'));
const BETA = Object.freeze({ identifier: 'dev.orbitographer.beta', product: 'Orbitographer Beta', binary: 'orbitographer-beta.exe' });
const forbiddenIds = ['dev.orbitographer.app', 'dev.orbitographer.alpha'];
// WriteUninstaller generates uninstall.exe at INSTALL TIME; it is NOT a
// separate setup-payload file recoverable by 7-Zip. Prove installer support
// by auditing the compiled NSIS source's install/uninstall sections below.
const looseExpected = new Set([BETA.binary, 'THIRD-PARTY-NOTICES.txt']);
const blockedExtensions = /\.(?:zip|zipx|7z|rar|tar|tgz|gz|bz2|xz|fbx|obj|blend|psd|sbsar|exr|tif|tiff|uasset|csv|tsv|sqlite|sqlite3|db|pdb|map|key|pem|p12|pfx|env|log)$/i;
const raster = /\.(?:png|jpe?g|webp|ico|ktx2|bmp|gif|dds|tga)$/i;
const journal = /(?:^|\/)(?:Journal(?:Alpha|Beta)?\..*\.log|Status\.json|NavRoute\.json|Cargo\.json|Market\.json|Shipyard\.json|Outfitting\.json|Backpack\.json|ModulesInfo\.json|orbitographer\.sqlite3?)$/i;
const keys = [
  /-----BEGIN (?:RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----/,
  /(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{30,})/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bsk_live_[A-Za-z0-9]{16,}\b/
];
const pathPatterns = {
  windowsDrive: /[a-z]:\/(?:[\p{L}\p{N}_. ()~@$-]+\/){1,20}[\p{L}\p{N}_. ()~@$-]+\.(?:rs|pdb|c|cpp|h|hpp|obj|lib|dll|exe|json|xml|js|jsx|ts|tsx|map|toml|txt|html|css|nsi|nsh)\b/giu,
  windowsNetwork: /(?:\\{2,4}|(?<![:/])\/\/)(?:[?.][\\/]+)?(?:[a-z0-9_.-]+[\\/]+){2,8}[\p{L}\p{N}_. ()~@$-]+\.(?:rs|pdb|cpp|dll|exe|json|js|ts|map|txt)\b/giu,
  posixBuild: /\/(?:home|users|root\/\.(?:cargo|rustup)|private\/(?:var|tmp)|var\/folders|tmp|builds)\/[\p{L}\p{N}_.~-]+/giu,
  fileUrl: /\bfile:\/{2,}(?:[a-z]:\/|[a-z0-9_.-]+\/[a-z0-9_.-]+\/)/gi,
  sourceMap: /(?:\/\/[#@]|\/\*[@#])\s*sourceMappingURL\s*=/gi,
  privateJournal: /Journal\.20\d{2}-\d{2}-\d{2}T\d{6}\.\d+\.log/gi
};
const registryPath = /[a-z]:\/(?:[\p{L}\p{N}_. ()~@-]+\/){0,15}registry\/src\//giu;
const pathEscapes = /%(?:25|2f|3a|5c)|\\u00(?:2f|3a|5c)|\\x(?:2f|3a|5c)|\\\//gi;

function normalizePaths(text) {
  return text.replace(pathEscapes, token => token === '\\/' ? '/' :
    String.fromCharCode(Number.parseInt(token.slice(-2), 16)))
    .replace(pathEscapes, token => token === '\\/' ? '/' :
      String.fromCharCode(Number.parseInt(token.slice(-2), 16)))
    .replace(/\\+/g, '/');
}

const win = path.win32;

function physicalRoot(absolute, realpath) {
  const missing = [];
  let current = absolute;
  for (;;) {
    try { return win.join(realpath(current), ...missing); }
    catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error?.code)) fail('could not resolve a physical build root');
      const parent = win.dirname(current);
      if (parent === current) return absolute;
      missing.unshift(win.basename(current));
      current = parent;
    }
  }
}

function windowsPrefixVariants(absolute) {
  const prefix = absolute.replaceAll('/', '\\').replace(/\\+$/, '');
  const local = /^(?:(?:\\\\[?.]\\|\\\?\?\\))?([a-z]):\\(.+)$/i.exec(prefix);
  if (local) {
    const [, drive, rest] = local;
    return [drive.toUpperCase(), drive.toLowerCase()].flatMap(letter => {
      const dos = letter + ':\\' + rest;
      const mixed = dos.replaceAll('\\', '/');
      return [dos, mixed, '\\\\?\\' + dos, '\\\\?\\' + mixed, '\\??\\' + dos, '\\\\.\\' + dos];
    });
  }
  const unc = /^(?:(?:\\\\[?.]\\|\\\?\?\\)UNC\\|\\\\(?![?.]\\))([^\\]+\\[^\\].*)$/i.exec(prefix);
  if (unc) {
    const [, share] = unc;
    return ['\\\\' + share, '//' + share.replaceAll('\\', '/'),
      '\\\\?\\UNC\\' + share, '\\??\\UNC\\' + share, '\\\\.\\UNC\\' + share];
  }
  // A physical alias can already be a volume device path.
  return /^\\\\[?.]\\Volume\{[a-f0-9-]+\}\\/i.test(prefix) ? [prefix] : [];
}

export function windowsReleasePathMappings({repo, targetDir, environment = process.env,
  userHome = homedir(), sysroot, realpath = realpathSync.native}) {
  if (sysroot === undefined) {
    const tool = spawnSync('rustc.exe',['--print','sysroot'],{cwd:repo,encoding:'utf8',windowsHide:true});
    sysroot = tool.stdout?.trim();
    if (tool.status !== 0 || !sysroot || !win.isAbsolute(sysroot)) fail('cannot locate the pinned Rust toolchain');
  }
  const cargo = environment.CARGO_HOME || win.join(userHome,'.cargo');
  const rustup = environment.RUSTUP_HOME || win.join(userHome,'.rustup');
  const specs = [
    [userHome,'build-home'], [environment.HOME,'build-home'], [environment.USERPROFILE,'build-home'],
    [environment.TEMP,'build-temp'], [environment.TMP,'build-temp'],
    [rustup,'rustup'], [sysroot,'rust-toolchain'], [cargo,'cargo'],
    [repo,'orbitographer'], [targetDir,'build-output'],
    [environment.VCToolsInstallDir,'msvc'], [environment.VCINSTALLDIR,'msvc'],
    [environment.VSINSTALLDIR,'visual-studio'], [environment.WindowsSdkDir,'windows-sdk'],
    [environment.WindowsSdkBinPath,'windows-sdk-bin'], [environment.UniversalCRTSdkDir,'ucrt']
  ];
  const mappings = new Map();
  for (const [value, label] of specs) {
    if (!value) continue;
    const absolute = win.resolve(repo,value);
    for (const location of [absolute,physicalRoot(absolute,realpath)]) {
      for (const prefix of windowsPrefixVariants(location)) {
        if (prefix.includes('\x1f')) fail('unsupported character in a build root');
        mappings.set(prefix,label);
      }
    }
  }
  if (!mappings.size) fail('no Windows build roots are available');
  // Rust applies the last matching prefix.
  return Array.from(mappings,([from,to])=>({from,to})).sort((a,b)=>a.from.length-b.from.length);
}

function knownRootPattern(roots) {
  const sep = '[\\\\/]+';
  const alternatives = new Set();
  for (const root of roots) {
    const spelling = root.replaceAll('\\','/').replace(/\/+$/,'')
      .replace(/^(?:\/\/[?.]\/|\/\?\?\/)UNC\//i,'//')
      .replace(/^(?:\/\/[?.]\/|\/\?\?\/)(?=[a-z]:\/)/i,'');
    const segments = spelling.split('/').filter(Boolean).map(part=>RegExp.escape(part));
    if (spelling.startsWith('//')) {
      alternatives.add('(?:[\\\\/]{2,}(?:[?.]'+sep+'UNC'+sep+')?|[\\\\/]\\?\\?'+sep+'UNC'+sep+')'+segments.join(sep));
    } else if (/^[a-z]:\/./i.test(spelling)) {
      alternatives.add(segments.join(sep));
    } else if (spelling.startsWith('/') && segments.length) {
      alternatives.add(sep+segments.join(sep));
    }
  }
  return alternatives.size ? new RegExp('(?:'+[...alternatives].join('|')+')(?![\\p{L}\\p{N}_.~$-])','iu') : null;
}

function unescapeKnownPaths(text) {
  // Decode escaped separators and characters without interpreting malformed
  // byte sequences as paths. Try both the original and decoded spellings.
  return text.replace(/(?:%[a-f0-9]{2})+|\\u[a-f0-9]{4}|\\x[a-f0-9]{2}|\\\//gi,token=>{
    if (token[0] === '%') {
      try { return decodeURIComponent(token); } catch { return token; }
    }
    return token === '\\/' ? '/' : String.fromCharCode(Number.parseInt(token.slice(2),16));
  });
}

// Use both alignments for wide strings in native resources and PE metadata.
// An ordinary UTF-8 decode also preserves ASCII paths in PE and NSIS bytes.
export function inspectReleasePrivacy(bytes, roots = []) {
  bytes = Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const counts = {};
  const known = knownRootPattern(roots);
  const inspect = text => {
    const shaped = normalizePaths(text);
    for (const [name, pattern] of Object.entries({...pathPatterns, cargoRegistry: registryPath})) {
      const haystack = name === 'sourceMap' || name === 'windowsNetwork' ? text : shaped;
      let matches = 0;
      for (const _ of haystack.matchAll(pattern)) matches++;
      counts[name] = (counts[name] || 0) + matches;
    }
    if (keys.some(pattern => pattern.test(text))) counts.credentialSignature = (counts.credentialSignature || 0) + 1;
    if (known && (known.test(text) || known.test(unescapeKnownPaths(unescapeKnownPaths(text))))) {
      counts.knownBuildRoot = (counts.knownBuildRoot || 0) + 1;
    }
  };
  inspect(bytes.toString('utf8'));
  for (const offset of [0, 1]) {
    const end = bytes.length - ((bytes.length - offset) % 2);
    const aligned = bytes.subarray(offset, end);
    inspect(aligned.toString('utf16le'));
    inspect(Buffer.from(aligned).swap16().toString('utf16le'));
  }
  return counts;
}

function requireReleasePrivacy(bytes, scope, roots) {
  const findings = Object.entries(inspectReleasePrivacy(bytes, roots)).filter(([, count]) => count > 0);
  if (findings.length) fail('build privacy violation in ' + scope + ' (' +
    findings.map(([rule, count]) => rule + '=' + count).join(', ') + ')');
}
const csvHeader = 'Name,System,X,Y,Z,Type,RegionID';
const sqliteMagic = Buffer.from('SQLite format 3\0');
const archiveMagics = [
  Buffer.from([0x50,0x4b,0x03,0x04]),
  Buffer.from('Rar!\x1a\x07','latin1'),
  Buffer.from([0x37,0x7a,0xbc,0xaf,0x27,0x1c]),
  Buffer.from([0x1f,0x8b,0x08])
];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function fail(message) { throw new Error('Beta installer audit: ' + message); }
function read(name) {
  if (!existsSync(name)) fail('required audit input file is missing');
  return readFileSync(name);
}
function filesUnder(base) {
  const files = [];
  if (!existsSync(base)) fail('required audit input directory is missing');
  const visit = dir => {
    for (const node of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, node.name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) fail('symlink in audit inputs');
      if (st.isDirectory()) visit(full);
      else if (st.isFile()) files.push({ path: full, relative: path.relative(base, full).split(path.sep).join('/') });
      else fail('unsupported audit input entry');
    }
  };
  visit(base);
  return files;
}
function find7zip() {
  const candidates = [process.env.SEVENZIP, 'C:\\Program Files\\7-Zip\\7z.exe',
    'C:\\Program Files (x86)\\7-Zip\\7z.exe', '7z'].filter(Boolean);
  for (const name of candidates) {
    const result = spawnSync(name, ['i'], { encoding: 'utf8' });
    if (!result.error && result.status === 0) return name;
  }
  fail('7-Zip is required to extract and audit the complete installer');
}
const nsisSignature = Buffer.from('\xef\xbe\xad\xdeNullsoftInst','latin1');
function peOverlay(bytes) {
  if (bytes.length < 64 || bytes.readUInt16LE(0) !== 0x5a4d) fail('invalid installer PE stub');
  const pe = bytes.readUInt32LE(60);
  if (pe > bytes.length-24 || bytes.readUInt32LE(pe) !== 0x4550) fail('invalid installer PE header');
  const sections = bytes.readUInt16LE(pe+6);
  const start = pe+24+bytes.readUInt16LE(pe+20);
  if (!sections || start+40*sections > bytes.length) fail('invalid installer PE section table');
  let end = start+40*sections;
  for (let i=0; i<sections; i++) {
    const entry = start+40*i;
    end = Math.max(end,bytes.readUInt32LE(entry+16)+bytes.readUInt32LE(entry+20));
  }
  if (end > bytes.length) fail('installer PE sections exceed file length');
  return end;
}

function auditNsisStream(archive, sevenzip, work, roots, extractedHashes, depth = 0) {
  // Tauri's unsigned Windows NSIS template uses solid LZMA. Inspect its
  // metadata and every decompressed data frame, including the uninstaller.
  // LZMA-alone adds an 8-byte uncompressed-size field to the five NSIS coder
  // property bytes. All-ones asks 7-Zip to read through the end marker.
  if (depth > 1 || archive.length < 39 || !archive.subarray(4,20).equals(nsisSignature) ||
      archive.readUInt32LE(24) !== archive.length || archive.readUInt32LE(0) !== depth ||
      archive[28] !== 0x5d) fail('unsupported or malformed solid LZMA installation data');
  const scratch = path.join(work,'nsis-audit-stream.lzma');
  const compressed = archive.subarray(28,-4);
  writeFileSync(scratch,Buffer.concat([compressed.subarray(0,5),Buffer.alloc(8,255),compressed.subarray(5)]),{flag:'wx'});
  let stream;
  try {
    const decoded = spawnSync(sevenzip,['x','-so','-tLZMA',scratch],{maxBuffer:256*1024*1024});
    if (decoded.error || decoded.status !== 0) fail('could not inspect compressed NSIS metadata');
    stream = decoded.stdout;
  } finally {
    rmSync(scratch);
  }
  const expected = archive.readUInt32LE(20);
  if (stream.length < 4 || stream.readUInt32LE(0) !== expected || 4+expected > stream.length)
    fail('NSIS compiled header length mismatch');
  requireReleasePrivacy(stream.subarray(4,4+expected),'compiled NSIS metadata',roots);
  let offset = 4+expected;
  let nested = 0;
  while (offset < stream.length) {
    if (offset+4 > stream.length) fail('truncated NSIS frame length');
    const end = offset+4+stream.readUInt32LE(offset);
    if (end > stream.length) fail('truncated NSIS frame');
    const frame = stream.subarray(offset+4,end);
    if (frame.subarray(4,20).equals(nsisSignature)) {
      auditNsisStream(frame,sevenzip,work,roots,new Set(),depth+1);
      nested++;
    } else if (!extractedHashes.delete(digest(frame))) {
      requireReleasePrivacy(frame,'NSIS auxiliary data',roots);
    }
    offset = end;
  }
  if (extractedHashes.size || (depth === 0 && nested !== 1))
    fail('NSIS compiled data does not match the extracted payload and generated uninstaller');
}
function decode(bytes) {
  const output = [bytes];
  for (const transform of [brotliDecompressSync, gunzipSync]) {
    try { output.push(transform(bytes)); } catch { /* not this compression */ }
  }
  return output;
}
function verifyTextFile(name, bytes) {
  if (bytes.subarray(0, sqliteMagic.length).equals(sqliteMagic)) fail('database bytes in payload: ' + name);
  if (archiveMagics.some(magic => bytes.subarray(0,magic.length).equals(magic))) fail('archive bytes in payload: ' + name);
  if (blockedExtensions.test(name) || journal.test(name)) fail('private/source file type in payload: ' + name);
  if (!/\.(?:html|css|js|json|txt|md|xml|svg|nsi|nsh)$/i.test(name)) return;
  const text = bytes.toString('utf8');
  if (keys.some(re => re.test(text))) fail('credential-looking text in payload: ' + name);
  if (text.includes(csvHeader) || /docs\/reference\//.test(text) ||
      /assets\/private-[A-Za-z0-9_-]+\//.test(text)) {
    fail('original source/research marker in payload: ' + name);
  }
}
function extract(installer, folder, sevenzip) {
  if (existsSync(folder)) fail('audit extraction folder already exists; use a new isolated path: ' + folder);
  mkdirSync(folder, { recursive: true });
  const r = spawnSync(sevenzip, ['x','-y','-bso0','-bsp0','-o'+folder,installer],
    { encoding: 'utf8', maxBuffer: 1 << 25 });
  if (r.error || r.status !== 0) fail('NSIS extraction failed');
  return filesUnder(folder);
}
function cargoBuildMatch(compiled, packaged) {
  if (compiled.equals(packaged)) return { identical: true, changedBytes: 0 };
  if (compiled.length !== packaged.length) fail('packaged EXE length differs from Cargo output');
  const marker = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_');
  const at = compiled.indexOf(marker);
  if (at < 0 || compiled.indexOf(marker, at+1) >= 0) fail('bundle-type marker missing or repeated');
  let changed = 0;
  for (let i=0;i<compiled.length;i++) {
    if (compiled[i] !== packaged[i]) {
      changed++;
      if (i < at+marker.length || i >= at+marker.length+3) fail('package changed the executable outside Tauri bundle type stamp');
    }
  }
  return { identical: false, changedBytes: changed };
}
// Tauri's CSP build parses and reserializes the Vite entry page, even
// when all scripts are external. Account for the observed serialization
// only. URLs, attributes, text and other assets still require exact bytes.
export function serializeBetaIndexHtml(html) {
  return html.replaceAll('\r\n', '\n')
    .replace(/^<!doctype html>\n<html lang="en">\n  <head>/, '<!DOCTYPE html><html lang="en"><head>')
    .replace(/^(    <meta\b[^<>\n]*) \/>$/gm, '$1>')
    .replace(/^(    <(?:script type="module"|link rel="stylesheet")) crossorigin(?= (?:src|href)="\/assets\/)/gm, '$1 crossorigin=""')
    .replace(/\n  <\/body>\n<\/html>\n$/, '\n  \n\n</body></html>');
}
function verifyEmbedded(targetDir, exe, decodedFolder, distDir, privacyRoots) {
  const dist = filesUnder(distDir);
  const index = dist.find(file => file.relative === 'index.html');
  if (!index) fail('audited dist is missing its entry page');
  const indexBytes = read(index.path);
  const indexHash = digest(indexBytes);
  const serializedIndexHash = digest(Buffer.from(serializeBetaIndexHtml(indexBytes.toString('utf8'))));
  const compiled = read(exe);
  const buildRoot = path.join(targetDir, 'release','build');
  const blobDirs = existsSync(buildRoot) ? readdirSync(buildRoot)
    .filter(n=>n.startsWith('orbitographer-'))
    .map(n=>path.join(buildRoot,n,'out','tauri-codegen-assets')).filter(existsSync) : [];
  if (!blobDirs.length) fail('Tauri codegen embedded blobs were not found');
  for (const directory of blobDirs) {
    const pending = new Map();
    for (const f of dist) {
      const h = digest(read(f.path));
      if (!pending.has(h)) pending.set(h, []);
      pending.get(h).push(f);
    }
    const mapped = [];
    let error = null;
    for (const file of readdirSync(directory)) {
      const packed = read(path.join(directory,file));
      const decoded = decode(packed).map(bytes => {
        const hash = digest(bytes);
        return { bytes, hash: hash === serializedIndexHash && !pending.get(hash)?.length ? indexHash : hash };
      }).find(item => pending.get(item.hash)?.length);
      if (!decoded) { error = 'blob not present in audited dist: '+file; break; }
      if (compiled.indexOf(packed)<0) { error = 'blob not found in packaged executable: '+file; break; }
      const match = pending.get(decoded.hash).shift();
      mapped.push({relative:match.relative,bytes:decoded.bytes});
    }
    const leftovers = [...pending.values()].flat();
    if (!error && leftovers.length) error = 'unembedded dist assets: '+leftovers.length;
    if (error) continue;
    const generatedDist = path.join(decodedFolder,'dist');
    mkdirSync(generatedDist, {recursive:true});
    for (const file of mapped) {
      verifyTextFile(file.relative,file.bytes);
      requireReleasePrivacy(file.bytes, 'embedded frontend resources', privacyRoots);
      const full = path.join(generatedDist,...file.relative.split('/'));
      mkdirSync(path.dirname(full), {recursive:true});
      writeFileSync(full,file.bytes, {flag:'wx'});
    }
    const result = auditPublicAssets(decodedFolder,'dist');
    if (result.derivedMaps!==30||result.detailTiles!==29||result.nebulaRows!==5875) {
      fail('executable lacks complete approved application resources');
    }
    return { embeddedFiles:mapped.length, assetBoundary:result, codegenDir:directory };
  }
  fail('none of the Tauri embedded-blob candidates matches the packaged executable and current dist');
}
export function activeNsisLines(source, mode) {
  const frames = [];
  const lines = [];
  const modeTest = /^\s*!(?:else\s+)?if\s+"\$\{INSTALLMODE\}"\s*==\s+"(\w+)"/i;
  for (const line of source.split(/\r?\n/)) {
    const value = line.trim();
    if (/^!if(n?def)?\b/i.test(value)) {
      const match = modeTest.exec(value);
      frames.push(match ? { mode:true,active:match[1]===mode,taken:match[1]===mode } : {mode:false});
    } else if (/^!else\s+if\b/i.test(value)) {
      const frame=frames[frames.length-1], match=modeTest.exec(value);
      if (frame?.mode && match) {
        frame.active=!frame.taken && match[1]===mode;frame.taken ||= frame.active;
      }
    } else if (/^!else\b/i.test(value)) {
      const frame=frames[frames.length-1];
      if (frame?.mode) {frame.active=!frame.taken;frame.taken=true;}
    } else if (/^!endif\b/i.test(value)) frames.pop();
    else if (frames.every(f=>!f.mode||f.active)) lines.push(line);
  }
  return lines;
}
export function verifyNsis(file, expectedVersion = null) {
  const source = read(file).toString('utf8');
  const define = name => new RegExp('^!define\\s+'+name+'\\s+"([^"]*)"','m').exec(source)?.[1] || null;
  // Windows shows this as the installed version (Installed apps, DisplayVersion).
  const version = define('VERSION');
  if (expectedVersion !== null && version !== expectedVersion) {
    fail('NSIS version '+version+' differs from package.json '+expectedVersion);
  }
  const mode=define('INSTALLMODE'), product=define('PRODUCTNAME'),
    binary=define('MAINBINARYNAME'), identifier=define('BUNDLEID');
  if (mode!=='currentUser' || product!==BETA.product ||
      binary!=='orbitographer-beta' || identifier!==BETA.identifier) {
    fail('NSIS identity is not isolated per-user Beta');
  }
  if (forbiddenIds.some(x=>source.includes(x))) fail('NSIS source references an existing app data identifier');
  const lines = activeNsisLines(source,mode);
  const levels=lines.map(x=>/^\s*RequestExecutionLevel\s+(\w+)/i.exec(x)?.[1]).filter(Boolean);
  if (levels.length!==1 || levels[0].toLowerCase()!=='user') fail('NSIS requests elevated/machine-wide installation');
  if (lines.some(x=>/^\s*(WriteReg\w+|DeleteReg\w+)\s+(\/ifempty\s+)?(HKLM|HKCR|HKU|HKCC)\b/i.test(x)))
    fail('NSIS writes machine-wide registry entries');
  const commands=lines.map(x=>x.trim()).filter(x=>/^(ExecWait|Exec|ExecShell|ExecShellWait|nsExec::\w+|nsis_tauri_utils::RunAsUser)\b/i.test(x));
  const cleanupCall = /^ExecWait\s+'"\$INSTDIR\\\$\{MAINBINARYNAME\}\.exe" --uninstall-orbitographer-data (settings|cache)' \$0$/;
  const expected=[/^ExecWait\s+'\$R1'/i,/WebView2|EdgeUpdate|\$6 /i,/RunAsUser\s+"\$INSTDIR\\\$\{MAINBINARYNAME\}\.exe"/i,cleanupCall];
  if (commands.some(x=>!expected.some(re=>re.test(x)))) fail('unexpected NSIS process invocation');
  const files=lines.map(x=>x.trim()).filter(x=>/^File\b/i.test(x));
  if (files.some(x=>!/THIRD-PARTY-NOTICES\.txt|MAINBINARYSRCPATH|WEBVIEW2(?:BOOTSTRAPPER|INSTALLER)PATH/.test(x))) {
    fail('unexpected NSIS file-install command');
  }
  if (['WEBVIEW2BOOTSTRAPPERPATH','WEBVIEW2INSTALLERPATH'].some(x=>define(x)))
    fail('unexpected embedded WebView2 binary');
  // NSIS creates the uninstaller from compiled uninstaller instructions at
  // installation time. This script is the exact makensis input from Tauri.
  // Checking both paths is stricter than looking for an impossible standalone
  // uninstall.exe in the compressed setup archive.
  const writes = lines.filter(x => /^\s*WriteUninstaller\s+["']\$INSTDIR\\uninstall\.exe["']\s*$/i.test(x));
  if (writes.length !== 1) fail('NSIS must create exactly one per-installation uninstaller under $INSTDIR');
  const uninstallSections = lines.filter(x => /^\s*Section\s+Uninstall\s*$/i.test(x));
  if (uninstallSections.length !== 1) fail('NSIS must contain exactly one uninstall section');
  const uninstallRemoval = lines.filter(x => /^\s*Delete\s+["']\$INSTDIR\\uninstall\.exe["']\s*$/i.test(x));
  if (uninstallRemoval.length !== 1) fail('NSIS uninstaller must remove its installed executable');
  const registrations = lines.filter(x => /^\s*WriteRegStr\s+SHCTX\s+"\$\{UNINSTKEY\}"\s+"UninstallString"\s+/i.test(x));
  if (registrations.length !== 1 || !registrations[0].includes('uninstall.exe')) {
    fail('NSIS uninstall registry entry must point to the generated uninstaller');
  }
  const [major, minor] = (version ?? '0.0.0').split('.').map(Number);
  if (major > 0 || minor >= 7) {
    if (/^\s*(?:RMDir\s+\/r\b|DeleteAppDataCheckbox)/im.test(source) || /\$DeleteAppDataCheckbox/.test(source))
      fail('Beta uninstall must preserve application-data namespaces');
    const cleanup = commands.map(command => cleanupCall.exec(command)?.[1]).filter(Boolean).sort();
    if (cleanup.join(',') !== 'cache,settings' ||
        !source.includes('${NSD_Uncheck} $CleanupSettings') || !source.includes('${NSD_Uncheck} $CleanupDefaultCache') ||
        !source.includes('Your exploration catalogues') || !source.includes('Keeps any cache in a custom folder.'))
      fail('Beta uninstall must offer independent, default-off scoped cleanup');
    const section = source.split(/^Section Uninstall\s*$/m)[1]?.split(/^SectionEnd\s*$/m)[0] ?? '';
    if (!/\$\{If\} \$UpdateMode <> 1\s+\$\{AndIf\} \$PassiveMode <> 1[\s\S]*?--uninstall-orbitographer-data settings[\s\S]*?--uninstall-orbitographer-data cache[\s\S]*?Delete "\$INSTDIR\\\$\{MAINBINARYNAME\}\.exe"/.test(section))
      fail('Beta upgrade and unattended uninstall must skip cleanup');
    const upgradePage = source.split(/^Function PageReinstall\s*$/m)[1]?.split(/^FunctionEnd\s*$/m)[0] ?? '';
    if (!/Pop \$R0\s+(?:;[^\n]*\n\s*)*\$\{If\} \$WixMode <> 1\s+\$\{AndIf\} \$R0 = 1\s+Abort\s+\$\{EndIf\}/.test(upgradePage))
      fail('Beta upgrades must bypass the previous NSIS uninstaller');
  }
  return {mode,version,identity:{product,binary,identifier},fileCommands:files.length,executionLevel:levels[0],
    uninstaller:{generatedOnInstall:true,sectionPresent:true,removesUninstaller:true,registryEntry:true}};
}
export function auditBetaInstaller({installer,targetDir,work,notices,dist = path.join(root,'dist'),retainInputs}) {
  if (!existsSync(installer)) fail('installer does not exist');
  // One canonical version: package.json drives the filename, NSIS and the UI.
  const version = JSON.parse(read(path.join(root,'package.json')).toString('utf8')).version;
  if (path.basename(installer) !== BETA.product+'_'+version+'_x64-setup.exe') {
    fail('installer filename does not match package.json version '+version);
  }
  if (!existsSync(notices)) fail('generated third-party notices missing');
  const rootsFromBuild = process.env.ORBITOGRAPHER_RELEASE_BUILD_ROOTS;
  const privacyRoots = rootsFromBuild ? JSON.parse(rootsFromBuild) : [];
  if (!Array.isArray(privacyRoots) || (rootsFromBuild && !privacyRoots.length) ||
      privacyRoots.some(item=>typeof item !== 'string' || !win.isAbsolute(item)))
    fail('invalid in-process build root inventory');
  // The compiler snapshot can add roots but cannot suppress independent discovery.
  if (process.platform === 'win32') {
    // Node can load this module through its real path even when an independent
    // replay is launched from a junction that points at the source checkout.
    const cwd = process.cwd();
    const checkout = path.relative(root,realpathSync.native(cwd)) === '' ? cwd : root;
    privacyRoots.push(...windowsReleasePathMappings({repo:checkout,targetDir}).map(({from})=>from));
    // An independent replay uses a copied target directory. Include the
    // packaging target within the original source checkout as well.
    const packageTarget = path.join(checkout,'.local','m7-beta','cargo-target');
    if (path.resolve(targetDir) !== packageTarget) {
      const physical = physicalRoot(packageTarget,realpathSync.native);
      privacyRoots.push(...windowsPrefixVariants(packageTarget),...windowsPrefixVariants(physical));
    }
  } else {
    privacyRoots.push(...[root,targetDir,homedir(),process.env.CARGO_HOME,process.env.RUSTUP_HOME].filter(Boolean));
  }
  const installerBytes = read(installer);
  const overlay = peOverlay(installerBytes);
  requireReleasePrivacy(installerBytes.subarray(0,overlay), 'installer PE stub', privacyRoots);
  const sevenzip=find7zip();
  const extracted=extract(installer,work,sevenzip);
  const loose=extracted.filter(x=>!x.relative.startsWith('$PLUGINSDIR/'));
  const names = new Set(loose.map(x=>x.relative));
  if (names.size!==looseExpected.size || [...names].some(n=>!looseExpected.has(n))) {
    fail('unexpected or missing loose installer files (expected application EXE and notices only)');
  }
  const extractedHashes = new Set();
  for (const f of extracted) {
    const ext=path.extname(f.relative).toLowerCase();
    const plugin=f.relative.startsWith('$PLUGINSDIR/');
    if (plugin && f.relative!=='$PLUGINSDIR/modern-wizard.bmp' && ext!=='.dll') {
      fail('unexpected NSIS plugin payload: '+f.relative);
    }
    if (blockedExtensions.test(f.relative)||journal.test(f.relative)) fail('blocked payload path: '+f.relative);
    if (raster.test(f.relative)&&f.relative!=='$PLUGINSDIR/modern-wizard.bmp')
      fail('unexpected loose image in installer: '+f.relative);
    const bytes=read(f.path);
    extractedHashes.add(digest(bytes));
    // Documentation screenshots are public-source docs only, never payload.
    if (documentationImageFor(bytes)) fail('documentation screenshot in installer payload: '+f.relative);
    verifyTextFile(f.relative,bytes);
    requireReleasePrivacy(bytes, plugin ? 'NSIS support resources' : 'installed application payload', privacyRoots);
  }
  auditNsisStream(installerBytes.subarray(overlay),sevenzip,work,privacyRoots,extractedHashes);
  const bundledNotices=read(path.join(work,'THIRD-PARTY-NOTICES.txt'));
  if (digest(bundledNotices)!==digest(read(notices))) fail('bundled notices differ from generated notices');
  const exe=read(path.join(work,BETA.binary));
  if (!exe.includes(Buffer.from(BETA.identifier))) fail('Beta executable lacks isolated app identifier');
  if (forbiddenIds.some(id=>exe.includes(Buffer.from(id)))) fail('Beta binary references a development or legacy installer identifier');
  const compiled=read(path.join(targetDir,'release',BETA.binary));
  const cargo=cargoBuildMatch(compiled,exe);
  const {codegenDir, ...embedded}=verifyEmbedded(targetDir,path.join(work,BETA.binary),
    path.join(work,'_decoded_review'),dist,privacyRoots);
  const nsisInput = path.join(targetDir,'release','nsis','x64','installer.nsi');
  const nsis=verifyNsis(nsisInput,version);
  if (retainInputs) {
    // Preserve the exact matching evidence even if Cargo later prunes its cache.
    // The generated NSIS input is private build evidence and must stay local.
    if (existsSync(retainInputs)) fail('audit replay directory must be new');
    const release = path.join(retainInputs,'target','release');
    const blobs = path.join(release,'build','orbitographer-audit','out','tauri-codegen-assets');
    const nsisDir = path.join(release,'nsis','x64');
    mkdirSync(release,{recursive:true});
    cpSync(codegenDir,blobs,{recursive:true});
    cpSync(dist,path.join(retainInputs,'dist'),{recursive:true});
    mkdirSync(nsisDir,{recursive:true});
    cpSync(nsisInput,path.join(nsisDir,'installer.nsi'));
    cpSync(path.join(targetDir,'release',BETA.binary),path.join(release,BETA.binary));
    cpSync(notices,path.join(retainInputs,'THIRD-PARTY-NOTICES.txt'));
  }
  const report={
    status:'AUDITED_NOT_RELEASED',version,installer:path.basename(installer),
    installerBytes:installerBytes.length,installerSha256:digest(installerBytes),
    exeSha256:digest(exe),noticesSha256:digest(bundledNotices),
    identity:BETA,entries:extracted.map(x=>x.relative).sort(),
    cargoExecutableMatch:cargo,embedded,nsis,
    privacy:{status:'PASS',installerContainers:1,compiledNsisHeaders:2,
      extractedFiles:extracted.length,embeddedFiles:embedded.embeddedFiles},
    note:'Unsigned local test only. No source rights review, install/uninstall test, or public release authorization.'
  };
  return report;
}
function main() {
  let installer=null,targetDir=null,work=null,notices=null,report=null,dist,retainInputs;
  for (let i=2;i<process.argv.length;i++) {
    const next=process.argv[i+1];
    if (process.argv[i]==='--installer'&&next) {installer=path.resolve(next);i++;}
    else if (process.argv[i]==='--target-dir'&&next) {targetDir=path.resolve(next);i++;}
    else if (process.argv[i]==='--work'&&next) {work=path.resolve(next);i++;}
    else if (process.argv[i]==='--notices'&&next) {notices=path.resolve(next);i++;}
    else if (process.argv[i]==='--report'&&next) {report=path.resolve(next);i++;}
    else if (process.argv[i]==='--dist'&&next) {dist=path.resolve(next);i++;}
    else if (process.argv[i]==='--retain-inputs'&&next) {retainInputs=path.resolve(next);i++;}
    else fail('usage: --installer FILE --target-dir DIR --work NEW_DIR --notices FILE --report FILE [--dist DIR] [--retain-inputs NEW_DIR]');
  }
  if (![installer,targetDir,work,notices,report].every(Boolean)) fail('all five arguments are required');
  const result=auditBetaInstaller({installer,targetDir,work,notices,dist,retainInputs});
  mkdirSync(path.dirname(report),{recursive:true});
  writeFileSync(report,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  console.log('Beta NSIS payload AUDIT PASS: '+result.installerSha256);
  console.log('Files: '+result.entries.length+'; embedded: '+result.embedded.embeddedFiles+
    '; full EDAstro rows: '+result.embedded.assetBoundary.nebulaRows);
}
if (process.argv[1] && existsSync(process.argv[1]) &&
    realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  try { main(); } catch (error) {
    const message = error instanceof Error && error.message.startsWith('Beta installer audit: ')
      ? error.message : 'Beta installer audit: could not read, decode or retain required audit evidence';
    console.error(message);
    process.exitCode=1;
  }
}
