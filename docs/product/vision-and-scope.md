# Orbitographer — Product vision and scope

**The Living Atlas of Distant Worlds**

Orbitographer is an unofficial, Windows-first exploration companion for **Elite Dangerous**. It interprets the game's local journal files to create an interactive, animated 3D model of discovered star systems. The goal is a useful astronomical instrument that makes orbital relationships, celestial environments and exploration history easier to understand.

## Explorer experience

- Open Orbitographer beside Elite Dangerous or explore the local catalogue when the game is closed.
- Import journal observations directly, preserving known values and the provenance of derived estimates.
- Explore multi-star systems, barycentres, planets, moons, rings and asteroid belts in an interactive 3D orrery.
- Search previously visited systems and filter by recorded stellar and planetary characteristics, exploration discoveries and modeled candidates with explicit evidence and uncertainty.
- Compare personal Galactic Records, examine System Highlights and distinguish EDGGG catalogue matches, predictions and personal Green Gas Giant observations.
- Select celestial bodies to inspect recorded physical, orbital, environmental and exploration properties.
- Follow bodies as they orbit, pause or accelerate the shared clock, seek an Elite-calendar date, or fit a chosen orbital period into 30 real seconds.
- Choose compressed (LOG) or linear (REAL) orbital distance and independently select realistic or exaggerated body sizes.
- Explore realistic celestial appearances, multi-star lighting, atmospheres, rings, accretion phenomena and location-aware galactic surroundings.

## Scientific and visual principles

**Journal data is the source of truth.** A recorded value is different from a computed value; an illustrative artistic choice is different from a physical prediction. Missing or contradictory data must remain visible as uncertainty, not silently become a fabricated measurement.

**Physics is separate from presentation.** Orbital propagation, physical distances, irradiance, eclipses and modeled close approaches operate on physical values. LOG spacing and EXAG body sizes make the display legible without redefining those calculations.

**Celestial appearances have traceable inputs.** Procedural variation and materials may illustrate plausible terrain, clouds or stellar activity, but the application must not claim to reproduce undocumented surface maps or simulation details from the game.

**Keep exploration offline and local.** Journals are read from the user's machine, the system catalogue is stored locally, and neither a companion cloud account nor another exploration application is required. The viewer does not scrape game-process memory or change game files.

**Balance quality with companion performance.** Maintain a bounded render loop, asynchronous work and clear controls for disabling expensive visuals. Preserve scientific correctness when reducing visual quality.

## Scope boundaries

Orbitographer is not a replacement for Elite Dangerous itself. It does not provide ship piloting, trade/mission/combat management, live spacecraft tracking, N-body evolution, guaranteed collision prediction, or a reconstruction of Frontier's procedural terrain generator. Modeled physical overlaps are clearly distinguished from game behavior.

The project prioritizes Windows. Other desktop platforms are future considerations only after Windows functionality and release quality are established.

## Technical foundation

Tauri 2, Rust, SQLite, React, TypeScript, Three.js and the Windows WebView2 runtime. The complete application uses its approved derived planetary textures, processed terrain detail tiles and validated EDAstro-derived 5,875-record nebula catalogue and attributed 72-entry EDGGG Green Gas Giant catalogue. Original Quixel scan textures and the EDAstro source CSV are not application resources.

See [requirements](requirements.md), [system architecture](../architecture/system-architecture.md) and [technical decisions](../decisions/README.md).

## Independence and attribution

Orbitographer is an unofficial community project, not affiliated with or endorsed by Frontier Developments. Elite Dangerous belongs to Frontier Developments. Third-party dependencies and incorporated materials retain their own licence conditions and attribution, separate from the GPLv3 licence for Orbitographer-owned source code.
