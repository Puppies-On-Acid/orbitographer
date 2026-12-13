#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);
const targets = { linux: 'x86_64-unknown-linux-gnu', windows: 'x86_64-pc-windows-msvc' };
const cargoManifest = readFileSync(path.join(repo, 'src-tauri/Cargo.toml'), 'utf8');
const minimumRust = /^rust-version = "([0-9.]+)"$/m.exec(cargoManifest)?.[1];
const maximumRust = '1.100.1';

function stableParts(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) return null;
  return version.split('.').map(Number);
}

function compareVersions(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function validatePersonalRust(rustInfo, cargoInfo, target) {
  const rustVersion = /^rustc (\S+)/.exec(rustInfo)?.[1];
  const cargoVersion = /^cargo (\S+)/.exec(cargoInfo)?.[1];
  const rust = stableParts(rustVersion);
  const cargo = stableParts(cargoVersion);
  if (!rust || compareVersions(rust, stableParts(minimumRust)) < 0 || compareVersions(rust, stableParts(maximumRust)) > 0) {
    throw new Error(`use stable Rust ${minimumRust}–${maximumRust} (found ${rustVersion ?? 'unknown'})`);
  }
  if (!cargo || cargo[0] !== rust[0] || cargo[1] !== rust[1]) {
    throw new Error(`use stable Cargo from the same major/minor release as Rust ${rustVersion} (found ${cargoVersion ?? 'unknown'})`);
  }
  for (const [name, info] of [['rustc', rustInfo], ['Cargo', cargoInfo]]) {
    const host = /^host:\s+(\S+)/m.exec(info)?.[1];
    if (host !== target) throw new Error(`use native ${name} for ${target} (found ${host ?? 'unknown'})`);
  }
  return { rustVersion, cargoVersion };
}

function run(command, args, env, capture = false) {
  const result = spawnSync(command, args, { cwd: repo, env, ...(capture ? { encoding: 'utf8' } : { stdio: 'inherit' }) });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.status ?? result.signal})${capture ? `\n${result.stderr.trim()}` : ''}`);
  return result.stdout;
}

function build(platform, extraArgs) {
  const hostPlatform = process.platform === 'win32' ? 'windows' : process.platform;
  if (!(platform === 'linux' || platform === 'windows') || platform !== hostPlatform || process.arch !== 'x64') {
    throw new Error(`requires a native x86-64 ${platform ?? 'Windows or Linux'} environment`);
  }
  if (extraArgs.length) throw new Error('the standalone build does not take arguments');
  if (process.getuid?.() === 0) throw new Error('build and launch as a standard user');

  const target = targets[platform];
  const home = homedir();
  const cargoHome = process.env.CARGO_HOME || path.join(home, '.cargo');
  const flags = [`--remap-path-prefix=${home}=/build-home`, `--remap-path-prefix=${cargoHome}=/cargo`,
    `--remap-path-prefix=${repo}=/orbitographer`];
  // Encoded flags take precedence over Cargo's target rustflags. Keep the MSVC reproducible link setting.
  if (platform === 'windows') flags.push('-C', 'link-arg=/Brepro');
  const env = { ...process.env,
    CARGO_TARGET_DIR: path.join(repo, '.local', `${platform}-standalone`, 'cargo-target'),
    CARGO_PROFILE_RELEASE_STRIP: 'debuginfo', CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f'), RUSTC: 'rustc' };
  delete env.TAURI_CONFIG;

  const { rustVersion, cargoVersion } = validatePersonalRust(
    run('rustc', ['-Vv'], env, true), run('cargo', ['-Vv'], env, true), target);
  console.log(`Standalone toolchain: Rust ${rustVersion}, Cargo ${cargoVersion}, ${target}`);
  const cliPackage = path.join(repo, 'node_modules', '@tauri-apps', 'cli', 'package.json');
  if (!existsSync(cliPackage)) throw new Error('run npm ci --strict-allow-scripts first');
  const cli = path.resolve(path.dirname(cliPackage), require(cliPackage).bin.tauri);

  const privateAssetCheck = path.join(repo, 'scripts/check-asset-boundary.mjs');
  const checkPrivateAssets = phase => {
    if (existsSync(privateAssetCheck)) run(process.execPath, [privateAssetCheck, '--phase', phase, '--require-approved-assets'], env);
  };
  checkPrivateAssets('public');
  run('cargo', ['fetch', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--target', target], env);
  run(process.execPath, [cli, 'build', '--no-bundle', '--target', target, '--', '--locked'], env);
  checkPrivateAssets('dist');

  const configName = platform === 'linux' ? 'tauri.linux.conf.json' : 'tauri.conf.json';
  const config = require(path.join(repo, 'src-tauri', configName));
  const binaryName = config.mainBinaryName ?? /^name = "([^"]+)"$/m.exec(cargoManifest)?.[1];
  const release = path.join(env.CARGO_TARGET_DIR, target, 'release');
  const binary = path.join(release, binaryName + (platform === 'windows' ? '.exe' : ''));
  if (!existsSync(binary)) throw new Error(`expected executable was not built: ${binary}`);
  const notices = path.join(release, 'THIRD-PARTY-NOTICES.txt');
  const noticeArgs = platform === 'windows'
    ? ['scripts/m6/dependency-licenses.mjs', 'notices', '--out', notices]
    : ['scripts/linux/linux-notices.mjs', '--standalone', '--out-dir', release];
  run(process.execPath, noticeArgs, env);
  console.log(`Executable: ${binary}\nNotices: ${notices}`);
}

if (import.meta.main) {
  try { build(process.argv[2], process.argv.slice(3)); }
  catch (error) { console.error(`build-standalone: ${error.message}`); process.exitCode = 1; }
}
