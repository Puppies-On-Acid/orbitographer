#!/usr/bin/env bash
# Issue #166: build and audit the EXPERIMENTAL native Linux Debian package
# (x86-64) from a clean, locked Git checkout OR an extracted GPL Corresponding
# Source archive. Local tooling only: it never installs the package, signs,
# uploads, publishes or runs as root.
#
# Baseline: Ubuntu 22.04 (GLIBC 2.35, WebKitGTK 4.1). The Windows packaging
# (tauri.alpha.conf.json, M7 Beta NSIS) is separate. Tauri loads the shared
# Linux config automatically. This script selects the Debian overlay and
# uses a dedicated Cargo target directory.
#
# Usage: scripts/linux/build-deb.sh [--deb-version <ver>] [--maintainer "<Name <email>>"]
#                                   [--skip-install] [--allow-dirty] [--clean-target]
#                                   [--lifecycle-simulation] [--version-override <semver>]
#   --deb-version           Debian package version independent of application SemVer:
#                           plain X.Y.Z (e.g. 0.8.0) or experimental tester X.Y.Z~testN
#                           (e.g. 0.8.0~test1, 0.8.0~test2, 0.8.0~test3). Verified with
#                           `dpkg --compare-versions`. Defaults to package.json version.
#   --maintainer            Debian control Maintainer field (`Name <user@domain>`).
#                           Defaults to bundle.publisher in src-tauri/tauri.linux.deb.conf.json
#                           (`Orbitographer <orbitographer@gmail.com>`).
#   --skip-install          reuse node_modules from an earlier `npm ci` of this tree
#   --allow-dirty           permit uncommitted tracked/untracked changes (dev only;
#                           marks `distributable=false`)
#   --clean-target          remove the entire Linux Cargo target dir before building
#   --lifecycle-simulation  INTERNAL LIFECYCLE TESTING ONLY (e.g. upgrade-ordering
#                           test2/final simulations; marks `distributable=false`)
#   --version-override      LIFECYCLE TESTING ONLY: override the Tauri app SemVer
#                           (marks `distributable=false`)
set -euo pipefail

fail() { echo "build-deb: $*" >&2; exit 1; }

skip_install=0
allow_dirty=0
clean_target=0
lifecycle_simulation=0
deb_version=""
maintainer_override=""
version_override=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-install) skip_install=1 ;;
    --allow-dirty) allow_dirty=1 ;;
    --clean-target) clean_target=1 ;;
    --lifecycle-simulation) lifecycle_simulation=1 ;;
    --deb-version)
      [[ $# -ge 2 ]] || fail "--deb-version needs a value"
      deb_version="$2"; shift ;;
    --maintainer)
      [[ $# -ge 2 ]] || fail "--maintainer needs a value"
      maintainer_override="$2"; shift ;;
    --version-override)
      [[ $# -ge 2 ]] || fail "--version-override needs a value"
      version_override="$2"; shift ;;
    -h|--help) sed -n '2,31p' "$0"; exit 0 ;;
    *) fail "unknown argument: $1" ;;
  esac
  shift
done

if [[ -n "$version_override" && ! "$version_override" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]; then
  fail "--version-override must be a semantic version, got: $version_override"
fi
if [[ -n "$deb_version" && -n "$version_override" ]]; then
  fail "use either --deb-version or --version-override, not both"
fi

[[ "$(id -u)" -ne 0 ]] || fail "refusing to build as root"
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || fail "requires Linux x86_64"
# shellcheck disable=SC1091
. /etc/os-release
[[ "${ID:-}" == ubuntu && "${VERSION_ID:-}" == 22.04 ]] \
  || fail "build baseline is Ubuntu 22.04 (GLIBC 2.35); found ${PRETTY_NAME:-unknown}"
glibc="$(getconf GNU_LIBC_VERSION | awk '{print $2}')"
[[ "$glibc" == 2.35 ]] || fail "build baseline is GLIBC 2.35; found $glibc"

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tree_root="$(cd "$script_dir/../.." && pwd)"
cd "$tree_root"

build_mode="git"
dirty=false
if git rev-parse --is-inside-work-tree >/dev/null 2>&1 && [[ "$(git rev-parse --show-toplevel)" == "$tree_root" ]]; then
  repo="$tree_root"
  source_sha="$(git rev-parse HEAD)"
  # Untracked, non-ignored files count too: Vite copies anything in public/
  # into dist/, and dist/ is embedded in the executable.
  if [[ -n "$(git status --porcelain --untracked-files=all)" ]]; then
    [[ "$allow_dirty" -eq 1 ]] || fail "uncommitted or untracked (non-ignored) files present; commit/remove them or pass --allow-dirty"
    dirty=true
  fi
elif [[ -f "$tree_root/CORRESPONDING-SOURCE.json" ]]; then
  build_mode="source-archive"
  repo="$tree_root"
  source_sha="$(node -p "JSON.parse(require('fs').readFileSync('./CORRESPONDING-SOURCE.json','utf8')).sourceSha || 'unknown'")"
else
  fail "must run inside a Git checkout or an extracted Orbitographer Corresponding Source archive"
fi

app_version="$(node -p "require('./package.json').version")"
[[ "$app_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "package.json version must be plain X.Y.Z, got $app_version"
expect_version="${deb_version:-${version_override:-$app_version}}"

command -v dpkg-deb > /dev/null || fail "dpkg-deb is required"
command -v dpkg > /dev/null || fail "dpkg is required"

if [[ -z "$version_override" ]]; then
  if [[ "$expect_version" =~ ^([0-9]+\.[0-9]+\.[0-9]+)~test([1-9][0-9]*)$ ]]; then
    base_version="${BASH_REMATCH[1]}"
    dpkg --compare-versions "$expect_version" lt "$base_version" \
      || fail "dpkg ordering check failed: $expect_version is not lt $base_version"
  elif [[ ! "$expect_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    fail "--deb-version must be plain X.Y.Z or X.Y.Z~testN (N >= 1), got: $expect_version"
  fi
fi

deb_config=src-tauri/tauri.linux.deb.conf.json
config_maintainer="$(node -p 'require("./" + process.argv[1]).bundle.publisher || ""' "$deb_config")"
effective_maintainer="${maintainer_override:-$config_maintainer}"
maintainer_email_present=false
if [[ -n "$maintainer_override" ]]; then
  node -e '
    import("./scripts/linux/audit-deb.mjs").then(({ maintainerHasEmail }) => {
      if (!maintainerHasEmail(process.argv[1])) {
        console.error("build-deb: --maintainer must be \"Name <user@domain>\" with a real non-placeholder e-mail");
        process.exit(1);
      }
    });
  ' "$maintainer_override"
  maintainer_email_present=true
elif node -e '
  import("./scripts/linux/audit-deb.mjs").then(({ maintainerHasEmail }) => {
    process.exit(maintainerHasEmail(process.argv[1]) ? 0 : 1);
  });
' "$effective_maintainer"; then
  maintainer_email_present=true
fi

non_distributable_reasons=()
[[ "$dirty" == true ]] && non_distributable_reasons+=("dirty-tree")
[[ "$lifecycle_simulation" -eq 1 ]] && non_distributable_reasons+=("lifecycle-simulation")
[[ -n "$version_override" ]] && non_distributable_reasons+=("lifecycle-version-override")
[[ "$maintainer_email_present" == false ]] && non_distributable_reasons+=("maintainer-email-pending")
if [[ -z "$deb_version" && -z "$version_override" && "$app_version" == "0.7.0" ]]; then
  non_distributable_reasons+=("internal-0.7.0-dev-version")
fi
distributable=true
[[ ${#non_distributable_reasons[@]} -gt 0 ]] && distributable=false

# Toolchain pins shared with the Windows release tooling.
want_node="$(tr -d '[:space:]' < .node-version)"
want_npm="$(node -p '/^npm@([0-9]+\.[0-9]+\.[0-9]+)$/.exec(require("./package.json").packageManager)[1]')"
want_rust="$(sed -n 's/^channel *= *"\([^"]*\)".*/\1/p' rust-toolchain.toml)"
node_v="$(node -v | sed 's/^v//')"
npm_v="$(npm -v)"
rust_vv="$(rustc -Vv)"
rust_v="$(sed -n 's/^rustc \([^[:space:]]*\).*/\1/p' <<< "$rust_vv")"
rust_host="$(sed -n 's/^host: *//p' <<< "$rust_vv")"
echo "Toolchains: Node $node_v, npm $npm_v, rustc $rust_v, host $rust_host"
[[ "$node_v" == "$want_node" && "$npm_v" == "$want_npm" && "$rust_v" == "$want_rust" \
   && "$rust_host" == x86_64-unknown-linux-gnu ]] \
  || fail "toolchain mismatch: expected Node $want_node, npm $want_npm, rustc $want_rust, host x86_64-unknown-linux-gnu"

out="$repo/.local/linux-deb"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$out"
log="$out/build-$stamp.log"
exec > >(tee -a "$log") 2>&1
echo "Source $source_sha (mode=$build_mode, dirty=$dirty, app=$app_version, deb=$expect_version), started $stamp"

if [[ "$skip_install" -eq 0 ]]; then
  npm ci --no-audit --no-fund
fi
tauri_cli="$(node -p "require('@tauri-apps/cli/package.json').version")"

npm run audit:licenses:linux
private_repo=0
if [[ -f "$repo/scripts/check-asset-boundary.mjs" && -f "$repo/scripts/m6/private-asset-fingerprints.mjs" ]]; then
  private_repo=1
  node scripts/check-asset-boundary.mjs --phase public --require-approved-assets
else
  node scripts/m7/check-public-assets.mjs --phase source
fi
node scripts/linux/linux-notices.mjs --out-dir "$out"

export CARGO_TARGET_DIR="$out/cargo-target"
if [[ "$clean_target" -eq 1 ]]; then
  rm -rf "$CARGO_TARGET_DIR"
fi
# Clear stale orbitographer codegen build folders while keeping dependency cache.
rm -rf "$CARGO_TARGET_DIR/release/build/orbitographer-"* "$CARGO_TARGET_DIR/release/bundle/deb"

# Never embed local paths (home directory, user name, checkout location) in
# the executable: dependency panic locations otherwise carry the absolute
# Cargo registry path. The auditor rejects any remaining /home/ or /root/ text.
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
# rustc applies the last matching prefix, so the general $HOME mapping comes first.
export RUSTFLAGS="--remap-path-prefix=$HOME=/build-home --remap-path-prefix=$cargo_home=/cargo --remap-path-prefix=$repo=/orbitographer"
# Strip DWARF debug information but keep the symbol table, so panic
# backtraces from testers stay readable (see the packaging review).
export CARGO_PROFILE_RELEASE_STRIP=debuginfo

configs=(--config "$deb_config")
if [[ -n "$version_override" ]]; then
  configs+=(--config "{\"version\":\"$version_override\"}")
fi
npx --no-install tauri build --bundles deb "${configs[@]}" -- --locked

if [[ "$private_repo" -eq 1 ]]; then
  node scripts/check-asset-boundary.mjs --phase dist --require-approved-assets
else
  node scripts/m7/check-public-assets.mjs --phase dist
fi

shopt -s nullglob
debs=("$CARGO_TARGET_DIR"/release/bundle/deb/*.deb)
[[ ${#debs[@]} -eq 1 ]] || fail "expected exactly one .deb, found ${#debs[@]}"
tauri_version="${version_override:-$app_version}"
# Debian file-name convention (Tauri names it after the product, with a space).
deb="$out/orbitographer-beta_${expect_version}_amd64.deb"

if [[ "$expect_version" != "$tauri_version" || -n "$effective_maintainer" ]]; then
  repack="$out/repack-$stamp"
  rm -rf "$repack"
  dpkg-deb -R "${debs[0]}" "$repack"
  node -e '
    const fs = require("fs");
    const [ctrlPath, debVer, maint] = process.argv.slice(1);
    let text = fs.readFileSync(ctrlPath, "utf8");
    const vRe = /^Version: .*$/m;
    if (!vRe.test(text)) throw new Error("DEBIAN/control lacks Version field");
    text = text.replace(vRe, "Version: " + debVer);
    if (maint) {
      const mRe = /^Maintainer: .*$/m;
      if (!mRe.test(text)) throw new Error("DEBIAN/control lacks Maintainer field");
      text = text.replace(mRe, "Maintainer: " + maint);
    }
    fs.writeFileSync(ctrlPath, text, "utf8");
  ' "$repack/DEBIAN/control" "$expect_version" "$effective_maintainer"
  rm -f "$deb"
  dpkg-deb --root-owner-group -Zgzip -b "$repack" "$deb"
  rm -rf "$repack"
else
  cp "${debs[0]}" "$deb"
fi

audit_args=(
  --deb "$deb"
  --target-dir "$CARGO_TARGET_DIR"
  --notices-dir "$out"
  --expect-version "$expect_version"
  --work "$out/audit-$stamp"
  --report "$out/deb-audit-$stamp.json"
  --forbid-text "$repo"
  --forbid-text "$HOME"
)
[[ "$private_repo" -eq 1 ]] && audit_args+=(--require-private-checks)
[[ "$distributable" == true ]] && audit_args+=(--require-distributable)
[[ -n "$version_override" ]] && audit_args+=(--allow-lifecycle-version)

node scripts/linux/audit-deb.mjs "${audit_args[@]}"

reasons_csv="$(IFS=,; echo "${non_distributable_reasons[*]-}")"
node -e '
const fs = require("fs");
const [
  manifest, mode, sha, dirty, appVer, debVer, override, maint, maintEmail,
  nodeV, npmV, rustV, tauriV, deb, audit, log, skip, distributable, reasonsCsv
] = process.argv.slice(1);
const report = JSON.parse(fs.readFileSync(audit, "utf8"));
const reasons = reasonsCsv ? reasonsCsv.split(",") : [];
fs.writeFileSync(manifest, JSON.stringify({
  kind: "orbitographer-linux-deb-build",
  buildMode: mode,
  auditMode: report.auditMode,
  sourceSha: sha,
  dirty: dirty === "true",
  appVersion: appVer,
  debVersion: debVer,
  versionKind: report.versionKind,
  versionOverride: override || null,
  maintainer: report.control.Maintainer,
  maintainerEmailPresent: maintEmail === "true",
  skippedNpmCi: skip === "1",
  distributable: distributable === "true",
  nonDistributableReasons: reasons,
  baseline: { os: "Ubuntu 22.04", glibc: "2.35" },
  toolchain: { node: nodeV, npm: npmV, rustc: rustV, tauriCli: tauriV },
  strip: "debuginfo",
  package: report.package,
  executable: { bytes: report.executable.bytes, sha256: report.executable.sha256, maxGlibc: report.executable.maxGlibc },
  audit,
  log
}, null, 2) + "\n");
' "$out/deb-build-$stamp.json" "$build_mode" "$source_sha" "$dirty" "$app_version" "$expect_version" \
  "$version_override" "$maintainer_override" "$maintainer_email_present" \
  "$node_v" "$npm_v" "$rust_v" "$tauri_cli" "$deb" "$out/deb-audit-$stamp.json" "$log" \
  "$skip_install" "$distributable" "$reasons_csv"

echo "Package: $deb"
echo "SHA-256: $(sha256sum "$deb" | awk '{print $1}')  Size: $(stat -c %s "$deb") bytes"
echo "Manifest: $out/deb-build-$stamp.json"
if [[ "$distributable" != true ]]; then
  echo "NOT DISTRIBUTABLE: ${non_distributable_reasons[*]} (see manifest)"
fi
