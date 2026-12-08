#!/usr/bin/env node
/**
 * Beta NSIS payload verifier.
 * Runs only against an already-built, unsigned per-user Windows installer.
 * Uses approved application asset pins, NEVER private Quixel source scans.
 * Does not install, sign, upload, publish, merge or modify source files.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  if (!existsSync(name)) fail('required file missing: ' + name);
  return readFileSync(name);
}
function filesUnder(base) {
  const files = [];
  if (!existsSync(base)) fail('required directory missing: ' + base);
  const visit = dir => {
    for (const node of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, node.name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) fail('symlink in installer payload: ' + full);
      if (st.isDirectory()) visit(full);
      else if (st.isFile()) files.push({ path: full, relative: path.relative(base, full).split(path.sep).join('/') });
      else fail('unsupported payload entry: ' + full);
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
function extract(installer, folder) {
  if (existsSync(folder)) fail('audit extraction folder already exists; use a new isolated path: ' + folder);
  mkdirSync(folder, { recursive: true });
  const r = spawnSync(find7zip(), ['x','-y','-bso0','-bsp0','-o'+folder,installer],
    { encoding: 'utf8', maxBuffer: 1 << 25 });
  if (r.error || r.status !== 0) fail('NSIS extraction failed: ' + (r.stderr || r.stdout || String(r.error)));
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
function verifyEmbedded(targetDir, exe, decodedFolder) {
  const dist = filesUnder(path.join(root, 'dist'));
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
      const full = path.join(generatedDist,...file.relative.split('/'));
      mkdirSync(path.dirname(full), {recursive:true});
      writeFileSync(full,file.bytes, {flag:'wx'});
    }
    const result = auditPublicAssets(decodedFolder,'dist');
    if (result.derivedMaps!==30||result.detailTiles!==29||result.nebulaRows!==5875) {
      fail('executable lacks complete approved application resources');
    }
    return { embeddedFiles:mapped.length, assetBoundary:result };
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
export function auditBetaInstaller({installer,targetDir,work,notices}) {
  if (!existsSync(installer)) fail('installer does not exist');
  // One canonical version: package.json drives the filename, NSIS and the UI.
  const version = JSON.parse(read(path.join(root,'package.json')).toString('utf8')).version;
  if (path.basename(installer) !== BETA.product+'_'+version+'_x64-setup.exe') {
    fail('installer filename does not match package.json version '+version);
  }
  if (!existsSync(notices)) fail('generated third-party notices missing');
  const extracted=extract(installer,work);
  const loose=extracted.filter(x=>!x.relative.startsWith('$PLUGINSDIR/'));
  const names = new Set(loose.map(x=>x.relative));
  if (names.size!==looseExpected.size || [...names].some(n=>!looseExpected.has(n))) {
    fail('unexpected or missing loose installer files (expected application EXE and notices only): '+[...names].join(', '));
  }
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
    // Documentation screenshots are public-source docs only, never payload.
    if (documentationImageFor(bytes)) fail('documentation screenshot in installer payload: '+f.relative);
    verifyTextFile(f.relative,bytes);
  }
  const bundledNotices=read(path.join(work,'THIRD-PARTY-NOTICES.txt'));
  if (digest(bundledNotices)!==digest(read(notices))) fail('bundled notices differ from generated notices');
  const exe=read(path.join(work,BETA.binary));
  if (!exe.includes(Buffer.from(BETA.identifier))) fail('Beta executable lacks isolated app identifier');
  if (forbiddenIds.some(id=>exe.includes(Buffer.from(id)))) fail('Beta binary references a development or legacy installer identifier');
  const compiled=read(path.join(targetDir,'release',BETA.binary));
  const cargo=cargoBuildMatch(compiled,exe);
  const embedded=verifyEmbedded(targetDir,path.join(work,BETA.binary),path.join(work,'_decoded_review'));
  const nsis=verifyNsis(path.join(targetDir,'release','nsis','x64','installer.nsi'),version);
  const report={
    status:'AUDITED_NOT_RELEASED',version,installer:path.basename(installer),
    installerBytes:read(installer).length,installerSha256:digest(read(installer)),
    exeSha256:digest(exe),noticesSha256:digest(bundledNotices),
    identity:BETA,entries:extracted.map(x=>x.relative).sort(),
    cargoExecutableMatch:cargo,embedded,nsis,
    note:'Unsigned local test only. No source rights review, install/uninstall test, or public release authorization.'
  };
  return report;
}
function main() {
  let installer=null,targetDir=null,work=null,notices=null,report=null;
  for (let i=2;i<process.argv.length;i++) {
    const next=process.argv[i+1];
    if (process.argv[i]==='--installer'&&next) {installer=path.resolve(next);i++;}
    else if (process.argv[i]==='--target-dir'&&next) {targetDir=path.resolve(next);i++;}
    else if (process.argv[i]==='--work'&&next) {work=path.resolve(next);i++;}
    else if (process.argv[i]==='--notices'&&next) {notices=path.resolve(next);i++;}
    else if (process.argv[i]==='--report'&&next) {report=path.resolve(next);i++;}
    else fail('usage: --installer FILE --target-dir DIR --work NEW_DIR --notices FILE --report FILE');
  }
  if (![installer,targetDir,work,notices,report].every(Boolean)) fail('all five arguments are required');
  const result=auditBetaInstaller({installer,targetDir,work,notices});
  mkdirSync(path.dirname(report),{recursive:true});
  writeFileSync(report,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  console.log('Beta NSIS payload AUDIT PASS: '+result.installerSha256);
  console.log('Files: '+result.entries.length+'; embedded: '+result.embedded.embeddedFiles+
    '; full EDAstro rows: '+result.embedded.assetBoundary.nebulaRows);
}
if (process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {main();} catch(e) {console.error(e instanceof Error?e.message:String(e));process.exitCode=1;}
}
