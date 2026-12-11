# Orbitographer — System architecture

Orbitographer is a local-first Windows desktop application. A **Tauri 2 / Rust** shell reads Elite Dangerous journal files into a local **SQLite** catalogue. A **React / TypeScript** interface displays the selected system through **Three.js** in WebView2. No server, online account or game-process memory access is required.

This document explains how the application source is organized. For details about scientific algorithms and uncertainty, see the requirements and technical decisions.

## Runtime data flow

```text
Elite Dangerous Journal.*.log files (read-only)
       |
       v
src-tauri/src/catalog.rs
  incremental import, SQLite migrations, search, cursor replay
       |
       v
src-tauri/src/main.rs
  Tauri commands
       | JSON messages; 64-bit IDs as decimal strings
       v
src/services/catalog.ts
  typed frontend command boundary
       |
       v
src/ui/App.tsx
  active system, catalogue, view settings, timeline, inspector
       |                            |
       v                            v
src/domain/                  src/data/nebulae/
  physics and models           validated lazy catalogue / worker
       |                            |
       +-------------+--------------+
                     v
               src/rendering/
  OrreryScene, BodyPreview3D, materials, worker bakes,
  atmosphere/stellar effects, Galactic sky and nebula layers
```

## Source layers

| Path | Responsibility |
| --- | --- |
| `src/domain/` | Pure data/science functions: hierarchy, Kepler propagation, simulation time, scaling, radiometry, eclipse geometry, environments, seeded appearance recipes, and nebula membership |
| `src/data/` | Versioned/lazy runtime data and worker-facing catalogue clients |
| `src/services/` | The boundary for invoking Rust/Tauri commands |
| `src/rendering/` | WebGL scenes, materials, shaders, celestial models, texture caches, GPU lifecycle, workers and sky |
| `src/ui/` | React shell, system search, body inspector and view settings |
| `src-tauri/src/` | Native application entry point, journal ingestion and SQLite catalogue |
| `tests/` | Pure scientific, contract, lifecycle and regression tests |
| `scripts/` | Local build and verification tooling |

The module dependency guard in `scripts/check-module-boundaries.mjs` checks the dependency directions and prohibits runtime cycles. Worker modules must not import React, Three.js or Tauri transitively.

## Journal ingestion and persistence

The native importer reads JSON-line journals incrementally, storing per-file byte cursors and avoiding consumption of incomplete trailing records. New discovery and record indexes are built during the one-time Beta 0.7.0 catalog migration. It merges sparse Scan observations without losing earlier recorded values. FSS, mapping and organic observations remain separate from source Scan measurements.

`SystemAddress` is a 64-bit game identifier: store and transport it as **decimal text** rather than a JavaScript `number`. A body is uniquely identified by the pair `(SystemAddress, BodyID)`. Do not guess identities from names alone.

The local SQLite catalogue supports historical search, paged results, journal-derived facets, indexed exploration discoveries and tie-aware personal Galactic Records. Configurable discovery thresholds preserve the distinction between modeled orbital candidates and observed facts. The offline EDGGG catalogue is matched against locally scanned bodies; predictions and user observations are separate evidence. One-time replay/migration paths fill previously unindexed observations without modifying original journal files. The application must distinguish missing values, malformed data and known measurements.

## Celestial hierarchy and orbital motion

The domain layer builds parent and barycentre relationships, preserving unresolved ancestors where scans are incomplete. For bodies with sufficient recorded elements, a validated Keplerian two-body solution advances positions against a shared simulated UTC. Incomplete bodies can be explored through dashed schematic paths and symbolic markers. Recorded Data Only hides those viewport positions and leaves the inspector available.

The **physical** solution in metres drives radiometry, eclipses, encounter forecasts and other scientific calculations. **LOG** compresses parent-relative displacements for legible exploration; **REAL** uses consistent linear scale. **EXAG** affects displayed body sizes only. These transformations must never change the underlying orbital elements or simulated physical positions.

The displayed system frame is rotated for presentation: Sol uses a researched J2000 ecliptic reference; other systems use a deterministic identity-derived rotation. The scientific solution itself is not rotated. The default camera rotates around screen axes. Restricted rotation and Reset Orientation are available for upright navigation.

## Rendering and responsiveness

The orrery and rotating inspector have persistent WebGL renderers. Scene and shader preparation is asynchronous where supported, with bounded texture-upload work and background-bake scheduling. Rendering is paced to a **30 fps** target in Beta 0.7.0 and suspended or reduced when the window is hidden or unfocused.

The material pipeline supports Low, Standard (default) and High texture quality and deterministic procedural appearances. Eligible GPUs can generate gas giant maps with CPU fallback. Bounded worker, decoded-material and GPU texture caches reduce repeated work. Optional local persistence stores generated terrestrial, full-resolution gas and stellar material results; it is off by default, with a configurable 1–20 GiB capacity (5 GiB default), and pauses at Low quality and in Lightweight mode. The application includes **30 derived planetary maps**, **29 processed detail tiles** and the **two application manifests**. Original Quixel/Megascans source files are not shipped or stored in this repository.

The galactic background is derived from journal `StarPos` plus the model's documented procedural sky. Catalogued nebulae are evaluated from the complete **5,875-entry EDAstro-derived runtime JSON** and composited into the sky. The original EDAstro CSV is not required to build the application. Credit: **EDAstro, CMDR Orvidius and CMDR Marx**.

A rendering improvement must not silently conflate recorded stellar irradiance, display assistance and illustrative brightness. Keep the CPU reference models and GPU behavior consistent.

## Application lifecycle and safeguards

On first native launch, confirm the journal and database folders before catalog access or indexing. Existing default catalogs are adopted in place. **Journal & Database Connection** handles later folder changes and verified relocation. Startup recovery for an unavailable configured catalog preserves the connection metadata and journal folder, and offers retry, locate, explicitly confirmed new-catalog creation, or exit. The **Activity** panel reports catalog work. The Highlights & Records panel separates **System Highlights** (discoveries and Interesting Quirks) from **Galactic Records** (personal rankings across the local catalog). The workspace remembers panel sizes, inspector sections and View Settings; Back/Forward keeps the shared simulation clock. Eligible new planet/moon scans or mappings optionally select their body while following the live system without moving the camera. The browser preview uses separate synthetic examples.

At runtime, renderer resources, worker jobs, and caches are bounded and disposed when their owning scenes or systems change. Journal polling must not reset a user's deliberate historical selection or simulation timeline unexpectedly.

## Verification

A clean checkout should pass its locked Node/npm install, TypeScript build, source asset boundary, scientific unit/contract tests, Rust formatting/tests/Clippy and Windows-native launch checks. Release verification additionally inspects the installer and its embedded resources. **No hosted CI is assumed.**

Verification claims must name the tested commit and environment. A documented design, passing unit test and observed Windows release behavior are different forms of evidence; do not collapse them into a single "complete" label.

For details see [journal data and persistence](journal-data-and-persistence.md), [orbital simulation](orbital-simulation.md), [requirements](../product/requirements.md), [performance standard](../development/PERFORMANCE_STANDARD.md) and [technical decisions](../decisions/README.md).
