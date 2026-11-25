# Orbitographer

**The Living Atlas of Distant Worlds**

Orbitographer is an unofficial Windows-first Elite Dangerous exploration companion. It reads local game journals to display an interactive, animated 3D model of discovered star systems.

## Technical stack

Tauri 2, Rust, SQLite, React, TypeScript and Three.js. The application runs locally, without game-process access or an online account.

The public-beta application includes 30 derived planetary maps, 29 processed detail tiles, two asset manifests, and the complete validated 5,875-entry EDAstro-derived nebula catalogue. Original Quixel source scans and archives, and the original EDAstro CSV, are not included.

## Development on Windows

Install Node.js 24.21.0, npm 11.19.0, Rust 1.98.1 with MSVC toolchain, Visual Studio C++ Build Tools, WebView2, and Git.

    npm.cmd ci
    npm.cmd run check:all
    npm.cmd run desktop

The native app can import your Elite Dangerous journal folder. A browser-only preview with synthetic example systems is available through npm.cmd run dev.

See [product scope](docs/product/vision-and-scope.md) and [system architecture](docs/architecture/system-architecture.md).

## Repository and participation

The source is being prepared for a public beta. The repository remains **private** until the owner separately approves a visibility change, and no public installer or release has been published. Community contributions are not open yet; maintainers will announce when they are.

Read the [contribution guidelines](CONTRIBUTING.md), [code of conduct](CODE_OF_CONDUCT.md), [security policy](SECURITY.md), [publication boundary](docs/PUBLICATION_BOUNDARY.md), and [repository workflow](docs/REPOSITORY_WORKFLOW.md) for source-review and future community-PR expectations.

## Source licence

Original Orbitographer application source code is licensed under the **GNU General Public License version 3 only** (`GPL-3.0-only`). Read the complete [GPLv3 licence](LICENSE). Third-party dependencies, approved processed Fab textures, EDAstro-derived catalogue and Frontier intellectual property are **not relicensed under GPL** simply by appearing in the repository. See [Third-party credits and asset rights](THIRD-PARTY.md) for applicable terms and exact-source attributions.

When distributing a built version, provide recipients with the corresponding source for that version (including build/install scripts) under the GPLv3 requirements. This source repository contains the curated build inputs; see the Windows development commands above. The private development Git history, raw Quixel source scans and original EDAstro CSV are not part of the released codebase.

Contributors should submit changes to the public repository by pull request and retain relevant copyright/attribution notices. This document does not itself authorize publishing an installer or switching repository visibility; those actions require owner review.

## Credits

Elite Dangerous is a Frontier Developments game. Orbitographer is not affiliated with or endorsed by Frontier Developments.

Nebula catalogue: **EDAstro, CMDR Orvidius and CMDR Marx**. Planet classification reference adaptations: **EDDiscovery/EliteDangerousCore**, under Apache License 2.0. Processed planetary surfaces: **Fab/Quixel Standard-licensed materials**. Icon: **owner-created ringed-planet composition** with approved AI-assisted variations. See [full credits](THIRD-PARTY.md).
