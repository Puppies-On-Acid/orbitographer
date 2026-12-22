# Orbitographer

**The Living Atlas of Distant Worlds**

Orbitographer is an unofficial Windows desktop companion for *Elite Dangerous*. It turns the star systems recorded in your game journals into an interactive 3D orrery. Explore planets, stars, moons, rings and orbital relationships, revisit places you have discovered, and see how known bodies move over time.

Orbitographer runs locally. It reads your journal files without changing them, keeps its system catalogue in a local SQLite database, and does not need an online account, game-memory access or any other third-party apps. Optional community data from Spansh is off by default, and while it is off Orbitographer makes no network connection.

**[Download Beta v0.9.1](https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.9.1)** · [Installation guide](docs/INSTALL.md) · [What's New](WHATS_NEW.md) · [Roadmap](ROADMAP.md) · [Screenshot showcase](docs/SHOWCASE.md) · [Discord community](https://discord.gg/S6X4GTDMJr)

**Source code:** [Browse the released v0.9.1 source](https://github.com/Puppies-On-Acid/orbitographer/tree/v0.9.1) (the tagged source for the published installer) · [Browse latest reviewed development source](https://github.com/Puppies-On-Acid/orbitographer/tree/main). Contributors should start from `main`. See the [Living Stars Update highlights](WHATS_NEW.md#090---2026-12-20).

![Complex multi-star orrery](docs/images/showcase/hero-orrery.png)

## A closer look

| **Earth-like world** | **Ringed gas giant** |
| --- | --- |
| ![Earth-like world](docs/images/showcase/earthlike-world.png) | ![Ringed gas giant](docs/images/showcase/ringed-gas-giant.png) |

| **Green Gas Giant** | **Ringed Y-class brown dwarf** |
| --- | --- |
| ![Green Gas Giant](docs/images/showcase/green-gas-giant.png) | ![Ringed Y-class brown dwarf](docs/images/showcase/ringed-brown-dwarf.png) |

| **Black hole lensing** | **Nebula environment** |
| --- | --- |
| ![Black hole lensing](docs/images/showcase/black-hole.png) | ![Nebula environment](docs/images/showcase/nebula-environment.png) |

| **System Map** | **Galactic Records** |
| --- | --- |
| ![System Map](docs/images/showcase/system-map.png) | ![Galactic Records](docs/images/showcase/galactic-records.png) |

[View the complete screenshot showcase](docs/SHOWCASE.md).

## Install the Windows Beta

**[Read the installation guide](docs/INSTALL.md)** before installing. It explains how to download the installer from the [releases page](https://github.com/Puppies-On-Acid/orbitographer/releases), verify its SHA-256 checksum, install it for your Windows user, connect your journals and keep a backup of your catalogue.

The published Beta is an unsigned Windows x64 build, so Windows may show a security warning. The guide explains how to verify the download while leaving Windows security protections enabled. Orbitographer does not update itself.

How Orbitographer runs on your computer helps the Beta, and reports that it runs well are as welcome as problem reports. Use the [hardware and performance form](https://github.com/Puppies-On-Acid/orbitographer/issues/new?template=hardware_performance.yml).

## What you can explore

- Browse and search systems recorded in your journals.
- View multi-star systems, barycentres, planets, moons, belts and rings in 3D.
- Select a body to inspect its recorded properties, orbital information and values calculated from your journals, such as escape velocity, equilibrium temperature, tides and how large other bodies look from it.
- Pause, accelerate or seek simulation time, and follow a body along its orbit.
- Switch between linear and compressed orbital distances, and between physical and enlarged body sizes, and optionally keep distant planets and moons readable with adaptive body scaling.
- Explore living stars with illustrative granulation, starspots, prominences and flares, and class-specific looks from pulsating giants to neutron stars, plus modeled lighting, atmospheres, layered gas giants, nebulae and other visual details.
- Turn on science overlays: Hill spheres, Roche limits and lobes, Lagrange points and habitable-zone bands.
- Find 33 kinds of exploration discovery, inspect their evidence, set your own thresholds and compare personal Galactic Records, including 22 categories added in Beta 0.7.0.
- Identify catalogued, predicted and personally observed Green Gas Giants without treating predictions as confirmations.
- Use one Settings panel with an Overall Quality setting and adjustable interface text size, resizable panels, Focus mode, Back/Forward navigation, and a Body Inspector you can rearrange. New journal entries appear almost immediately. While following the current system, optionally inspect newly scanned or mapped planets and moons without moving the camera.
- Optionally fill gaps in your journals with community data from Spansh, clearly marked and never counted as scanned or discovered.
- Optionally save generated terrestrial, full-resolution gas and stellar materials locally to reduce repeated generation work. The cache is off by default; see the [installation guide](docs/INSTALL.md).

Some positions and appearances are illustrative when the journals do not provide enough information. Orbitographer distinguishes recorded values, calculations and approximations instead of presenting guesses as measurements. See [product scope](docs/product/vision-and-scope.md) and [orbital simulation](docs/architecture/orbital-simulation.md).

## Build and run on Windows

You need Windows 10 or 11, Git, Visual Studio C++ Build Tools, the WebView2 runtime, Node.js 24.21.0, npm 11.19.0 and Rust 1.98.1 with the MSVC toolchain. From a PowerShell window in your clone:

~~~powershell
npm.cmd ci
npm.cmd run check:all
npm.cmd run desktop
~~~

The native app lets you select your Elite Dangerous journal folder and the location for its local catalogue. To try the interface without importing personal journals, launch the browser preview with synthetic example systems:

~~~powershell
npm.cmd run dev
~~~

Experimental Linux source builds are also available for x86-64; see the [Linux source build guide](docs/development/linux-source-builds.md).

The source includes the assets required for the application build. For release highlights, see [What's New](WHATS_NEW.md); for the full version history, see the [changelog](CHANGELOG.md). For implementation details, see [system architecture](docs/architecture/system-architecture.md) and [validation](docs/quality/validation-plan.md). A packaged installer is not required to build and run from source. To reproduce the source corresponding to the published Beta, check out the `v0.9.1` tag or download that release’s **Source code** archive. The current `main` also includes post-release documentation and gallery updates.

## Community

Join the [official Orbitographer Discord community](https://discord.gg/S6X4GTDMJr) to share exploration discoveries, discuss astronomy and planetary science, get help, participate in beta testing and suggest improvements. GitHub remains the authoritative home for source code, releases and formal issue tracking. Report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md); never post raw journals, catalogue databases or sensitive information.

## Contributing

Bug reports, feature ideas and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before sending changes. Review the [code of conduct](CODE_OF_CONDUCT.md), [security policy](SECURITY.md) and [repository workflow](docs/REPOSITORY_WORKFLOW.md) as needed. Use synthetic or sanitized examples; never upload personal journals or credentials.

## Licence and credits

Orbitographer's original application code is licensed under **GNU GPL version 3 only** (`GPL-3.0-only`). See [LICENSE](LICENSE). Distributed builds must meet the GPLv3 corresponding-source requirements, including relevant build and installation scripts.

Third-party libraries, processed Fab/Quixel textures, EDAstro- and EDGGG-derived data and trademarks retain their own terms; they do **not** become GPL-licensed simply by appearing alongside the application. The repository includes 30 processed planetary composite maps, 29 processed detail tiles, the complete 5,875-entry derived EDAstro nebula catalogue and the 72-entry EDGGG confirmed Green Gas Giant catalogue. Original Quixel source scans and the original EDAstro CSV are not part of the application source.

Orbitographer credits **EDAstro, CMDR Orvidius and CMDR Marx** for nebula data, **EDGGG** (https://ed-ggg.github.io/edggg/) for confirmed Green Gas Giant catalogue data and prediction research, **EDDiscovery/EliteDangerousCore** for classification references, **Spansh** for optional community system data, and **Fab/Quixel** for licensed source materials used in processed planetary textures. Full terms, notices and credits are in [THIRD-PARTY.md](THIRD-PARTY.md). See the [trademark and branding notice](TRADEMARK.md) for how to identify independent forks.

*Elite Dangerous* is a Frontier Developments game. Orbitographer is an independent fan-made companion and is not affiliated with, sponsored by or endorsed by Frontier Developments.
