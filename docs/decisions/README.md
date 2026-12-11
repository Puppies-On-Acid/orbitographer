# Orbitographer engineering decisions

These decisions explain the scientific and engineering rules that shape Orbitographer. Contributors should preserve these principles when changing the application.

## Accepted design boundaries

- **Journal-first:** import and cache local Elite Dangerous journals directly; retain exact 64-bit identities and incomplete observations.
- **Keplerian physics:** solve with recorded orbital elements, with barycentres and correctly scoped parent-relative geometry. Do not invent missing phase.
- **Physical/display separation:** irradiance, eclipses, ring shadows and encounter estimates use physical metres; LOG and EXAG transform presentation only.
- **Deterministic rendering:** generate stable illustrative details using exact source identities and recipe versions.
- **Multi-star lighting:** sum independent sources and preserve per-star eclipses. Keep Physical and Exploration display settings distinct from physical irradiance.
- **Incomplete systems:** use exact relative frames where complete orbits link a star and a world. Exploration view may add a clearly labelled estimate from recorded orbit sizes; it never enters physical totals, eclipses or forecasts.
- **Galactic environment:** preserve the complete validated EDAstro-derived 5,875-entry runtime catalogue and credit EDAstro, CMDR Orvidius and CMDR Marx.
- **Processed application materials:** include 30 derived planetary maps and 29 processed detail tiles with their manifests. Never include original Quixel source scans or ZIP archives.
- **Discovery evidence:** distinguish recorded properties, modeled orbital screenings, EDGGG catalogue matches, independent predictions and user observations. Personal Galactic Records are based on the local journal catalog.
- **Local persistence:** catalog relocation/recovery and optional generated-material caching must preserve exploration data. GPU gas giant generation retains CPU fallback.
- **Windows-first:** Tauri 2/Rust/React/TypeScript/Three.js, local SQLite and native Windows testing before release.
- **Resource bounds:** persistent renderers, bounded background work and a 30 fps public-beta cap.

Detailed architecture decision records (ADRs) will be added as decisions are documented and reviewed. This overview describes design principles; it does not replace implementation or test evidence.

See [architecture](../architecture/system-architecture.md), [requirements](../product/requirements.md) and [performance standard](../development/PERFORMANCE_STANDARD.md).
