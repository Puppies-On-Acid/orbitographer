# Orbitographer — Development Roadmap

*The Living Atlas of Distant Worlds*

Orbitographer aims to bring the science, beauty and extraordinary diversity of the Elite Dangerous galaxy to life through interactive astronomical visualization, scientifically grounded simulation and personal exploration tools.

The public Beta is the foundation for a larger vision: an exploration companion that not only shows you what you have discovered, but helps you understand the worlds, stars and systems you encounter.

This roadmap describes where development is heading. It is a living document, not a release schedule. Features, priorities and approaches may change through scientific research, technical evaluation and community feedback.

---

## Development at a Glance

| Area | Status |
|---|---|
| Interactive 3D orrery and System Map | Available |
| Personal exploration catalog, discovery tools and Galactic Records | Available |
| Living stars and scientific celestial rendering | Available · Ongoing |
| Derived properties and science overlays | Available · Expanding |
| Optional Spansh community data | Available · Off by default |
| Unified Settings, quality levels and adjustable text | Available |
| Live journal updates | Available |
| Linux | Experimental · Source builds |
| Performance on a wider range of hardware | **Next** |
| Stability and compatibility | **Next** · Ongoing |
| Stellar environments follow-up | **Next** |
| Orbital accuracy and validation | Ongoing |
| Comprehensive in-app Help and tooltips | Planned |
| Exploration tools and Galactic Scientific Atlas | Future development |
| Advanced astrophysics | Future development |
| Next-generation celestial rendering | Future development |
| Planetary surface observation | Future development |
| Rendering and compute technologies | Research |
| Experimental N-body physics | Research |

---

## Available Now — Public Beta

Orbitographer turns your Elite Dangerous journals into a living, explorable record of the star systems you have visited. Everything runs locally on your PC.

**Your systems, in motion**

- An interactive 3D orrery with animated orbits, barycentres and adjustable simulation time, plus flat, hierarchical System Maps.
- Compressed and physically scaled distance and size modes, and optional adaptive body scaling that keeps distant planets and moons readable without moving them.
- Exploration and Physical lighting, multi-star illumination, eclipses and planetary ring shadows.
- Automatic framing and inspection of new scans as you explore, and new journal entries that appear almost immediately.

**Stars and worlds**

- **Living stars:** illustrative granulation, starspots, prominences, flares and eruptions, with class-specific looks for giants and supergiants, hot-star winds, colliding-wind shells, banded brown dwarfs, white dwarfs and neutron stars with light-bent discs.
- Procedurally generated planetary surfaces and atmospheres, layered gas giant atmospheres and Green Gas Giant predictions using EDGGG's research.
- Location-dependent galactic skies and catalogued nebulae.

**Science you can inspect**

- A Body Inspector that separates recorded, derived and illustrative values, and calculates more from your journal data: escape velocity, orbital speeds, equilibrium temperature, atmosphere scale height, gas retention, tides, day length, and how large other bodies look from the one you select.
- Optional science overlays: Hill spheres, Roche limits and lobes, Lagrange points and habitable-zone bands that follow the stars, each with the values and assumptions behind it.

**Exploration tools**

- A searchable personal catalog, System Highlights, personal Galactic Records and 33 kinds of exploration discovery with your own thresholds.
- **Optional community data from Spansh.** It is off by default, and while it is off Orbitographer makes no network connection. When on, it fills in what your journals leave out, clearly marked as community data, and lets you open systems you have never visited. Journal values always win.

**A workspace that fits you**

- One Settings panel with an Overall Quality setting (Low, Medium, High, Max) and adjustable interface text size.
- Resizable panels, Focus mode, Back and Forward navigation, a Body Inspector you can rearrange, and a window that reopens where you left it.
- An optional generated-material cache, GPU gas giant generation on eligible hardware and safe catalog startup recovery.

**[Download the latest Orbitographer Beta](https://github.com/Puppies-On-Acid/orbitographer/releases)** · [What's New](WHATS_NEW.md) · [Screenshot Showcase](docs/SHOWCASE.md)

The installer is for Windows x64 and is tested on Windows 11. Experimental Linux builds can be made from source; see the [Linux source build guide](docs/development/linux-source-builds.md).

### Releases so far

| Release | Highlights |
|---|---|
| [0.9.1](https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.9.1) | Spansh marks in the map and orrery, uninstall and source download fixes |
| [0.9.0 — The Living Stars Update](https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.9.0) | Living stars, optional Spansh community data, science overlays, derived properties, unified Settings, larger adjustable text, live journal updates |
| [0.8.1](WHATS_NEW.md#081---2026-12-12) | System Map framing during live discoveries |
| [0.8.0 — The Clarity Update](WHATS_NEW.md#080---2026-12-12) | Adaptive body scaling, smoother startup and records, live discovery framing, experimental Linux source builds |
| [0.7.0 — The Exploration Update](WHATS_NEW.md#070---2026-12-10) | Discovery engine, layered gas giants and Green Gas Giants, redesigned workspace, optional material cache |
| [0.6.0](WHATS_NEW.md#060---2026-11-29) | First public Beta |

---

## Next

These are the areas we expect to work on first. Order and scope can change with your feedback.

### Performance on a Wider Range of Hardware

So far, performance has been checked on high-end hardware only. The Overall Quality levels are currently presets over existing switches; the next step is to make each level genuinely cheaper where it matters.

- Make demanding features scale down inside each level: stellar surfaces and volumes, mesh detail, lensing and render resolution.
- Measure frame time and memory budgets for each level.
- Suggest a sensible starting level from your hardware.
- Keep Orbitographer responsive while Elite Dangerous is running.

Reports through the [hardware and performance form](https://github.com/Puppies-On-Acid/orbitographer/issues/new?template=hardware_performance.yml) directly shape this work, including reports that everything runs well.

### Stability and Compatibility

- Fix reported bugs and visual inconsistencies.
- Improve startup reliability and responsiveness with very large journal collections.
- Mature the Linux build toward a supported release. Windows and Linux come first; macOS will be considered after that.

### Stellar Environments Follow-Up

Beta 0.9.0 brought stars to life. The follow-up completes the picture around them:

- Young-star disks rebuilt as true 3D dust volumes, so edge-on disks show their dark dust lane and flared lobes, and cast realistic shadows.
- More detail around accreting compact objects, eccentric-binary screening and young-star winds.
- Black-hole jets and the flow around Sagittarius A*.

### Orbital Accuracy and Validation

Continue improving the agreement between Orbitographer's orbits and what Elite Dangerous shows in game:

- Orbital coordinate conventions and reference frames.
- Complex stellar and planetary hierarchies and barycentric relationships.
- Retrograde orbits, axial tilt, rotation and tidal locking.
- Validation against in-game ephemerides.

Many features depend on reliable positions, so accuracy stays a central priority.

---

## Planned

### Comprehensive In-App Help and Tooltips

An integrated, searchable and offline Help center:

- Guides and tutorials, with context-sensitive help from panels and settings.
- An astronomical glossary and explanations of every calculation and visualization mode.
- Troubleshooting and setup guidance.
- Consistent tooltips for every control, with full keyboard and screen-reader support.

The goal is an app that new explorers can pick up easily, while experienced users can see exactly how every value is worked out.

### Clearer Interaction

- An easier-to-read Encounter Forecast.
- Right-click menus for systems and bodies.
- Continued keyboard navigation and accessibility work.

---

## Future Development

### Exploration Tools and the Galactic Scientific Atlas

*Explore the galaxy through your own discoveries.*

A lightweight, interactive 3D atlas of your own exploration history, built for speed rather than rendering every star in the galaxy:

- Interactive maps of the systems you have visited, with spatial filtering and selection.
- Distributions of stellar and planetary classes, regional statistics and density views.
- Exploration history and recorded routes.
- Catalogued nebulae and galactic structures.
- Direct navigation from the atlas into each system's orrery.

Smaller exploration tools under consideration:

- Saved catalog searches, favorite systems and bookmarks.
- Side-by-side scientific comparison of bodies and systems.
- A clear view of which measurements your journals actually recorded, and which remain unknown.
- More Galactic Records categories.

### Advanced Astrophysics

*Understand the science behind distant worlds.*

Building on the derived properties and science overlays now available:

- **Seasons and climate:** seasonal illumination, polar days and nights, substellar regions, and irradiation changes along eccentric orbits and under several stars.
- **Tidal forces and internal heating:** tidal heating estimates and their possible links to volcanism, cryovolcanism and atmospheres.
- **Shapes of stars and worlds:** rotational flattening, tidal deformation and gravity darkening on fast-spinning stars and close binaries.

Calculated results will always be kept distinct from uncertain interior properties and illustrative interpretations.

### Next-Generation Celestial Rendering

*Bring the diversity of distant worlds to life.*

- **Active geology:** volcanic and cryovolcanic activity, geysers and thermal regions, guided by recorded volcanism rather than presented as observed events.
- **Planetary rings:** richer structure, moon-carved gaps, particle populations and scattering.
- **Aurorae and magnetospheres:** stellar-wind interaction and magnetic field structures, explicitly illustrative where magnetic properties are not recorded.
- **Secondary illumination:** planetshine, moonshine and light reflected from rings.
- **Celestial body geometry:** adaptive meshes, irregular small bodies and dynamic level of detail.
- **Gas giants in motion:** deeper atmospheric models and moving cloud patterns.
- **Circumstellar nebulae:** illustrative Wolf–Rayet ejecta, luminous blue variable nebulae, wind-blown bubbles and red-supergiant shells.

### Planetary Surface Observation

*See the universe from another world.*

An astronomical observation mode that shows the sky from a chosen spot on a planet or moon. It is a viewing tool, not a replacement for surface gameplay:

- Local sunrises, sunsets, transits and eclipses.
- Multi-star skies and nearby rings seen from the surface.
- Apparent sizes and separations of other bodies.
- Location-dependent galactic skies and visible nebulae.
- Accelerated observation through simulation time.

---

## Performance and Rendering Technology

*Greater detail without sacrificing accessibility.*

Orbitographer is designed to run alongside Elite Dangerous. New detail must never come at the cost of responsiveness.

| Technology | Objective |
|---|---|
| Quality levels that scale real cost | Make Low and Medium genuinely lighter, with measured budgets per level |
| Optional 60 fps camera movement | Smoother interaction where hardware allows; the current cap is 30 fps |
| GPU-accelerated terrestrial generation | Move suitable planetary material work to the GPU (gas giants already use it on eligible GPUs) |
| Texture compression (KTX2 / Basis Universal) | Reduce texture memory |
| Material memory and channel packing | Lower memory use and unify budgets across generated materials |
| Journal ingestion and database efficiency | Faster imports and lower overhead across the whole application |

New technologies are adopted only where they bring measurable benefits in performance, visual quality and hardware compatibility.

---

## Research and Experimental Concepts

These are longer-term investigations, not committed features.

### Experimental N-Body Physics Laboratory

*What if the Elite Dangerous galaxy could evolve?*

An optional, separate simulation mode for exploring how systems might evolve under gravitational interaction: perturbations, resonances, multiple-star dynamics, instability, migration and ejection. It would never replace the journal-derived orbits or suggest that hypothetical outcomes happen in game.

### Next-Generation Graphics and Compute

Evaluate WebGPU and GPU-based computation for rendering, procedural generation and volumetric effects, adopted only where stability, compatibility and measurable gains allow.

### Accreting White Dwarf Environments

Investigate scientifically plausible accretion-driven phenomena in white dwarf binaries, only where the recorded system information and established models give a reasonable basis.

---

## Development Principles

### Scientific Credibility

Use established astrophysical models and research. Clearly distinguish recorded measurements from calculated properties, approximations and illustrative visualization.

### Visual Realism

Render celestial bodies and environments from scientific motivation, not decoration alone.

### Performance

Stay responsive across a reasonable range of hardware, especially while Elite Dangerous is running.

### Privacy

Keep your exploration history and journal data on your PC. Orbitographer needs no account. Optional features that go online, such as Spansh community data, are off by default, and Orbitographer makes no network connection while they are off.

### Accessibility

Make complex astronomy understandable without an advanced background in astrophysics.

### Preservation of Recorded Discoveries

Your journals are the primary source of system data. Community data is labelled and never overrides what you recorded, and unknown information stays identifiable as unknown.

### Open Development

Welcome constructive feedback, scientific discussion, bug reports and open-source contributions.

---

## Community Feedback and Contributions

Orbitographer evolves alongside the exploration community. You can help shape it by:

- Reporting bugs and unexpected behavior.
- Sharing hardware and performance results.
- Suggesting scientific and exploration features.
- Giving feedback on visual realism and usability.
- Pointing out astronomical inaccuracies.
- Contributing documentation, research or code.

Join the [official Orbitographer Discord community](https://discord.gg/S6X4GTDMJr) to discuss ideas, share discoveries and take part in testing. GitHub remains the formal development tracker: visit [GitHub Issues](https://github.com/Puppies-On-Acid/orbitographer/issues) to report problems or propose improvements, and read the [Contribution Guide](CONTRIBUTING.md) if you would like to contribute directly.

---

## A Living Roadmap

This roadmap reflects current ambitions and research directions. It does not guarantee specific features, versions, approaches or dates; priorities may change with scientific findings, technical constraints and community feedback.

The long-term goal remains the same:

**To make the distant worlds of Elite Dangerous more beautiful, understandable and scientifically meaningful.**
