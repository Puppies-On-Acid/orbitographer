# What's New

The highlights of each Orbitographer release, written for explorers. For a fuller list of changes, see the [changelog](CHANGELOG.md).

Release headings follow [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Highlights appear under **Unreleased** until the corresponding build is actually published; published entries receive a version, release date and tag link.

## [Unreleased]

## [0.9.1] - 2026-12-21

### Fixed

Orbitographer 0.9.1 is a small update to the fourth public Beta. The System Map and 3D orrery now mark bodies known only to Spansh with ◇. If you choose to remove preferences while uninstalling, Spansh community data is turned off too, and the data already stored is kept. A leftover graphics error no longer switches gas giants to the slower rendering method, and you can build Orbitographer from a release's Source code download.

## [0.9.0] - 2026-12-20

### Added

Orbitographer 0.9.0 is the fourth public Beta. Here is what it brings.

- **Living stars.** Stars have moving granulation, starspots, prominences, flares and eruptions, and many classes get their own look: pulsating giants, hot-star winds, colliding-wind shells, banded brown dwarfs and neutron stars with light-bent discs. It is all illustrative and never changes lighting, temperatures or habitability. Choose Natural or Enhanced stellar detail in Settings.
- **Community data from Spansh, if you want it.** Turn it on to fill in what your journals leave out: missing details, bodies you have not scanned (marked ◇ Spansh) and a search that opens systems you have never visited. It is off by default, and while it is off Orbitographer never connects to the internet.
- **Science overlays.** The new Overlays button shows Hill spheres, Roche limits and lobes, Lagrange points and habitable-zone bands, all computed from your recorded journal data.
- **More from your journals.** The Body Inspector calculates escape velocity, orbital speeds, day length, equilibrium temperature, tides and more, and shows how large other bodies look from the one you select. Each section says how its values are calculated.
- **One Settings panel.** Every setting lives under one Settings button, with an Overall Quality choice of Low, Medium, High or Max.
- **Larger, adjustable text.** Interface text is larger, and you can choose Small, Normal, Large or Extra large.
- **Live journal updates.** New scans appear almost immediately.
- **Your inspector, your order.** Drag Body Inspector menus into the order you like; each kind of body remembers its own order.
- **Window position remembered.** Orbitographer reopens where and how you left it.

See the [changelog](CHANGELOG.md) for the full list of changes and limitations.

## [0.8.1] - 2026-12-12

### Fixed

Orbitographer 0.8.1 is a small update to the third public Beta.

- **System Map framing.** The System Map now reframes as you discover new bodies, just like the 3D view, and it respects your own pan and zoom.

## [0.8.0] - 2026-12-12

### Added

Orbitographer 0.8.0 is the third public Beta. Here is what it brings.

- **See distant worlds clearly.** Optional adaptive body scaling enlarges faraway planets and moons so they stay readable, with a strength slider. Orbits and recorded sizes never change, and bodies still pass naturally in front of one another.
- **A smoother start.** Upgrading your catalog shows clear progress, and opening Highlights & Records or Galactic Records for the first time stays responsive while your records load.
- **Live discoveries framed again.** New discoveries frame the system automatically, and Fit System adapts to your window and panel sizes.
- **Experimental Linux source builds.** Build Orbitographer on x86-64 Linux from source. There is no prebuilt Linux package yet.

See the [changelog](CHANGELOG.md) for the full list of changes and limitations.

## [0.7.0] - 2026-12-10

### Added

Orbitographer 0.7.0 is the second public Beta for Windows x64. Here is what it brings.

- **Gas giants with depth, and Green Gas Giants.** Gas giants now have layered atmospheres, more varied colours and storms, and illustrative cloud shadows. Orbitographer predicts which worlds may be Green Gas Giants using EDGGG's research. It matches EDGGG's catalogue of documented Green Gas Giants against your own scans, and you can record your own observations. Predictions are never presented as confirmed. Catalogue data and prediction research: EDGGG (https://ed-ggg.github.io/edggg/).
- **A discovery engine for your journals.** Find 33 kinds of exploration discovery, from unusual worlds and rings to candidate binaries and co-orbiting bodies. Set your own thresholds, inspect the measurements behind each find, and compare 22 new Galactic Records categories. Orbital relationships are modeled from your recorded orbits, not confirmed configurations.
- **A redesigned workspace.** A calmer dark and amber interface, resizable panels that remember their layout, Focus mode, Back and Forward navigation (Alt+Left / Alt+Right), galactic coordinates with distances from Sol and Sagittarius A*, and a choice of which record badges to show.
- **Scans open in the inspector.** Newly scanned or mapped planets and moons appear in the Body Inspector automatically while you follow your system, and the camera stays where you put it.
- **Clearer barycentres.** Barycentres are named after the bodies that orbit each other, and focusing one frames the bodies with known positions.
- **Exploring further in time.** The simulation calendar now runs past Elite year 9999, up to year 99999.
- **Improved resource management.** Several texture caches and generation paths make better use of large amounts of memory, many-core CPUs and capable GPUs. Performance on lower-tier hardware has not been measured systematically.
- **An optional material cache.** Turn on a cache for generated materials so revisited systems can reuse them. It is off by default and you control its size, location and clearing.

**First launch after updating** upgrades your catalog once; on very large catalogs this takes a short while. See the [changelog](CHANGELOG.md) for the full list of changes and limitations.

## [0.6.0] - 2026-11-29

### Added

Orbitographer 0.6.0 is the first public Beta: an unsigned installer for Windows x64. Here is what it brings.

- **Explore your own discoveries in 3D.** Orbitographer reads your local *Elite Dangerous* journals and turns the systems you have visited into an interactive orrery of stars, planets, moons, barycentres, rings and asteroid belts.
- **Watch systems move.** Pause time, speed it up, play the selected body's orbit in 30 seconds, follow a body along its path, or jump to an exact date in the game calendar.
- **Switch to the System Map.** A flat diagram lays out the whole system family by family, with stars grouped by barycentre and moons below their planets. Switch back to the 3D orrery at any time.
- **Choose how you see a system.** Use compressed or true-to-scale distances, enlarged or physical body sizes, and lighting that either helps you see dim worlds or shows only the calculated starlight. Texture Quality and a Lightweight preset, designed to reduce rendering work, let you trade detail for speed, for example when running beside the game.
- **Worlds drawn from your scans.** Every star class has its own look, from red dwarfs and brown dwarfs to Wolf-Rayet stars, neutron stars and black holes. Gas giants take their banding from their rotation and their colour from their temperature, rocky and icy worlds show volcanic provinces, ice fractures and, at High quality, impact craters, and atmospheres and clouds follow the gases your scans recorded.
- **Starlight, shadows and rings.** Planets and moons in multi-star systems receive calculated light from each star whose position relative to them can be worked out from your recorded orbits. Where it cannot, Exploration view may add starlight clearly labelled as an estimate, and otherwise that star is shown as unresolved. Planets and moons cast eclipse shadows on each other, and rings follow their recorded sizes, shadow their planets and catch moon shadows.
- **Find any system you have visited.** Search as you type, filter by what your journals recorded (star classes, planet classes, terraformable or landable worlds), or jump straight to your current system and follow along as you travel.
- **Inspect every body.** Select a body to see its scan details, signals and organic scans, how it stands out in its system and a rotating 3D model. Each system also shows when you first scanned it and when you last visited.
- **Your personal Galactic Records.** Highlights & Records shows the standouts of the current system and ranks your discoveries across every indexed system, with one click to fly to any record holder.
- **See the wider galaxy.** The Milky Way backdrop changes with each system's position in the galaxy. More than 5,800 catalogued nebulae (data courtesy of EDAstro, CMDR Orvidius and CMDR Marx) can appear in the sky, and the Nebulae panel tells you whether you are inside one and what is visible from there.
- **Older journals welcome.** Systems from older journals with incomplete orbit data still appear, with schematic positions clearly marked. Choose Recorded Data Only to hide schematic positions and show only orbits your journals recorded.
- **Simple setup.** On first launch, confirm your journal folder and where to keep your catalog. You can move the catalog later without losing it, and an Activity panel shows indexing progress.
- **Keep your data local.** Journal files stay on your computer and are read without being modified. Recorded values, calculations and illustrative details are kept distinct, so you always know what came from your scans.
- **Install on Windows.** Follow the [installation guide](docs/INSTALL.md) to verify and install the Beta. Because the build is unsigned, Windows may show a warning. There is no automatic updater: install a newer Beta over the old one to keep your settings and catalog.
- **Tell us how it runs.** Use the [hardware and performance form](https://github.com/Puppies-On-Acid/orbitographer/issues/new?template=hardware_performance.yml), including when everything runs well.

[Unreleased]: https://github.com/Puppies-On-Acid/orbitographer/compare/v0.9.1...main
[0.9.1]: https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.9.1
[0.9.0]: https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.9.0
[0.8.1]: https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.8.1
[0.8.0]: https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.8.0
[0.7.0]: https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.7.0
[0.6.0]: https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.6.0
