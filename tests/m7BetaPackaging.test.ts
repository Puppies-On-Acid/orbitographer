import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { verifyNsis, activeNsisLines } from '../scripts/m7/audit-beta-installer.mjs';

const base = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
const overlay = JSON.parse(readFileSync(new URL('../src-tauri/tauri.beta.conf.json', import.meta.url), 'utf8'));

test('Beta NSIS is isolated from development and Alpha and uses per-user install', () => {
  assert.equal(base.identifier, 'dev.orbitographer.beta');
  assert.equal(base.productName, 'Orbitographer Beta');
  assert.equal(base.mainBinaryName, 'orbitographer-beta');
  assert.equal(overlay.identifier, base.identifier);
  assert.equal(overlay.productName, base.productName);
  assert.equal(overlay.mainBinaryName, base.mainBinaryName);
  assert.equal(overlay.bundle.active, true);
  assert.deepEqual(overlay.bundle.targets, ['nsis']);
  assert.equal(overlay.bundle.windows.nsis.installMode, 'currentUser');
  assert.equal(overlay.bundle.windows.webviewInstallMode.type, 'downloadBootstrapper');
  assert.equal(overlay.bundle.resources['../.local/m7-beta/THIRD-PARTY-NOTICES.txt'],
    'THIRD-PARTY-NOTICES.txt');
  assert.notEqual(base.identifier, 'dev.orbitographer.app');
  assert.notEqual(base.identifier, 'dev.orbitographer.alpha');
});

function fixture(text: string, callback: (filename: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), 'orr-m7-beta-nsis-'));
  try {
    const name = path.join(dir, 'installer.nsi');
    writeFileSync(name, text);
    callback(name);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const script = [
  '!define INSTALLMODE "currentUser"',
  '!define PRODUCTNAME "Orbitographer Beta"',
  '!define MAINBINARYNAME "orbitographer-beta"',
  '!define BUNDLEID "dev.orbitographer.beta"',
  'RequestExecutionLevel user',
  'File "${MAINBINARYSRCPATH}"',
  'File "/oname=THIRD-PARTY-NOTICES.txt" "THIRD-PARTY-NOTICES.txt"',
  'Section Install',
  'WriteUninstaller "$INSTDIR\\uninstall.exe"',
  'WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$INSTDIR\\uninstall.exe"',
  'SectionEnd',
  'Section Uninstall',
  'Delete "$INSTDIR\\uninstall.exe"',
  'SectionEnd'
].join('\n');

test('Beta NSIS verifier accepts only the intended current-user identity', () => fixture(script, filename => {
  const result = verifyNsis(filename);
  assert.equal(result.mode, 'currentUser');
  assert.equal(result.identity.identifier, 'dev.orbitographer.beta');
  assert.equal(result.executionLevel, 'user');
  assert.deepEqual(result.uninstaller, {
    generatedOnInstall: true, sectionPresent: true,
    removesUninstaller: true, registryEntry: true
  });
}));

test('Beta NSIS verifier rejects different app identifiers and elevated installs', () => {
  for (const changed of [
    script.replace('dev.orbitographer.beta', 'dev.orbitographer.alpha'),
    script.replace('RequestExecutionLevel user', 'RequestExecutionLevel admin'),
    script.replace('currentUser', 'perMachine'),
    script + '\nWriteRegStr HKLM "Software\\Test" "x" "y"',
    script + '\nFile "C:\\secrets\\private.zip"',
    script + '\nExec "malware.exe"'
  ]) fixture(changed, filename => assert.throws(() => verifyNsis(filename)));
});

test('Beta NSIS requires a runtime-generated uninstaller and proper uninstall registration', () => {
  const violations = [
    script.replace('WriteUninstaller', '; WriteUninstaller'),
    script.replace('WriteUninstaller "$INSTDIR\\uninstall.exe"', 'WriteUninstaller "$APPDATA\\uninstall.exe"'),
    script.replace('WriteUninstaller "$INSTDIR\\uninstall.exe"', 'WriteUninstaller "$INSTDIR\\uninstall.exe"\nWriteUninstaller "$INSTDIR\\uninstall.exe"'),
    script.replace('Section Uninstall', 'Section MissingUninstall'),
    script.replace('Delete "$INSTDIR\\uninstall.exe"', 'DetailPrint "No uninstall cleanup"'),
    script.replace('WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString"', 'DetailPrint'),
  ];
  for (const source of violations) {
    assert.notEqual(source, script, 'the negative fixture must change the script');
    fixture(source, filename => assert.throws(() => verifyNsis(filename)));
  }
});

test('installer payload expects only the EXE and notices; uninstaller is generated on install', () => {
  const audit = readFileSync(new URL('../scripts/m7/audit-beta-installer.mjs', import.meta.url), 'utf8');
  assert.match(audit, /const looseExpected = new Set\(\[BETA\.binary, 'THIRD-PARTY-NOTICES\.txt'\]\)/);
  assert.doesNotMatch(audit, /const looseExpected = new Set\([^\n]*uninstall\.exe/);
});

test('NSIS install-mode conditionals exclude inactive per-machine branch', () => {
  const text = [
    '!if "${INSTALLMODE}" == "perMachine"',
    'WriteRegStr HKLM "Software\\Test" "x" "y"',
    '!else',
    'WriteRegStr HKCU "Software\\Test" "x" "y"',
    '!endif'
  ].join('\n');
  const active = activeNsisLines(text, 'currentUser');
  assert.ok(active.some(line => line.includes('HKCU')));
  assert.ok(!active.some(line => line.includes('HKLM')));
});

test('Beta release gate never imports the private Alpha fingerprint validator', () => {
  const code = readFileSync(new URL('../scripts/m7/audit-beta-installer.mjs', import.meta.url),'utf8');
  assert.doesNotMatch(code, /check-installer-payload\.mjs|private-asset-fingerprints\.mjs|sourceArchiveHashes/);
  assert.match(code, /auditPublicAssets/);
  assert.match(code, /cargoBuildMatch/);
  assert.match(code, /verifyEmbedded/);
});

test('Beta audit-existing mode never rebuilds or overwrites a successfully produced installer', () => {
  const script = readFileSync(new URL('../scripts/m7/build-beta-installer.ps1', import.meta.url), 'utf8');
  assert.match(script, /param\([^\n]*\[switch\]\$AuditExisting\)/);
  assert.match(script, /if \(\$AuditExisting\) \{/);
  assert.match(script, /AuditExisting requires the existing installer/);
  assert.match(script, /Auditing existing unsigned Beta NSIS without rebuilding/);
  assert.match(script, /\} else \{\s*if \(Test-Path -LiteralPath \$installer\)/);
  assert.match(script, /Run "Audit actual NSIS payload, embedded assets and install script"/);
  assert.match(script, /Get-AuthenticodeSignature -LiteralPath \$installer/);
});

test('Beta installer compares scalar Rust version and MSVC host, not a PowerShell stdout array', () => {
  const script = readFileSync(new URL('../scripts/m7/build-beta-installer.ps1', import.meta.url), 'utf8');
  assert.match(script, /\$rust\s*=\s*\(& rustc\.exe -Vv \| Out-String\)\.Trim\(\)/);
  assert.match(script, /\$rustVersion\s*=\s*\(\[regex\]::Match\(\$rust,/);
  assert.match(script, /\$rustHost\s*=\s*\(\[regex\]::Match\(\$rust,/);
  assert.doesNotMatch(script, /\$rust\s+-notmatch/);
  assert.match(script, /x86_64-pc-windows-msvc/);
});
