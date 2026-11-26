# Orbitographer — Public functional requirements (curated review draft)

**Status:** Technical requirement summaries; not an implementation or test-pass ledger. The original private requirements include dated implementation checkpoints and development PR links that are deliberately excluded here. Each ORR identifier remains stable. Detailed acceptance criteria should be confirmed against the current application source and relevant reviewed public technical decisions before changing behavior.

The M7 public beta retains its complete derived texture library and complete validated EDAstro nebula JSON. Missing observations must never be silently invented; physical models and visualization scale remain independent. Help and tooltip work deferred to M8 is not a release prerequisite.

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
| ORR-012 | P1 | Separate rings, atmosphere and cloud rendering as journal data allows |
| ORR-013 | P1 | Distinguish full-phase, geometry-only, schematic and unknown positions. Inspect the available recorded fields and disclose missing or invalid constraints. |
| ORR-014 | P1 | Resource-conscious operation beside Elite Dangerous, reduced idle/unfocused/minimized rendering |
| ORR-015 | P1 | License/provenance compliance, reproducible Windows builds and representative end-to-end tests |
| ORR-016 | P0 | Switch on demand between logarithmically compressed and genuine linear relative orbital distances; disclose exaggerated body sizes |
| ORR-017 | P0 | Returning from acceleration to 1× preserves simulated time; an independent Reset to Now control restores wall-clock UTC |
| ORR-018 | P0 | Journal notifications do not cover controls or persist when nothing new is imported; errors can be dismissed |
| ORR-019 | P0 | Independent REAL/EXAG body-size toggle; REAL scales known radii and ring belts using the uniform physical-distance conversion |
| ORR-020 | P0 | Changing the active system starts a new simulated session at current UTC and 1×; normal speed changes and catalog refreshes do not reset it |
| ORR-021 | P0 | Right-click drag disengages camera following while preserving the selected-body inspector; selecting the same body again restores following |
| ORR-022 | P0 | Show specific scan-grounded stellar/planetary/moon classifications in the left body list, including supported terraform states |
| ORR-023 | P0 | Extend the body inspector with available scan details, ring composition, environmental and orbital fields, provenance of computed values, system-relative standout characteristics, and raw cached fields |
| ORR-024 | P0 | Ingest FSSBodySignals, SAASignalsFound, SAAScanComplete and ScanOrganic histories through a one-time idempotent local journal replay; do not overwrite original Scan evidence |
| ORR-025 | P0 | Reduce exaggerated moon radii, with additional visual de-crowding when many moons share an orbital parent; physical sizes and orbit geometry stay unchanged |
| ORR-026 | P0 | Search the complete local visited-system catalog as text is typed; provide paginated scrolling of historic systems with no fixed 500-system cutoff and preserve older active selections |
| ORR-027 | P0 | Preserve a system picker's current search, fetched pages and scroll position after selecting a system or closing/reopening the menu, including repeated clicks elsewhere in the app while closed; only a new search or explicit clear resets browsing position |
| ORR-028 | P0 | Distinguish journal Rings entries named asteroid belts from genuine rings for classifications, inspector and 3D meshes; preserve both sets of data, accept explicitly named rings around stars, and avoid guessing when type is unspecified |
| ORR-029 | P0 | Show low-cost schematic point-cloud placeholders for asteroid belts with recorded radii, distinct from solid ring meshes, anchored to their host body and responsive to body-size mode. |
| ORR-030 | P0 | Identify explicitly named belt-cluster Scan pseudo-bodies in the left list as Asteroid Belt rather than Unclassified Body, keep journal identity and inspection, and focus the associated parent belt when resolvable |
| ORR-031 | P0 | Align belt placeholders to a mean orbital plane from direct same-host planets, with honest host/reference fallbacks; do not fabricate belt inclination or eccentricity |
| ORR-032 | P0 | Replace the inspector's static illustrative sphere with a Three.js 3D preview rotating by signed journal RotationPeriod (seconds), axial tilt (radians), and the SAME simulation clock/warp/seek. |
| ORR-033 | P1 | Provide on-demand physical-radius collision screening at 1, 7, 30, 365, 1,825 and 3,650-day horizons, with pairwise adaptive search, estimated first-contact Elite UTC times and explicit complete/incomplete pair coverage and compute-budget limits. |
| ORR-034 | P0 | Display Elite Dangerous UTC calendar years (2014 ↔ 3300) and allow exact day/time seek without changing warp, with explicit Reset NOW. |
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
| ORR-046 | P0 | Replace the prominent selected-body cyan wireframe grid with understated camera-facing gold arc cues that do not cover the model surface or intercept body selection, and follow REAL/EXAG sizing. |
| ORR-047 | P1 | Bound a pair recurrence query to about 12 seconds while efficiently skipping provably impossible sibling-moon overlap windows using conservative Kepler/plane-deviation bounds, and support 25/50-year long-range forecasts. |
| ORR-048 | P1 | Certify possible physical-radius overlap intervals using conservative relative-motion endpoint and maximum Kepler acceleration bounds, not only the sum of individual maximum speeds. |
| ORR-049 | P0 | Express a fully evaluated positive collision-frequency rate as "Collision every X.X years", computed as scanned nominal years divided by the count of modeled physical overlaps. |
| ORR-050 | P1 | Provide a single NEXT COLLISION action on a *completed*, pair-specific recurrence report: find the next confirmed event strictly after current simulation UTC, pause/seek the shared timeline to first contact, focus and follow the body, and permit subsequent next-event jumps. |
| ORR-051 | P0 | Enforce correct opaque foreground occlusion for stars, planets/moons, selected-body arcs and projected HTML labels. |
| ORR-052 | P0 | Make clicking or keyboard-activating the rotating body in the inspector re-center the main 3D camera on that exact body and re-attach camera follow even when it is already selected, with no change to shared simulation time. |
| ORR-053 | P0 | After NEXT COLLISION selects a confirmed event for a pair, make PAUSE AT CONTACT, LOCAL MINIMUM and REPLAY 1000× use that same event's UTC and show its updated date in the forecast card. |
| ORR-059 | P0 | In the left system catalog, provide a Go to Current System action above system search. |
| ORR-060 | P1 | On live, same-system Scan updates that materially change a LOG scale family, animate existing body positions and their sampled orbital paths in sync over about 350–500 ms (initial source target: 420 ms). |
| ORR-061 | P1 | When a body is selected from the scene/list/label/inspector, smoothly fly the camera from wherever it currently is to the moving selected body rather than teleporting. |
| ORR-062 | P1 | After a new, positionable stellar/planetary Scan in the same active system, automatically and smoothly reframe the view to show all currently scanned and positioned bodies and their complete eccentric orbital paths, with enough margin on narrow windows, including when ORBITS are hidden. |
| ORR-063 | P1 | Replace the 38px conditional journal event/error banner inside the orrery viewport flex layout with an absolutely positioned, responsive toast in the fixed top-right masthead just left of LOCAL JOURNALS, without changing canvas size, camera aspect, legend position or clock dock when appearing/disappearing. |
| ORR-064 | P1 | Calibrate all measured planetary and moon EXAG sphere sizes smaller relative to stars and the LOG orbit layout after owner native screenshot QA showed gas giants nearly rivaling stars. |
| ORR-065 | P1 | The material layer must have a single versioned original-art catalog, shared by the full orrery and the rotating body inspector, independent of Kepler/scale/UTC and journal ingestion. |
| ORR-066 | P1 | Create reviewed original first-pass 2:1 rock/basalt, icy/water, warm/cool gas and stellar surface materials with controlled roughness/tint and performance alongside Elite Dangerous. |
| ORR-067 | P1 | Include the 30 approved processed planetary composite maps, 29 derived terrestrial detail tiles and their two manifests as incorporated Orbitographer application resources. Never include original Quixel source textures or source archives. |
| ORR-068 | P1 | For M3 first-pass sign-off, run exact-SHA Windows Node/TypeScript/Vite/Rust verification, compare scene and inspector material consistency on gas/rock/ice/water/star classes, check wrap seams/poles and unknown data, keep REAL/REAL and orbital positions unchanged, measure or qualitatively assess native GPU/memory impact beside Elite Dangerous, and collect owner visual approval. |
| ORR-069 | P1 | Search the whole local catalog by journal-recorded contents (exact stellar classes/subtypes from the supported taxonomy, planet classes, terraformable, landable), combined with name/address search by AND, paginated, explaining matches and never claiming absence from incomplete data (owner request 2026-11-19; ADR-0023). |
| ORR-070 | P1 | Body-list single click inspects without moving the camera; double-click, a keyboard shortcut/Focus action and the inspector preview fly to and follow (owner request 2026-11-19; ADR-0024). |
| ORR-071 | P1 | Orrery display preferences live in one keyboard-accessible View Settings popover (owner request 2026-11-19). |
| ORR-072 | P1 | In M8, add a comprehensive offline, indexed, searchable Help menu with a topic tree, glossary, context links, keyboard access, and verified instructions for current features, scientific provenance, privacy, and troubleshooting. Deferred beyond the first M7 beta. |
| ORR-073 | P1 | In M8, audit and improve tooltips and accessible descriptions for interactive controls, settings, indicators, and disabled states. Ensure hover and keyboard focus both work, explanations are accurate, and the coverage matrix and Windows accessibility tests are maintained. Deferred beyond the first M7 beta. |
| ORR-074 | P1 | Orient each system's local orbital frame in the Galactic display frame with ONE display-only rigid rotation applied to the whole hierarchy and its light directions. |
| ORR-075 | P1 | Left-drag orbits as a turntable about the system pole with continuous over-the-pole traversal: no hard stop, roll, singularity or automatic re-roll. |
| ORR-076 | P1 | Suppress the generic WebView2/browser context menu on non-editable surfaces (dev and packaged builds). |
| ORR-077 | P1 | The orrery scale legend and camera guidance never overlap at any window size (verified at 960×640, 1100×720, 1366×768 and 1920×1080, with a layout regression test). |
| ORR-078 | P1 | Remove the full redundant viewport legend/status strip; relocate the opener labelled Nebulae next to View Settings. |
| ORR-079 | P1 | Remove the redundant BODIES & BELTS left-sidebar heading above the All / Stars / Planets / Moons filters; reclaim space without losing accessible filter-group naming or changing lists, selection or belt identity. |
| ORR-080 | P1 | Replace development-facing M3 art / BASE / 2K nomenclature with Texture Quality: Low / High. |
| ORR-081 | P1 | Full refinement of stellar mass-transfer/accretion streams, disks and hotspots, especially hard angular bends and abrupt width/tangent transitions from the owner's screenshot. |
| ORR-082 | P1 | Refine all supported stellar winds/jets/outflows/extended effects, addressing blocky pixelation in the bright apparent O-class wind and investigating missing effect in REAL distance / REAL body size. |
| ORR-083 | P1 | Coherent visual-fidelity pass across B, A, F, G, K, M, L, T and Y — one nine-family package, including genuinely supported giant/supergiant variants and L/T/Y ultracool-dwarf distinctions. |
| ORR-084 | P1 | Remove long technical/model-development explanation paragraphs above the BODY INSPECTOR rotating 3D preview (owner screenshot: K orange giant); audit all stellar families and any similarly intrusive planet/brown-dwarf/environment annotations. |
| ORR-085 | P1 | Neutron-star jet animation tied to rotation: animate any illustrated pulsar radiation beam sweeping at the signed, finite journal RotationPeriod around an *illustrative* magnetic axis, distinct from a collimated matter jet whose knots/filaments advect outward and whose large-scale axis must not mechanically rotate at each stellar spin. |
| ORR-086 | P1 | Add an accessible Fit System / View System camera button to smoothly frame all currently known positioned bodies and relevant orbital/ring/belt extents in the system presently displayed, not the journal's latest/ship system. |
| ORR-087 | P1 | Investigate owner-reported excessively dark planetary rings at some viewing angles, in both orrery and inspector. |
| ORR-089 | P1 | Planets and moons cast AND receive mutual real-time eclipse shadows, including moon-on-planet, planet-on-moon and moon-on-moon cases. |
| ORR-088 | P1 | After all other M5 packages are implemented/reviewed, conduct a comprehensive TypeScript/React/Three.js + Rust/Tauri code-quality and contributor-readiness audit: evidence-backed elimination of genuine dead/redundant code, unused dependencies/assets, duplicate helpers and unnecessary complexity; coherent modules/dependency directions, reliable Rust↔TypeScript API contracts, and explicit tests for safe cleanup. |
| ORR-090 | P1 | Refine every gas-giant family (Class I–V, water- and ammonia-based life, helium-rich, helium, water giant, water giant with life) so that families read distinctly and giants within a family vary deterministically with their recorded data: band scale from RotationPeriod and Radius (Rhines scaling), colour tone from SurfaceTemperature within the class, a gas-column limb/terminator layer from recorded gravity and AtmosphereComposition (illustrative per-class haze and reflecting level, disclosed), seeded storm layout. |
| ORR-091 | P1 | Reorganise View Settings into clear categories (Display & Scaling, Planetary Rendering, Stellar Rendering, Galactic Environment, Navigation & Overlays, Performance) without losing any control, and add independent switches for expensive or optional rendering features (impact craters, atmospheres & clouds, stellar plasma, black-hole lensing, asteroid belts, nebulae) plus a simple Default / Lightweight preset. |
| ORR-092 | P1 | Texture Quality Low gives every supported star, planet and moon class a lightweight SVG appearance (distinct per class; a clearly distinguishable fallback for unknown classes) and bypasses procedural/2K bakes, craters, geology, atmospheres, clouds, stellar effects, lensing and advanced gas-giant rendering, while positions, orbits, time, selection, camera, labels and journal information stay fully functional. |
| ORR-093 | P1 | The inspector STELLAR INTERACTION — Approximate section starts collapsed (contents, calculations, warnings unchanged); application version v0.5.6; selected-body fly-to moves about 50 % slower (about twice the v0.3.6 duration, with relief for near-in-place re-targets and a 4.2 s cap), preserving easing, targeting, following and interruption. |
| ORR-054 | P1 | For LOG distance, derive an immutable per-parent host-family display context from observed orbital geometry, mapping the main star's planetary semi-major axes to a wider but relative asinh progression; use exactly that mapping for both moving bodies and their paths. |
| ORR-055 | P1 | Give directly orbiting moons and barycentric subtrees subordinate local visual budgets rather than independently expanding every family to a full-system radius. |
| ORR-056 | P1 | Make EXAG sizes primarily comparable by observed physical radii using gentle monotone power curves and star-specific visual emphasis; remove blanket moon 0.62× penalty, add crowding adjustment only where needed, retain explicit unknown-radius honesty and preserve REAL/REAL exact physical ratios. |
| ORR-057 | P1 | Keep EXAG star glow, genuine planet ring meshes and stellar asteroid-belt radial bounds consistent with the new corresponding scale contexts, without changing underlying physical measurements or foreground depth occlusion. |
| ORR-058 | P1 | Before implementation sign-off, compare the old/new Flyue system at the same camera angle and framing, test all four DISTANCE/SIZE combinations, very wide/eccentric/binary/dense-moon systems, live journal refresh, orbits/labels/rings/selection and CPU/GPU performance on the owner's Windows PC. |

Priorities describe importance, **not** proof of implementation. Features deferred by an owner decision remain planned until separately approved. Source and Windows test evidence govern completed-status claims.
