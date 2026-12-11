# Orbitographer — Development Roadmap

*The Living Atlas of Distant Worlds*

Orbitographer aims to bring the science, beauty and extraordinary diversity of the Elite Dangerous galaxy to life through interactive astronomical visualization, scientifically grounded simulation and personal exploration tools.

The public Beta establishes the foundation for a much larger vision: an exploration companion that not only shows you what you have discovered, but helps you understand the worlds, stars and systems you encounter.

This roadmap outlines the direction of future development. It is a living document, not a fixed release schedule. Features, priorities and implementation approaches may evolve through scientific research, technical evaluation and community feedback.

---

## Development at a Glance

| Development Area | Status |
|---|---|
| Interactive 3D Orrery | Available |
| System Map | Available |
| Personal Exploration Catalog | Available |
| Galactic Records | Available |
| Exploration discovery tools | Available in Beta 0.7.0 |
| Scientific Celestial Rendering | Available · Ongoing improvements |
| Layered gas giants and Green Gas Giant discovery | Available in Beta 0.7.0 |
| Optional generated-material cache | Available in Beta 0.7.0 |
| GPU-accelerated gas giant generation | Available on eligible GPUs · CPU fallback |
| Beta Stability and Performance | Ongoing |
| Orbital Accuracy and Scientific Analysis | Available · Ongoing validation and expansion |
| Comprehensive In-App Help | Planned |
| Advanced Astrophysics | Future development |
| Galactic Scientific Atlas | Future development |
| Planetary Surface Observation | Future development |
| Next-Generation Celestial Rendering | Future development |
| Advanced Rendering Technologies | Research |
| Experimental N-Body Physics | Research |

---

## Available Now — Public Beta

Orbitographer Beta introduces an interactive, journal-driven representation of the star systems you have explored in Elite Dangerous.

Current capabilities include:

- Interactive 3D orbital simulation.
- Flat, hierarchical System Maps.
- Animated celestial orbits and adjustable simulation time.
- Detailed planetary and stellar inspection.
- Compressed and physically scaled visualization modes.
- Exploration and Physical lighting modes.
- Multi-star illumination, eclipses and planetary ring shadows.
- Procedurally generated planetary surfaces, atmospheres and stellar environments.
- Location-dependent galactic backgrounds and catalogued nebulae.
- Searchable personal exploration catalogs.
- System Highlights, personal Galactic Records and 33 exploration discovery categories with configurable thresholds.
- Layered gas giant atmospheres, Green Gas Giant predictions, offline catalogue matches and local observations.
- Resizable panels, Focus mode, remembered inspector sections, Back/Forward navigation and automatic inspection of live scans and mappings without moving the camera.
- Optional persistent generated-material cache, GPU gas giant generation on eligible hardware and safe catalog startup recovery.
- Historical and live journal ingestion.
- Local, offline-capable operation.

Explore the [Screenshot Showcase](docs/SHOWCASE.md) to see Orbitographer in action, or visit [What's New](WHATS_NEW.md) for the latest released features.

**[Download Orbitographer Beta 0.7.0](https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.7.0)**

Beta 0.7.0, The Exploration Update, adds exploration discovery tools, a redesigned workspace and layered gas giant atmospheres. See the [Exploration Update highlights](WHATS_NEW.md#070---2026-12-10).

---

## Near-Term Development Priorities

The public Beta period focuses on strengthening the foundations of Orbitographer while incorporating feedback from the exploration community.

### Stability, Compatibility and Performance

- Address reported bugs and visual inconsistencies.
- Improve application startup and responsiveness.
- Evaluate performance across a wider range of hardware.
- Improve compatibility with lower-end systems.
- Maintain responsive operation alongside Elite Dangerous.
- Improve reliability when importing large historical journal collections.

### Orbital Accuracy and Validation

Continue improving the agreement between Orbitographer's orbital simulations and observations within Elite Dangerous.

Areas of investigation include:

- Orbital coordinate conventions and reference frames.
- Complex stellar and planetary hierarchies.
- Barycentric relationships.
- Retrograde orbits and planetary rotation.
- Axial tilt and tidal locking.
- In-game ephemeris validation.

Scientific accuracy remains a central development priority, particularly where future features depend on reliable celestial positions and physical relationships.

### Comprehensive In-App Help

Develop a fully integrated, searchable, offline Help center featuring:

- Application guides and tutorials.
- Context-sensitive assistance.
- An astronomical glossary.
- Explanations of scientific calculations and visualization modes.
- Searchable documentation.
- Troubleshooting and configuration guidance.

The goal is to make Orbitographer approachable for new explorers while providing meaningful technical information for experienced users.

### Interface and Accessibility Improvements

- Comprehensive tooltip and terminology improvements.
- Clearer explanations of controls and settings.
- Improved keyboard navigation and accessibility.
- More intuitive presentation of complex astronomical information.
- Clear distinctions between recorded, calculated, approximate and illustrative information.

### Advanced Scientific Properties

Expand the range and presentation of scientifically derived properties available when inspecting celestial bodies, building on existing derived luminosity, irradiation and physical measurements.

Potential additions and refinements include:

- Mean density.
- Escape velocity.
- Orbital velocity.
- Stellar luminosity.
- Incident stellar radiation.
- Estimated equilibrium temperature.
- Atmospheric scale height.
- Atmospheric column mass.
- Apparent angular diameter.
- Rotational and gravitational characteristics.

Derived measurements will identify their assumptions, limitations and underlying data wherever applicable.

---

## Future Development

### Galactic Scientific Atlas

*Explore the galaxy through your own discoveries.*

One of Orbitographer's major long-term ambitions is to expand beyond individual star systems into a lightweight, interactive scientific atlas of the Milky Way.

The Galactic Scientific Atlas would visualize your personal exploration history in three dimensions, providing new ways to examine the distribution of your discoveries throughout the galaxy.

Planned areas of exploration include:

- Interactive 3D maps of discovered star systems.
- Spatial distributions of stellar and planetary classes.
- Regional exploration statistics.
- Exploration history and recorded travel routes.
- Galactic density visualizations.
- Catalogued nebulae and galactic structures.
- Advanced filtering and spatial selection.
- Direct navigation from the atlas into individual system orreries.

The atlas will prioritize fast, responsive visualization of personal discoveries rather than attempting to render every star in the galaxy.

Additional exploration tools being considered include:

- Saved catalog searches.
- Favorite systems and personal bookmarks.
- Side-by-side scientific comparisons of celestial bodies and systems.
- Tools for understanding the completeness of recorded exploration data.

These additional tools remain subject to evaluation and community feedback.

---

### Advanced Astrophysics

*Understand the science behind distant worlds.*

Future scientific tools will help explorers investigate the physical processes that shape celestial environments.

#### Dynamic Habitable Zones

Visualize theoretical habitable-zone boundaries and changing stellar irradiation throughout a system.

Potential capabilities include:

- Circumstellar habitable zones.
- Circumbinary habitable zones.
- Combined irradiation from multiple stars.
- Conservative and optimistic habitable-zone models.
- Changing irradiation throughout eccentric orbits.
- Orbital exposure analysis.

These models will distinguish theoretical habitability from the terraformability and other characteristics recorded by Elite Dangerous.

#### Gravitational Influence and Orbital Stability

Explore the gravitational relationships that govern celestial systems through optional scientific overlays.

Potential visualizations include:

- Hill spheres.
- Roche limits.
- Roche lobes.
- Lagrange points.
- Gravitational influence regions.
- Effective gravitational potential.
- Approximate orbital stability indicators.

These visualizations will identify the assumptions and limitations of their underlying physical models.

#### Planetary Seasons and Climate

Investigate how planetary rotation, axial tilt and orbital motion influence illumination and environmental conditions.

Potential areas include:

- Seasonal illumination.
- Solar and sidereal days.
- Day and night duration.
- Polar days and nights.
- Substellar regions.
- Eccentric-orbit temperature and irradiation variations.
- Multi-star illumination cycles.
- Illustrative seasonal climate patterns.

Where scientifically appropriate, this information may also influence planetary surface, atmospheric and cloud rendering.

#### Tidal Forces and Internal Heating

Investigate the effects of gravitational interactions on planetary and lunar environments.

Potential applications include:

- Tidal acceleration.
- Internal heating estimates.
- Gravitational interactions between nearby bodies.
- Potential relationships between tidal heating and geological activity.
- Cryovolcanism and ice tectonics.
- Atmosphere and surface environment interactions.

Results will distinguish calculated tidal effects from uncertain interior properties and illustrative environmental interpretations.

#### Rotational Oblateness and Tidal Deformation

Investigate more physically accurate celestial body shapes, including:

- Rotational flattening.
- Equatorial bulging.
- Tidal deformation.
- Gravity darkening.
- Rapidly rotating stars.
- Strongly interacting binary systems.

These effects could improve both scientific visualization and the realism of celestial rendering.

---

### Next-Generation Celestial Rendering

*Bring the diversity of distant worlds to life.*

Orbitographer will continue developing scientifically grounded rendering techniques that reflect the immense variety of celestial environments found throughout Elite Dangerous.

#### Multi-Layer Gas Giant Atmospheres

Build on Beta 0.7.0's layered gas giant atmospheres, candidate condensate decks, illustrative cloud-depth shading, storms and polar structures. Current gas giant cloud patterns are static; future work may deepen the atmospheric model and investigate motion.

Areas of investigation include:

- Multiple cloud and condensate layers.
- Pressure- and temperature-dependent atmospheric structures.
- Differential atmospheric circulation.
- Complex storm systems and vortices.
- Polar atmospheric structures.
- Atmospheric scattering and optical depth.
- Chemistry-dependent cloud appearances.
- More distinctive visual characteristics across gas giant classes.

#### Advanced Planetary Ring Physics

Expand the scientific and visual representation of planetary ring systems.

Potential improvements include:

- More complex ring structures and density variations.
- Gravitationally influenced gaps and divisions.
- Ring particle populations.
- Illumination and scattering.
- Ring interactions with nearby moons.
- Scientifically motivated ring dynamics.

#### Aurorae and Magnetospheres

Investigate the interaction between stellar winds, planetary magnetic fields and atmospheric particles.

Potential visualizations include:

- Polar aurorae.
- Magnetospheric structures.
- Stellar-wind interaction.
- Magnetic field geometry.
- Environmental variations driven by stellar activity.

Where magnetic properties are not recorded, visualizations will remain explicitly model-dependent or illustrative.

#### Active Planetary Geology

Explore dynamic representations of geological processes across rocky and icy worlds.

Potential features include:

- Animated volcanic activity.
- Lava flows and thermal regions.
- Cryovolcanic activity.
- Geysers and eruptive phenomena.
- Tectonic and fracture structures.
- Geologically influenced atmospheric effects.

These effects will be guided by recorded planetary characteristics and scientifically plausible interpretations, rather than presented as directly observed activity.

#### Enhanced Stellar Rendering

Continue improving the appearance and behavior of stars across the stellar classification spectrum.

Potential enhancements include:

- Dynamic stellar plasma.
- Animated photospheric structures.
- Stellar convection.
- Prominences and coronal activity.
- Class-dependent stellar phenomena.
- More sophisticated stellar winds.
- Improved accretion environments and interacting binaries.

#### Secondary Illumination

Investigate additional sources of reflected illumination within celestial systems.

Potential effects include:

- Planetshine.
- Moonshine.
- Light reflected from planetary rings.
- Secondary illumination of neighboring celestial bodies.

Development will depend on scientific applicability, rendering accuracy and acceptable performance.

---

### Planetary Surface Observation

*See the universe from another world.*

A future planetary observation mode would allow explorers to experience star systems from selected locations on planetary and lunar surfaces.

Rather than functioning as a replacement for Elite Dangerous surface gameplay, this mode would serve as an astronomical observation and visualization tool.

Potential capabilities include:

- Surface-relative celestial positions.
- Observation of local sunrises and sunsets.
- Multi-star skies.
- Planetary and lunar transits.
- Solar and lunar eclipses.
- Nearby planetary rings as viewed from the surface.
- Apparent celestial body sizes and angular separations.
- Local daylight and seasonal illumination.
- Location-dependent galactic skies and visible nebulae.
- Accelerated astronomical observation through simulation time.

The long-term ambition is to let explorers observe the astronomical relationships that make each world unique.

---

## Performance and Rendering Technology

*Greater detail without sacrificing accessibility.*

Orbitographer is designed to remain responsive while running alongside Elite Dangerous. Increasing scientific and visual complexity must not come at the expense of usability.

Future performance development and research includes:

| Technology | Development Objective |
|---|---|
| Optional 30/60 FPS modes | Provide smoother animation and camera movement where hardware permits |
| Persistent procedural material caching (available) | Refine the optional cache for generated terrestrial, full-resolution gas and stellar materials |
| GPU-accelerated gas giant generation (available on eligible GPUs) | Optimize the existing path and CPU fallback; measure end-to-end gains and hardware coverage |
| GPU-accelerated terrestrial generation | Evaluate offloading suitable planetary material workloads |
| KTX2 / Basis Universal compression | Investigate reduced texture memory usage |
| Adaptive rendering and texture generation | Balance visual quality, processing time and resource consumption |
| Rendering pipeline improvements | Improve startup times, frame pacing and overall responsiveness |

New rendering technologies will be evaluated against measurable performance benefits, visual quality and hardware compatibility.

---

## Research and Experimental Concepts

The following concepts represent longer-term investigations. They are not committed features and may change significantly as research progresses.

### Experimental N-Body Physics Laboratory

*What if the Elite Dangerous galaxy could evolve?*

Investigate an optional numerical simulation environment that allows explorers to examine how celestial systems might evolve under gravitational interaction.

Potential research areas include:

- Multi-body gravitational simulation.
- Long-term orbital evolution.
- Gravitational perturbations.
- Orbital resonances.
- Binary and multiple-star dynamics.
- Orbital instability.
- Planetary migration and possible ejection scenarios.

This would be a separate experimental mode. It would not replace the journal-derived orbital simulation or imply that hypothetical outcomes occur within Elite Dangerous itself.

### Optional External Catalog Enrichment

Investigate whether supplementary astronomical catalogs could improve the completeness or scientific usefulness of recorded systems.

Any integration would be subject to:

- Explicit user choice.
- Clear data provenance.
- Appropriate licensing and attribution.
- Local journal privacy.
- Continued offline functionality.
- Transparent distinctions between recorded and externally sourced information.

### Next-Generation Graphics Technologies

Evaluate emerging graphics and compute technologies, including WebGPU, where they offer meaningful improvements to:

- Rendering efficiency.
- Procedural texture generation.
- Scientific visualization.
- Atmospheric and volumetric rendering.
- GPU-based computation.

Adoption will depend on stability, compatibility, measurable benefits and the continued ability to run alongside Elite Dangerous.

### Accreting White Dwarf Environments

Investigate scientifically plausible accretion-driven outflows and associated phenomena in appropriate white dwarf binary systems.

Such effects would only be considered where available system information and supported physical models provide a reasonable basis for their inclusion.

---

## Development Principles

Every major Orbitographer feature is guided by the following principles.

### Scientific Credibility

Use established astrophysical models and astronomical research wherever practical. Clearly distinguish recorded measurements from calculated properties, approximations and illustrative visualizations.

### Visual Realism

Represent celestial bodies and environments through scientifically motivated rendering, rather than relying solely on decorative or artistic effects.

### Performance

Maintain responsive operation across a reasonable range of hardware, particularly while Elite Dangerous is running.

### Privacy

Keep personal exploration history and journal data local. Orbitographer does not require an online account or automatic transmission of personal exploration information.

### Accessibility

Make complex astronomical information understandable without requiring an advanced background in astrophysics.

### Preservation of Recorded Discoveries

Treat Elite Dangerous journal information as the primary source of recorded system data. Unknown information must remain identifiable as unknown.

### Open Development

Welcome constructive community feedback, scientific discussion, bug reports and open-source contributions.

---

## Community Feedback and Contributions

Orbitographer's development will continue to evolve alongside the exploration community.

You can help shape its future by:

- Reporting bugs and unexpected behavior.
- Sharing hardware and performance results.
- Suggesting new scientific and exploration features.
- Providing constructive feedback on visual realism and usability.
- Identifying astronomical inaccuracies.
- Contributing documentation, research or source code.

Join the [official Orbitographer Discord community](https://discord.gg/S6X4GTDMJr) to discuss ideas, share discoveries and participate in testing. GitHub remains the formal development tracker.

Visit the [GitHub Issues](https://github.com/Puppies-On-Acid/orbitographer/issues) page to report problems or propose improvements.

If you are interested in contributing directly, read the [Contribution Guide](CONTRIBUTING.md).

---

## A Living Roadmap

Orbitographer is an ongoing exploration of what an astronomical companion application can become.

This roadmap represents the project's current ambitions and research directions. It does not guarantee specific features, release versions, implementation approaches or delivery dates. Priorities may change in response to scientific findings, technical constraints and community feedback.

The long-term goal remains the same:

**To make the distant worlds of Elite Dangerous more beautiful, understandable and scientifically meaningful.**
