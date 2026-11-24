# Orbitographer — The Living Atlas of Distant Worlds

**Orbitographer** is an unofficial, Windows-first exploration orrery for *Elite Dangerous*. It is designed to turn locally recorded game journals into an interactive, scientifically grounded 3D atlas of visited star systems.

> **Repository status: private public-beta preparation.** This repository is a new, clean-history destination for a future open-source beta. The application source has **not yet been curated or imported** here. This repository currently does not provide a buildable application or a public download.

## Project direction

Orbitographer uses Tauri 2, Rust, React, TypeScript and Three.js. The intended public application reads Elite Dangerous journals directly, caches discovered systems locally and visualizes orbital relationships, barycentres and celestial bodies. Recorded facts, computed positions and illustrative rendering must remain distinguishable. Exact Elite Dangerous 64-bit identifiers must never be rounded through JavaScript numbers.

Windows is the first supported platform. macOS and Linux are not part of the initial public beta.

## Project status and participation

The repository remains private during source selection, third-party rights review and Windows verification. Issues, pull requests and builds will be enabled for community participation when the reviewed public source and contributor instructions are ready.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the intended contribution process and [docs/PUBLICATION_BOUNDARY.md](docs/PUBLICATION_BOUNDARY.md) for the source and asset publication rules.

## Licensing and attribution

**An open-source licence for Orbitographer-owned code has not yet been selected.** Until a licence is explicitly added, the appearance of source files in this repository does not itself grant reuse rights. Contributors should not submit code until the repository is explicitly opened for contributions under a stated licence.

Third-party software, datasets, artwork and trademarks have their own applicable rights; they are not automatically covered by a future Orbitographer source-code licence.

Orbitographer is an independent community project. It is not affiliated with, endorsed by or sponsored by Frontier Developments. *Elite Dangerous* and associated marks are the property of their respective owners.

## Releases

No public beta installer or release is published from this repository yet. Future Windows installers will be accompanied by versioned release notes, necessary third-party notices and a SHA-256 checksum.
