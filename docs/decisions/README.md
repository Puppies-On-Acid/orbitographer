# Orbitographer engineering decisions

Public contributor-facing decisions will be curated from the current implementation, not copied wholesale from historical private development records. The public repository tracks architectural reasons and scientific invariants that contributors should preserve.

## Accepted design boundaries

- **Journal-first:** import and cache local Elite Dangerous journals directly; retain exact 64-bit identities and incomplete observations.
- **Keplerian physics:** solve with recorded orbital elements, with barycentres and correctly scoped parent-relative geometry. Do not invent missing phase.
- **Physical/display separation:** irradiance, eclipses, ring shadows and encounter estimates use physical metres; LOG and EXAG transform presentation only.
- **Deterministic rendering:** generate stable illustrative details using exact source identities and recipe versions.
- **Multi-star lighting:** sum independent sources and preserve per-star eclipses. Keep Physical and Exploration display settings distinct from physical irradiance.
- **Galactic environment:** preserve the complete validated EDAstro-derived 5,875-entry runtime catalogue and credit EDAstro, CMDR Orvidius and CMDR Marx.
- **Processed application materials:** include 30 derived planetary maps and 29 processed detail tiles with their manifests. Never include original Quixel source scans or ZIP archives.
- **Windows-first:** Tauri 2/Rust/React/TypeScript/Three.js, local SQLite and native Windows testing before release.
- **Resource bounds:** persistent renderers, bounded background work and a 30 fps public-beta cap.

Detailed public ADRs will be added after their current code behavior, rationale, links and licensing/provenance text have been reviewed. This page intentionally does not assert that an old private review checkpoint is a current public test result.

See [architecture](../architecture/system-architecture.md), [requirements](../product/requirements.md) and [performance standard](../development/PERFORMANCE_STANDARD.md).
