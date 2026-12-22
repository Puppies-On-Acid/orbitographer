# Personal Windows and Linux source builds

Build Orbitographer Beta directly from source on x86-64 Windows or Linux. Use a local filesystem, including the Linux filesystem inside WSL2. The standalone executable uses your system's native libraries. Official Windows installers and Debian packages have separate build and qualification procedures.

## Supported sources

The build checks its source files before compiling and accepts these three sources:

- A Git clone of a release tag from the public repository. Replace `vX.Y.Z` with the release you want.

  ```
  git clone --branch vX.Y.Z https://github.com/Puppies-On-Acid/orbitographer.git
  ```

- A release's **Source code (zip)** or **Source code (tar.gz)** download, for releases after v0.9.0.
- An extracted Corresponding Source archive, when one is provided with the release.

A copy of a Git checkout without its `.git` folder is not a supported source.

**v0.9.0 downloads.** The v0.9.0 **Source code** downloads stop with `source phase must run inside the curated public Git checkout`. Clone the release tag instead. Alternatively, with Git installed, run these two commands in the extracted folder before building:

```
git init -q
git add -A
```

## Shared toolchain

- **Node.js and npm.** Personal builds support stable Node.js **24.21.0–24.24.0** or **26.7.0–26.15.0**, with npm **11.19.0–11.21.3**, inclusive. Prefer **26.15.0**, or **24.24.0** if you use the Node 24 LTS line. Earlier compatible releases lack some fixes from these security updates. Check both `node -v` and `npm -v`, since they follow separate release cycles. [Node.js 26.15.0 security release](https://nodejs.org/en/blog/release/v26.15.0) · [Node.js 24.24.0 security release](https://nodejs.org/en/blog/release/v24.24.0)
- **Rust and Cargo.** Use stable Rust **1.97.1–1.100.1**, inclusive, with stable Cargo from the same major/minor line. Prefer **1.100.1**. From the source directory, `rustc -Vv` and `cargo -Vv` report the versions and native host. Both should report `x86_64-pc-windows-msvc` on Windows or `x86_64-unknown-linux-gnu` on Linux. Distribution-provided tools work when both executables come from a compatible installation on `PATH`. If using rustup, either use the repository's 1.98.1 default or select an installed version for the build session as shown below. [Rust 1.100.1 release](https://blog.rust-lang.org/2026/11/27/Rust-1.100.1/) · [rustup overrides](https://rust-lang.github.io/rustup/overrides.html)
- **Official release pins.** The Windows installer and Debian reproduction scripts require exactly Node.js **24.21.0**, npm **11.19.0**, and Rust **1.98.1**. The Debian package uses the qualified Ubuntu 22.04 build baseline and includes a desktop entry and package metadata.

## Windows prerequisites and build

Use x64 Windows 10 or 11 with Microsoft Edge WebView2, Visual Studio Build Tools with the Desktop development with C++ workload, and a Windows SDK. Open PowerShell or a Developer PowerShell for your Visual Studio installation in the source directory. [Tauri Windows prerequisites](https://v2.tauri.app/start/prerequisites/#windows)

Choose a short source path, such as `C:\src\orb`. If MSVC reports `LNK1104` for an existing Rust library, retry from a shorter path. Cargo 1.100's intermediate layout can push deeply nested linker input paths beyond the MSVC limit. [Cargo build cache](https://doc.rust-lang.org/cargo/reference/build-cache.html) · [MSVC linker path limits](https://learn.microsoft.com/en-us/cpp/build/reference/linking)

If using rustup and choosing 1.100.1, select it before building. A session override reaches both Cargo and the compiler called by Tauri.

```powershell
rustup toolchain install 1.100.1 --profile minimal
$env:RUSTUP_TOOLCHAIN = '1.100.1'
```

```powershell
npm.cmd ci --strict-allow-scripts
npm.cmd run build:windows
& .\.local\windows-standalone\cargo-target\x86_64-pc-windows-msvc\release\orbitographer-beta.exe
```

Public sources use the Beta identity. A private development checkout uses its existing development identity and produces `orbitographer.exe` in that same output directory. The executable uses the normal Windows profile directories for its application identity.

## Linux prerequisites

- **Arch Linux, CachyOS and derivatives with equivalent repositories (such as up-to-date EndeavourOS).** Update through your distribution's package manager before installing dependencies. On Arch and CachyOS, use `pacman` with the distribution's configured repositories.

  ```bash
  sudo pacman -Syu
  sudo pacman -S --needed base-devel pkgconf webkit2gtk-4.1 gtk3 librsvg openssl curl wget file xdotool appmenu-gtk-module libappindicator
  ```

  `base-devel` supplies compiler and linker tools. `pkgconf` provides `pkg-config`. WebKitGTK **4.1** provides JavaScriptCoreGTK 4.1 and depends on libsoup 3. GTK 3 supplies the application's native folder chooser. Arch packages the GTK 3 AppIndicator library as `libappindicator`. [Tauri Linux prerequisites](https://v2.tauri.app/start/prerequisites/) · [Arch WebKitGTK 4.1](https://archlinux.org/packages/extra/x86_64/webkit2gtk-4.1/) · [Arch GTK 3](https://archlinux.org/packages/extra/x86_64/gtk3/) · [Arch libappindicator](https://archlinux.org/packages/extra/x86_64/libappindicator/) · [CachyOS repositories](https://wiki.cachyos.org/features/optimized_repos/)

- **Ubuntu 22.04 LTS (Jammy).** Enable `jammy-updates` for current WebKitGTK 4.1 packages.

  ```bash
  sudo apt-get update
  sudo apt-get install build-essential pkg-config curl wget file libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev libayatana-appindicator3-dev libxdo-dev
  ```

- **Arch and CachyOS toolchain selection.** Check both `node -v` and `npm -v`. Arch's `nodejs-lts-krypton` follows Node 24 LTS, `nodejs` follows the distribution's default release, and `npm` follows its own release cycle. If the repository versions are outside the supported ranges, use a user-level version manager or upstream Node binary with a separately selected npm 11. Keep the system packages available for other applications. [Arch Node.js LTS](https://archlinux.org/packages/extra/x86_64/nodejs-lts-krypton/) · [Arch Node.js](https://archlinux.org/packages/extra/x86_64/nodejs/) · [Arch npm](https://archlinux.org/packages/extra/any/npm/)
- **Rust on Arch and CachyOS.** Check the installed `rustc` and `cargo` versions before choosing between the distribution's Rust package and a rustup-managed version. If both system tools already meet the shared requirements, keep their directory ahead of any rustup shims. Linux builds use the native Linux standard library. [Arch Rust package](https://archlinux.org/packages/extra/x86_64/rust/) · [Arch rustup](https://archlinux.org/packages/extra/x86_64/rustup/)

## Build and launch

Run these commands from the source root. If choosing a Rust version through rustup, run `rustup toolchain install 1.100.1 --profile minimal` and `export RUSTUP_TOOLCHAIN=1.100.1` before the build.

```bash
npm ci --strict-allow-scripts
npm run build:linux
./.local/linux-standalone/cargo-target/x86_64-unknown-linux-gnu/release/orbitographer-beta
```

Both build commands use the npm and Cargo lockfiles, validate the included runtime assets, compile the production frontend and run Tauri with `--no-bundle` and Cargo with `--locked`. The build remaps local build paths, strips debug information and writes `THIRD-PARTY-NOTICES.txt` beside the executable. Keep `LICENSE` and `THIRD-PARTY.md` with the source. If you redistribute binaries, follow GPLv3 Section 6 for Corresponding Source, preserve copyright and licence notices, and respect the separate terms and permissions for incorporated assets. [GPLv3](https://www.gnu.org/licenses/gpl-3.0.html#section6)

For a journal-free rendering check, use the built-in demo. Run in a graphical Wayland or X11 session with working WebGL 2. The application uses the same `dev.orbitographer.beta` user directories as the Debian package. For an isolated test, use separate `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_CACHE_HOME` directories on a local filesystem.

## Troubleshooting and verification scope

- `EBADENGINE` means the active Node.js or npm version fails an engine requirement. Check which executables your shell resolved and compare their versions with the supported ranges. Keep `engine-strict` and the pinned `allowScripts` entry for esbuild. An `npm ci` failure concerning an unapproved lifecycle script warrants checking the source download and lockfile. [npm ci documentation](https://docs.npmjs.com/cli/v11/commands/npm-ci)
- A missing `webkit2gtk-4.1`, `javascriptcoregtk-4.1`, `libsoup-3.0` or `gtk+-3.0` build dependency can be checked with `pkg-config --modversion webkit2gtk-4.1 javascriptcoregtk-4.1 libsoup-3.0 gtk+-3.0`. Install the development packages listed for your distro. WebKitGTK 4.0 and 6.0 use different interfaces.
- For startup or blank-window failures, launch from a terminal and record the GPU driver, WebKitGTK version and `XDG_SESSION_TYPE`. GTK normally selects the desktop backend. To compare with XWayland, use `GDK_BACKEND=x11` for a single launch if XWayland is available. Use equivalent Wayland and X11 evidence when reporting rendering or folder chooser behavior.
- A CachyOS tester reported compiling and launching an earlier archive under KDE Plasma/Wayland (kernel `7.3.8-1`) after adapting the build instructions. The revised workflow's Arch and CachyOS prerequisites are based on published documentation. Extended native desktop, GPU, cache and Elite Dangerous/Proton qualification remains pending.
- The compatibility matrix pairs each Node.js endpoint (24.21.0, 24.24.0, 26.7.0 and 26.15.0) with npm 11.19.0 and 11.21.3 on Windows and Ubuntu 22.04 WSL2. The Rust checks use 1.97.1, 1.98.1, 1.99.1 and 1.100.1 with the native Windows and Linux targets. Intervening stable versions are supported based on semantic-version compatibility.
