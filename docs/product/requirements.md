# Orbitographer functional requirements

This list describes the application's requirements and design goals, **not** a list of features proven complete. Each ORR identifier stays stable so discussions and tests can refer to it. Check the current code and tests before changing behavior.

The application includes its complete processed texture library, validated EDAstro nebula catalogue and attributed EDGGG Green Gas Giant catalogue. Missing observations must never be invented, and display scaling must not change physical calculations. An indexed help system and fuller tooltip coverage are planned improvements.

| ID | Priority | Public requirement summary |
| --- | --- | --- |
| ORR-001 | P0 | Standalone Windows app using Tauri 2 + Rust + React/TypeScript + Three.js |
| ORR-002 | P0 | Historical and live Elite Dangerous journal ingestion without companion apps |
| ORR-003 | P0 | Exact system/body identity and multi-star, barycentre, planet, moon hierarchies |
| ORR-004 | P0 | Validated Keplerian paths and synchronized orbital positions |
| ORR-005 | P0 | Logarithmic parent-relative distance compression, separately exaggerated visible radii, visible orbit lines |
| ORR-006 | P0 | Interactive 3D camera, body selection and explorer body inspector |
| ORR-007 | P0 | Pause, real time and adjustable accelerated orbital motion |
| ORR-008 | P0 | Fit selected body's orbit to 30 real seconds, affecting whole system |
| ORR-009 | P0 | Persist and browse previously explored systems |
| ORR-010 | P1 | Original realistic asset-driven planets and star effects with lightweight shaders |
| ORR-011 | P1 | Corrected EDDiscovery environmental classifications, 212 planetary IDs + 27 stellar reference IDs mapped/reserved |
| ORR-012 | P1 | Render rings, molecular scattering, diffuse haze and plausible static cloud decks as separate layers. Use recorded composition and an illustrative phase model, disclose cloud and aerosol uncertainty, and preserve molecular opacity in both Natural and Enhanced atmospheric detail. Atmospheric detail is independent of Exploration and Physical illumination. |
| ORR-013 | P1 | Distinguish full-phase, geometry-only, schematic and unknown positions. Inspect the available recorded fields and disclose missing or invalid constraints. |
| ORR-014 | P1 | Resource-conscious operation beside Elite Dangerous, reduced idle/unfocused/minimized rendering |
| ORR-015 | P1 | License/provenance compliance, reproducible Windows builds and representative end-to-end tests |
| ORR-016 | P0 | Switch on demand between logarithmically compressed and genuine linear relative orbital distances; disclose exaggerated body sizes |
| ORR-017 | P0 | Returning from acceleration to 1× preserves simulated time; an independent Reset to Now control restores wall-clock UTC |
| ORR-018 | P0 | Journal notifications do not cover controls or persist when nothing new is imported; errors can be dismissed |
| ORR-019 | P0 | Independent REAL/EXAG body-size toggle; REAL scales known radii and ring belts using the uniform physical-distance conversion |
| ORR-020 | P0 | Ordinary system changes start a new simulated session at current UTC and 1×; Back/Forward history navigation preserves the simulation clock, and speed changes and catalog refreshes do not reset it. |
| ORR-021 | P0 | Right-click drag disengages camera following while preserving the inspector selection; an explicit Focus action re-attaches following, including for the already selected body. |
| ORR-022 | P0 | Show specific scan-grounded stellar/planetary/moon classifications in the left body list, including supported terraform states |
| ORR-023 | P0 | Extend the body inspector with available scan details, ring composition, environmental and orbital fields, provenance of computed values, system-relative standout characteristics, and raw cached fields |
| ORR-024 | P0 | Ingest FSSBodySignals, SAASignalsFound, SAAScanComplete and ScanOrganic histories through a one-time idempotent local journal replay; do not overwrite original Scan evidence |
| ORR-025 | P0 | Keep exaggerated moon radii comparable by observed size and de-crowd crowded satellite families only as necessary, consistent with ORR-056; physical sizes and orbital geometry stay unchanged. |
| ORR-026 | P0 | Search the complete local visited-system catalog as text is typed; provide paginated scrolling of historic systems with no fixed 500-system cutoff and preserve older active selections |
| ORR-027 | P0 | Preserve a system picker's current search, fetched pages and scroll position after selecting a system or closing/reopening the menu, including repeated clicks elsewhere in the app while closed; only a new search or explicit clear resets browsing position |
| ORR-028 | P0 | Distinguish journal Rings entries named asteroid belts from genuine rings for classifications, inspector and 3D meshes; preserve both sets of data, accept explicitly named rings around stars, and avoid guessing when type is unspecified |
| ORR-029 | P0 | Show low-cost schematic point-cloud placeholders for asteroid belts with recorded radii, distinct from solid ring meshes, anchored to their host body and responsive to body-size mode. |
| ORR-030 | P0 | Identify explicitly named belt-cluster Scan pseudo-bodies in the left list as Asteroid Belt rather than Unclassified Body, keep journal identity and inspection, and focus the associated parent belt when resolvable |
| ORR-031 | P0 | Align belt placeholders to a mean orbital plane from direct same-host planets, with honest host/reference fallbacks; do not fabricate belt inclination or eccentricity |
| ORR-032 | P0 | Replace the inspector's static illustrative sphere with a Three.js 3D preview rotating by signed journal RotationPeriod (seconds), axial tilt (radians), and the SAME simulation clock/warp/seek. |
| ORR-033 | P1 | Provide on-demand physical-radius collision screening at 1, 7, 30, 365, 1,825 and 3,650-day horizons, with pairwise adaptive search, estimated first-contact Elite UTC times and explicit complete/incomplete pair coverage and compute-budget limits. |
| ORR-034 | P0 | Display Elite Dangerous UTC calendar years (2014 ↔ 3300), support exact seeks in years 0000–99999 without changing warp, and pause at the supported upper limit. Reset NOW is independent; distant dates are Keplerian extrapolations. |
| ORR-035 | P0 | Add independent on/off visibility control for orbital path lines, default on; do not alter Keplerian positions, orbital elements, simulation time, camera follow or orbit extents used to fit the system. |
| ORR-036 | P0 | Add independently toggleable clickable body names in the 3D viewport, default off. |
| ORR-037 | P0 | Apply the Elite/Spansh sign convention of ascending node and argument of periapsis consistently in Keplerian paths, body positions and belt-plane inference, with independent analytic regression tests and real-journal calibration pending. |
| ORR-038 | P0 | Preserve the sample timestamp of MeanAnomaly separately from later sparse Scan timestamps. |
| ORR-039 | P0 | Prioritize a larger visible 3D body model with a compact header (name, classification, one spin/tilt line) rather than redundant appearance/type/preset text, while preserving accessible details in inspector sections. |
| ORR-040 | P0 | Increase drawn orbit-path tessellation based on a defensible physical chord-error bound, with higher detail on selected/monitored bodies and explicit finite caps. |
| ORR-041 | P0 | Add monitored-pair live physical 3D centre distance, combined recorded radii and signed surface clearance, derived from the same direct Kepler worldlines as the forecaster; show why visually crossing orbit lines or LOG/EXAG display cannot independently establish a collision. |
| ORR-042 | P0 | Provide pause-at-contact, an explicitly local refined minimum and a controlled moderate-warp encounter replay. |
| ORR-043 | P1 | Improve very-near and very-far depth precision using supported WebGL depth-buffer modes while recording Windows GPU/frame impact and avoiding unverified visual-accuracy claims. |
| ORR-044 | P1 | On demand, report a compact collision-recurrence summary for a forecast pair: theoretical synodic alignment period, modeled physical sphere-overlap count across 1/5/10/25/50 nominal years, and annualized occurrence rate and mean interval only when physical pair search coverage is complete at one-second contact-time resolution. |
| ORR-045 | P0 | Reduce excess BODY INSPECTOR header height, enlarge the displayed 3D body preview, increase title legibility, and place designation and classification on a single line separated by an em dash. |
| ORR-046 | P0 | Selection is indicated by the highlighted Body Hierarchy row and Body Inspector. Do not draw a selection marker or highlight around the body or belt in the orrery or System Map (supersedes earlier wireframe and arc cues). |
| ORR-047 | P1 | Bound a pair recurrence query to about 12 seconds while efficiently skipping provably impossible sibling-moon overlap windows using conservative Kepler/plane-deviation bounds, and support 25/50-year long-range forecasts. |
| ORR-048 | P1 | Certify possible physical-radius overlap intervals using conservative relative-motion endpoint and maximum Kepler acceleration bounds, not only the sum of individual maximum speeds. |
| ORR-049 | P0 | Express a fully evaluated positive collision-frequency rate as "Collision every X.X years", computed as scanned nominal years divided by the count of modeled physical overlaps. |
| ORR-050 | P1 | Provide a single NEXT COLLISION action on a *completed*, pair-specific recurrence report: find the next confirmed event strictly after current simulation UTC, pause/seek the shared timeline to first contact, focus and follow the body, and permit subsequent next-event jumps. |
| ORR-051 | P0 | Enforce correct opaque foreground occlusion for stars, planets, moons and projected HTML labels; selection indicators follow ORR-046. |
| ORR-052 | P0 | Make clicking or keyboard-activating the rotating body in the inspector re-center the main 3D camera on that exact body and re-attach camera follow even when it is already selected, with no change to shared simulation time. |
| ORR-053 | P0 | After NEXT COLLISION selects a confirmed event for a pair, make PAUSE AT CONTACT, LOCAL MINIMUM and REPLAY 1000× use that same event's UTC and show its updated date in the forecast card. |
| ORR-054 | P1 | For LOG distance, derive an immutable per-parent host-family display context from observed orbital geometry, mapping the main star's planetary semi-major axes to a wider but relative asinh progression; use exactly that mapping for both moving bodies and their paths. |
| ORR-055 | P1 | Give directly orbiting moons and barycentric subtrees subordinate local visual budgets rather than independently expanding every family to a full-system radius. |
| ORR-056 | P1 | Make EXAG sizes primarily comparable by observed physical radii using gentle monotone power curves and star-specific visual emphasis; remove blanket moon 0.62× penalty, add crowding adjustment only where needed, retain explicit unknown-radius honesty and preserve REAL/REAL exact physical ratios. |
| ORR-057 | P1 | Keep EXAG star glow, genuine planet ring meshes and stellar asteroid-belt radial bounds consistent with the new corresponding scale contexts, without changing underlying physical measurements or foreground depth occlusion. |
| ORR-058 | P1 | Before implementation sign-off, compare the old/new Flyue system at the same camera angle and framing, test all four DISTANCE/SIZE combinations, very wide/eccentric/binary/dense-moon systems, live journal refresh, orbits/labels/rings/selection and CPU/GPU performance on the owner's Windows PC. |
| ORR-059 | P0 | Provide a Go to Current System action in the workspace to resume live journal following after manually browsing historical systems. |
| ORR-060 | P1 | On live, same-system Scan updates that materially change a LOG scale family, animate existing body positions and their sampled orbital paths in sync over about 350–500 ms (initial source target: 420 ms). |
| ORR-061 | P1 | Explicit body focus smoothly flies the camera from its current position to the moving target rather than teleporting; ordinary body-list inspection and automatic live inspection do not initiate a flight (see ORR-070). |
| ORR-062 | P1 | While following the current system, optionally inspect newly scanned or mapped planets and moons automatically. Keep the camera unchanged for those observations in Beta 0.7.0; use Fit System for an overview. Historical imports and manual browsing must not steal selection. |
| ORR-063 | P1 | Replace the 38px conditional journal event/error banner inside the orrery viewport flex layout with an absolutely positioned, responsive toast in the fixed top-right masthead just left of LOCAL JOURNALS, without changing canvas size, camera aspect, legend position or clock dock when appearing/disappearing. |
| ORR-064 | P1 | Calibrate all measured planetary and moon EXAG sphere sizes smaller relative to stars and the LOG orbit layout so gas giants do not appear nearly as large as stars in ordinary exploration views. |
| ORR-065 | P1 | The material layer must have a single versioned original-art catalog, shared by the full orrery and the rotating body inspector, independent of Kepler/scale/UTC and journal ingestion. |
| ORR-066 | P1 | Create reviewed original first-pass 2:1 rock/basalt, icy/water, warm/cool gas and stellar surface materials with controlled roughness/tint and performance alongside Elite Dangerous. |
| ORR-067 | P1 | Include the 30 approved processed planetary composite maps, 29 derived terrestrial detail tiles and their two manifests as incorporated Orbitographer application resources. Never include original Quixel source textures or source archives. |
| ORR-068 | P1 | For material changes, verify the exact source revision on Windows; compare rendering in the scene and inspector; check seams, poles, unknown data, physical scaling and orbital positions; and record GPU/memory impact beside Elite Dangerous. |
| ORR-069 | P1 | Search the whole local catalog by journal-recorded contents (exact stellar classes/subtypes from the supported taxonomy, planet classes, terraformable, landable), combined with name/address search by AND, paginated, explaining matches and never claiming absence from incomplete data . |
| ORR-070 | P1 | Body-list single click inspects without moving the camera; double-click, a keyboard shortcut/Focus action and the inspector preview fly to and follow . |
| ORR-071 | P1 | Orrery display preferences live in one keyboard-accessible View Settings popover . |
| ORR-072 | P1 | Add an offline, indexed, searchable Help menu with a topic tree, glossary, context links, keyboard access and verified instructions for features, scientific provenance, privacy and troubleshooting. Planned for a later update. |
| ORR-073 | P1 | Improve tooltips and accessible descriptions for controls, settings, indicators and disabled states. Support mouse hover and keyboard focus, with accurate explanations and Windows accessibility tests. Planned for a later update. |
| ORR-074 | P1 | Orient each system's local orbital frame in the Galactic display frame with ONE display-only rigid rotation applied to the whole hierarchy and its light directions. |
| ORR-075 | P1 | Default unrestricted camera drag rotates around current screen axes, including inverted views. Offer Restricted upright rotation limited to ±85° from the system plane, and Reset Orientation that preserves target and zoom. |
| ORR-076 | P1 | Suppress the generic WebView2/browser context menu on non-editable surfaces (dev and packaged builds). |
| ORR-077 | P1 | Keep camera guidance accessible without covering the orrery controls or clipping at supported viewport sizes; the former viewport legend/status strip is removed by ORR-078. |
| ORR-078 | P1 | Remove the full redundant viewport legend/status strip; relocate the opener labelled Nebulae next to View Settings. |
| ORR-079 | P1 | Remove the redundant BODIES & BELTS left-sidebar heading above the All / Stars / Planets / Moons filters; reclaim space without losing accessible filter-group naming or changing lists, selection or belt identity. |
| ORR-080 | P1 | Expose Texture Quality: Low, Standard (default) and High, rather than development-facing M3 art / BASE / 2K names. Standard and High share verified enhanced terrestrial base materials; High additionally permits terrestrial craters and atmospheres/clouds. Disclose fallbacks. |
| ORR-081 | P1 | Full refinement of stellar mass-transfer/accretion streams, disks and hotspots, especially hard angular bends and abrupt width/tangent transitions from visual review. |
| ORR-082 | P1 | Refine all supported stellar winds/jets/outflows/extended effects, addressing blocky pixelation in the bright apparent O-class wind and investigating missing effect in REAL distance / REAL body size. |
| ORR-083 | P1 | Coherent visual-fidelity pass across B, A, F, G, K, M, L, T and Y — one nine-family package, including genuinely supported giant/supergiant variants and L/T/Y ultracool-dwarf distinctions. |
| ORR-084 | P1 | Remove long technical/model-development explanation paragraphs above the BODY INSPECTOR rotating 3D preview (owner screenshot: K orange giant); audit all stellar families and any similarly intrusive planet/brown-dwarf/environment annotations. |
| ORR-085 | P1 | Neutron-star jet animation tied to rotation: animate any illustrated pulsar radiation beam sweeping at the signed, finite journal RotationPeriod around an *illustrative* magnetic axis, distinct from a collimated matter jet whose knots/filaments advect outward and whose large-scale axis must not mechanically rotate at each stellar spin. |
| ORR-086 | P1 | Add an accessible Fit System / View System camera button to smoothly frame all currently known positioned bodies and relevant orbital/ring/belt extents in the system presently displayed, not the journal's latest/ship system. |
| ORR-087 | P1 | Investigate excessively dark planetary rings at some viewing angles, in both orrery and inspector. |
| ORR-088 | P1 | Conduct a comprehensive TypeScript/React/Three.js + Rust/Tauri code-quality and contributor-readiness audit: evidence-backed elimination of genuine dead/redundant code, unused dependencies/assets, duplicate helpers and unnecessary complexity; coherent modules/dependency directions, reliable Rust↔TypeScript API contracts, and explicit tests for safe cleanup. |
| ORR-089 | P1 | Planets and moons cast AND receive mutual real-time eclipse shadows, including moon-on-planet, planet-on-moon and moon-on-moon cases. |
| ORR-090 | P1 | Refine supported gas-giant families (Class I–V, water- and ammonia-based life, helium-rich, helium and water giant) with deterministic rotation/temperature/identity variation, candidate cloud decks, illustrative cloud depth and recorded-composition optical layers. Keep Green Gas Giant catalogue matches, predictions and local observations distinct; cloud structures remain static. Do not offer the unused Water Giant with Life discovery filter. |
| ORR-091 | P1 | Reorganise View Settings into clear categories (Display & Scaling, Planetary Rendering, Stellar Rendering, Galactic Environment, Navigation & Overlays, Performance) without losing any control, and add independent switches for expensive or optional rendering features (impact craters, atmospheres & clouds, stellar plasma, black-hole lensing, asteroid belts, nebulae) plus a simple Default / Lightweight preset. |
| ORR-092 | P1 | Texture Quality Low gives every supported star, planet and moon class a lightweight SVG appearance (distinct per class; a clearly distinguishable fallback for unknown classes) and bypasses procedural/2K bakes, craters, geology, atmospheres, clouds, stellar effects, lensing and advanced gas-giant rendering, while positions, orbits, time, selection, camera, labels and journal information stay fully functional. |
| ORR-093 | P1 | The inspector STELLAR INTERACTION — Approximate section starts collapsed unless a saved preference applies; retain calculations and warnings. Use bounded, smooth selected-body focus flights with re-targeting, following and manual interruption (previously introduced in v0.5.6). |

## Beta 0.7.0 additions to the product contract

The following summarizes released Exploration Update behavior; the existing requirement identifiers remain stable:

- Discovery search, System Highlights and inspector evidence expose 33 discovery categories. The 23 numeric controls across 19 discoveries are user-configurable; candidate orbital relationships are modeled screenings, not confirmed configurations.
- Personal Galactic Records include 22 additional categories, full-population tie-aware ranks, continuously scrolling lists, category search and configurable badges. System Highlights emphasizes discoveries and Interesting Quirks rather than duplicating Galactic Records.
- The workspace supports remembered collapsible/resizable panels, Focus mode, Back/Forward history, recorded Galactic coordinates and derived distances when available, and remembered inspector and View Settings sections.
- If the configured catalog is unavailable, recovery preserves the saved journal folder and catalog metadata and offers retry, locate an existing catalog, explicit new-catalog creation, or exit. Never silently overwrite existing data.
- Optional generated-material persistence is off by default (5 GiB when enabled, configurable 1–20 GiB), supports a custom folder and clearing without deleting exploration data, and pauses at Low quality and in Lightweight mode. GPU gas generation uses eligibility checks and CPU fallback; resource budgets stay bounded.

See the [0.7.0 changelog](../../CHANGELOG.md#070---2026-12-10) for the release's actual features and limitations.

Priorities indicate importance, **not** implementation status. Check the code and Windows test evidence before describing a requirement as complete.
