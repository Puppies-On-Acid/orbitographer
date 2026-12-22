# Changelog

All notable changes to Orbitographer are recorded here. Entries are written for people, not copied from Git commit messages.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and release versions follow [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.9.1] - 2026-12-21

Orbitographer 0.9.1 is a small update to the fourth public Beta, with four fixes.

### Changed

- **Version 0.9.1.** The application, installer and bottom-right version display use version 0.9.1.

### Fixed

- Building from a release's Source code zip or tar.gz download no longer stops at the source asset check.
- Removing Orbitographer preferences during uninstall now also turns Spansh community data off. Stored community data is kept.
- The System Map and 3D orrery now mark bodies known only to Spansh with ◇.
- A graphics error left over from earlier drawing no longer switches gas giants to the slower rendering method.

## [0.9.0] - 2026-12-20

Orbitographer 0.9.0 is the fourth public Beta. It brings living stars, optional community data from Spansh, science overlays, more values calculated from your journals, a unified Settings panel with larger interface text, and live journal updates.

### Added

- **Living stars.** Stars show evolving granulation, starspots, faculae (clearest in Enhanced), prominences, filaments, flares and eruptions. A deterministic, illustrative activity model drives them with simulation time; each star's activity class follows the Rossby-number scale. It is never an observation or a forecast, and it never changes lighting, temperatures or habitability.
- **Stellar detail (Natural / Enhanced) and Transient stellar phenomena** settings. Enhanced reveals more of the same illustrative activity; it doesn't change timing, eligibility, lighting or luminosity.
- **Class-specific stars**, all illustrative, each under its existing optional control:
  - pulsating and asymmetric giants and supergiants;
  - red-supergiant mass ejections with dust dimming;
  - O/B and Wolf–Rayet winds with outflowing clumps;
  - decretion disks on eligible B stars;
  - banded, cloudy L/T/Y brown dwarfs;
  - white-dwarf atmosphere differences;
  - neutron-star activity profiles with turning hotspots and bursts.
- **Colliding winds.** Eligible wind pairs show a thin, glowing colliding-wind shell wrapped around the star with the weaker wind. Eligible carbon-rich Wolf–Rayet binaries trail a soft dust spiral. At true distances and sizes, the spiral is drawn at its physical size, which spans light-years, so it is effectively out of view there.
- **Neutron-star relativity.** Neutron stars show their light-bent apparent disc, lensing of the background stars behind them, and hotspots that turn with the recorded spin, smeared into bands on millisecond pulsars. Very compact neutron stars, with a recorded radius near or inside their own photon sphere, show the full enlarged disc.
- **Notes for unusual records.** The inspector notes when:
  - a recorded temperature is atypical for the star's class;
  - a neutron star's recorded mass is below the observed range, or its radius is smaller than realistic for its mass;
  - a neutron star lies inside its own photon sphere.

  White-dwarf notes state the tiny light bending at the limb, worked out from the recorded mass and radius.
- **Closer approach to stars.** You can zoom in until the granulation is resolved. The camera never passes through a star's surface.
- **Science overlays.** An Overlays button with optional science overlays: Hill spheres, Roche limits, Roche lobes, Lagrange points and habitable-zone bands that follow the stars, plus inspector panels with the values behind them, gravitational acceleration and how much of each orbit lies in the habitable zone. Everything is computed from recorded journal data with its model and assumptions shown; zones and limits are approximate criteria and do not predict stability, liquid water or life.
- **Optional community data from Spansh.** Off by default; turn it off and Orbitographer never connects to the internet. With it on:
  - Orbitographer asks Spansh once for any system your journals leave incomplete, within Spansh's request limits, and keeps the answer.
  - Bodies you have not scanned are drawn from Spansh and marked ◇ Spansh; they never count as scanned or discovered.
  - Search Spansh by system name from the ◇ Spansh button and open systems you have never visited, clearly marked as community data. Systems you opened before are found again offline in the system picker.
  - You can also import Spansh system files. Journal values always win, and community values are labelled in the inspector.
  - Community data is kept in its own file beside your catalog, or in a folder you choose.
- **FSS body count.** The system overview now shows the FSS body count.
- **Derived properties.** The Body Inspector shows more values calculated from your journal data: escape velocity, orbital speeds, rotation speed and breakup limit, gravitational redshift for white dwarfs and neutron stars, plus starlight, equilibrium temperature and implied albedo, atmosphere scale height and mass, gas retention, tides and day length in the categories they belong to, and a new Sky from this body section showing how large other bodies look from the selected one. Each section lists how its values are calculated.
- **Rearrange the Body Inspector.** Drag a menu by its title bar, or focus a menu title and press Alt+Shift+Arrow keys. Stars, planets and moons, barycentres and belt clusters each remember their own order. Settings → View → Reset inspector layout restores the default order and which menus are open.
- **Window position.** The window now reopens at the position and size you left it, including maximized, and falls back to a visible position if a monitor is no longer connected.

### Changed

- **Version 0.9.0.** The application, installer and bottom-right version display use version 0.9.0.
- **One Settings panel.** All settings now live under one Settings button in the top bar, in a redesigned panel beside the 3D view, with an Overall Quality setting (Low, Medium, High, Max). Your existing choices are kept. About links to the public repository, Discord invite and email open in your browser or email app.
- Interface text is larger, and Settings → View has a new Interface text size option: Small (the earlier size), Normal, Large or Extra large.
- New journal entries, such as scans, now appear in Orbitographer almost immediately instead of after up to six seconds.
- **One row per value.** Density, luminosity and star surface gravity now appear once, under Physical characteristics.
- **Body Inspector columns.** With two or more Body Inspector columns, menus now read top to bottom, then left to right, and an open menu no longer leaves empty space beside it.
- **Star colour and brightness.** Star colours are the plain blackbody colour of the recorded surface temperature; brown dwarfs keep their molecular colours. Stars show temperature-dependent limb darkening from published model-atmosphere coefficients (Claret & Bloemen 2011) and a soft glow scaled by temperature. Spots darken and redden according to the photosphere's temperature. Smooth dark gradients in stellar glows and volumes are dithered, and star edges are antialiased.
- **Smoother surfaces.** Photosphere detail stays smooth at every zoom level. Hot stars show soft travelling patterns, and giants show large, soft convective plumes. Chromospheres, coronae and prominences are softer and irregular.
- **Wolf–Rayet stars and white dwarfs.** Wolf–Rayet stars glow continuously into their winds, and the decorative nebula presets are removed. White dwarfs are brighter, with temperature-dependent limb darkening, and visible pulsations on variable classes.
- **Brown dwarfs.**
  - Drifting zonal bands and cloud gaps.
  - Polar weather as continuous vortices.
  - A warm glow from inside where clouds thin. It is strongest in L dwarfs, faint in late T dwarfs and absent in Y dwarfs.
  - Y-dwarf bands follow the recorded spin axis.
  - Reflected companion light keeps the atmosphere's colour.
- **Young stars.** Disks take their colour and brightness from the host star, with lit cavities and brighter inner rims. Accretion funnels are smooth streams. Edge-on disks are tidied up (a realistic edge-on look follows in a later update).
- **Black holes.** Lensing uses exact, non-rotating light deflection. Bodies behind a black hole appear only through their lensed images, while bodies, orbits and labels in front of it are never lensed.
- **Interacting binaries.** Mass-transfer streams flow from launch to arrival and persist after the stars detach.
- **Neutron-star effects.** Jets and beams appear only for eligible illustrative profiles, with jet odds that follow the recorded rotation period smoothly. The surface is the brightest element, with a tight glare, in both Natural and Enhanced. Beams, bursts and a twisted magnetosphere on rare magnetar-like profiles (about 2 % of neutron stars) are Enhanced-only.
- **Sphere detail.** Bodies use a denser sphere mesh when they are large on screen.
- **Inspector.** Stellar model notes are organised as labelled rows (recorded, derived, illustrative, unknown), and rotation periods keep millisecond precision.

### Fixed

- Planetary rings no longer show through a moon's atmosphere where two moons' atmospheres overlap in front of the rings. Rings also no longer show faintly at the very edge of a planet in front of them.
- The top bar no longer flickers every few seconds while Orbitographer checks for new journal entries.

Performance has been checked on high-end hardware only; it has not been measured on lower-tier systems. Close-up views of stars, colliding-wind shells and black holes with nearby bodies cost more GPU time than before. The Overall Quality levels are presets over existing switches for now; quality tiers tuned for lower-end systems are planned. Reports from your own PC through the hardware feedback form help.

## [0.8.1] - 2026-12-12

Orbitographer 0.8.1 is a small update to the third public Beta. It brings live-discovery framing to the System Map.

### Changed

- **Version 0.8.1.** The application, installer and bottom-right version display use version 0.8.1.

### Fixed

- The System Map now reframes to show newly discovered bodies as you explore, and keeps its framing when new scans arrive. A map you have panned or zoomed is not reset by older scans, and Fit System still refits on demand.

## [0.8.0] - 2026-12-12

Orbitographer 0.8.0 is the third public Beta. It makes distant planets and moons easier to see, keeps the app responsive while it upgrades your catalog or loads your records, frames live discoveries automatically again, and adds experimental Linux source builds.

### Added

- **Adaptive body scaling.** Optional adaptive body scaling (NLIPS) keeps distant planets and moons readable, with adjustable strength and extra enlargement where spacing allows, without changing orbital positions or recorded sizes. Natural foreground occultations remain intact; enlargement is constrained by three-dimensional spacing, not apparent overlap. Thanks to the community for the feature suggestion.
- **Experimental Linux source builds.** Build Orbitographer Beta from source on x86-64 Linux as a standalone executable, with prerequisites and launch instructions for Ubuntu 22.04 and Arch-based systems (including CachyOS), journal discovery for Elite Dangerous under Steam Proton, and the optional material cache on ext4, Btrfs and XFS. Linux support is experimental: no prebuilt Linux package is published, and it has not been verified with live Elite Dangerous under Proton, on native Linux desktops and GPU drivers beyond limited testing, or on other distributions.

### Changed

- **Version 0.8.0.** The application, installer and bottom-right version display use version 0.8.0.
- **System framing.** Restore automatic system framing during live discoveries while retaining newly scanned body inspection; improve Fit System composition and adapt fitted 3D overviews to window and panel sizes.
- **Personal source builds.** Personal standalone builds on Windows and Linux support the same stable Rust range (1.97.1 to 1.100.1) and compatible releases of Node.js 24 and 26 with npm 11, with locked dependencies and instructions for both platforms.

### Fixed

- Clearly show progress while upgrading an existing exploration catalog, including long-running database preparation.
- Keep Orbitographer responsive when opening Highlights & Records and Galactic Records for the first time, with visible feedback while records load.

Performance has been checked on high-end hardware only; it has not been measured on lower-tier systems. Reports from your own PC through the hardware feedback form help.

## [0.7.0] - 2026-12-10

Orbitographer 0.7.0 is the second public Beta. It brings layered gas giant atmospheres and Green Gas Giants, an exploration discovery engine, a redesigned workspace, and an optional cache for generated materials.

**First launch after updating.** Orbitographer upgrades your catalog once, building new discovery and record indexes from the scans it already holds. In testing on copies of very large catalogs, building the discovery index took about 18 seconds, and a separate records indexing step took about 3 seconds and grew the catalog by roughly 7%. Migration time varies with catalog size and hardware. Your journal files are only read, never changed.

### Added

#### Gas giants and Green Gas Giants

- **Layered atmospheres.** Introduced multilayer gas giant atmospheres with scientifically motivated candidate cloud decks and atmospheric hazes.
- **Cloud depth.** Added illustrative cloud-depth shading, including directional cloud shadows, elevated cloud illumination and atmospheric depth cues at Standard and High texture quality.
- **Green Gas Giant predictions.** Added an independent implementation of the EDGGG-researched Green Gas Giant prediction model.
- **EDGGG catalogue.** Integrated an offline catalogue of documented Green Gas Giants from EDGGG.
- **Your observations.** Added local user observations that can be recorded, changed or retracted.
- **Finding Green Gas Giants.** Added Green Gas Giant discovery filters, System Highlights and inspector information, clearly distinguishing catalogued bodies, predictions, uncertain candidates and personal observations.
- **Bioluminescence.** Introduced procedurally generated bioluminescent atmospheric structures, including localized night-side emission that remains visible during eclipses.

Atmospheric colors, cloud elevations and bioluminescence are illustrative models rather than measured planetary properties. Green Gas Giant predictions are not presented as confirmed discoveries, and catalogue confirmations are matched against locally scanned bodies. Gas giant atmospheres retain static cloud structures. Catalogue data and prediction research provided by EDGGG (https://ed-ggg.github.io/edggg/).

#### Exploration and discovery

- **Discovery engine.** Find 33 kinds of exploration discovery, from unusual worlds and rings to candidate binaries, co-orbiting bodies and close orbital relationships. They appear in catalog filters, System Highlights and the Body Inspector. You can also require all selected Contents criteria to occur on the same body.
- **Your own thresholds.** Set and restore personal thresholds: 23 numeric controls across 19 discoveries. Catalog searches, System Highlights and the Body Inspector all use them.
- **Discovery evidence.** Inspect the measurements behind each discovery and where they came from, and move the timeline to sampled multiple-star eclipses.
- **More Galactic Records.** 22 additional record categories compare, for example, landable-world extremes, rotation that is not tidally locked, normalized ring sizes, modeled orbital and binary relationships, irradiation contrast, recorded Guardian signals and synthesis-material coverage.
- **Automatic inspection of new scans.** Newly scanned or surface-mapped planets and moons are selected automatically in the Body Inspector while you follow your current system. The camera never moves for a scan. Turn this off with View Settings > Automatically inspect scanned and mapped bodies.

Binary, contact and Trojan results, and the multiple-star eclipse samples, are modeled screenings of your recorded orbits. They are not confirmed configurations or a complete list of events, and Trojan candidates are not tested for long-term stability.

#### Workspace and navigation

- **Panels.** Collapsible and resizable explorer and inspector panels, remembered between launches, with Focus mode and Reset layout.
- **Back and Forward.** Back and Forward navigation (Alt+Left / Alt+Right) between the systems and bodies you choose; automatic journal following updates a single history entry, and history navigation does not change the simulation clock.
- **Galactic coordinates.** System details show recorded galactic coordinates, with a copy button for full-precision values and derived distances from Sol and Sagittarius A* when the journal position is reliable.
- **Record badges.** Choose which Galactic Record badges appear in the body hierarchy and inspector. Notable records is the default and shows top-ten rankings shared by at most ten bodies. View Settings also offers all top-ten badges, sole holders only, or badges off.
- **Record shortcuts.** In the body hierarchy, press R to open a body's primary Galactic Record or Shift+R to see all of its achievements.
- **Remembered inspector sections.** Body Inspector sections remember whether you expanded or collapsed them, separately for stars, planets and moons, barycentres and belts.
- **Optional generated-material cache.** An optional cache for generated terrestrial, full-resolution gas and stellar materials, with controls for capacity, location and clearing. It is off by default; when enabled its capacity is 5 GiB by default (1–20 GiB), it contains only results generated on your PC, and it pauses at Low quality and with the Lightweight preset.

### Changed

- **Version 0.7.0.** The application, installer and bottom-right version display use version 0.7.0.
- **Gas giant variety.** Significantly expanded procedural color diversity, atmospheric bands, turbulence, storms, polar structures and variation within individual gas giant classes.
- **Interface.** Redesigned interface with a restrained dark and amber workstation style: system search and the Contents Filter now sit in the top bar, the system overview is more compact, the body list is a collapsible orbital hierarchy, the body inspector arranges properties in columns when widened, and the time controls and tooltips are more consistent.
- **Body preview and View Settings.** The resizable body preview remembers its height, places metadata alongside the model in a wide inspector, and keeps it readable when narrow. View Settings uses collapsible groups that remember what you opened. Approximate geometry markers follow Orbit lines.
- **Galactic Records lists.** Galactic Records list every qualifying record with continuous scrolling and correct shared ranks across the whole list. Find a category by search or by family; the separate category dropdown has been removed.
- **System Highlights and the Body Inspector.**
  - System Highlights now focuses on Exploration discoveries and Interesting Quirks, and groups paired candidates under their shared identity. Its Records section has been removed; Galactic Records remains available.
  - In the Body Inspector, the selected body's applicable discoveries and Interesting Quirks replace the Noteworthy Characteristics section.
- **Selection.** Selecting a body or asteroid belt no longer draws a marker or highlight around it in the orrery or System Map; the Body Inspector and the highlighted Body Hierarchy row show the selection.
- **Scans and the camera.** Newly scanned bodies no longer move the camera to a system overview; use Fit System for that view.
- **Barycentres.** Barycentres are named after the bodies that orbit each other (for example 'A + B Barycentre'), and focusing one frames its bodies with known positions.
- **Feedback form.** The hardware and performance form adds an optional standard check and a question about first visits to systems with gas giants.

#### Performance and resource management

- **GPU-generated gas giant textures.** Gas giant textures can now be generated directly on eligible GPUs, with automatic CPU fallback and existing cached textures preserved. In testing, dense systems did not finish preparing faster overall.
- **Responsive scene building.** Dense systems build their scenes in shorter steps so the interface stays more responsive during navigation.
- **Terrestrial generation on many-core CPUs.** On CPUs with 32 or more logical threads, more terrestrial textures are generated in parallel for the system you are viewing, so large planetary systems can finish preparing sooner. Background processing limits are unchanged.
- **Less repeated decoding.** On PCs with at least 32 GiB of installed RAM and 8 GiB of dedicated graphics memory, decoded terrestrial textures are kept in a bounded in-memory cache instead of being decoded again.
- **Lower GPU memory use.** Reduced GPU memory use in detailed star systems by releasing unused base planetary textures after their procedural surfaces are ready, while preserving fallback textures and visual quality.
- **Texture reuse between systems.** On GPUs with enough dedicated memory, a bounded cache of planetary base textures is reused across systems instead of being uploaded again. Its capacity adapts to detected dedicated GPU memory and installed RAM, and Low quality releases idle textures.

To size these caches and decide when GPU texture generation is used, Orbitographer reads your PC's installed RAM and dedicated graphics memory. The values stay on your computer. These changes were measured on a high-end PC; performance on lower-tier hardware and alongside Elite Dangerous has not been measured systematically for them.

#### Installation

- **Upgrades and uninstalling.** Installing 0.7.0 over an earlier Beta replaces the previous version in place. Uninstall preserves exploration data and offers separate options for preferences and the default generated material cache.

### Removed

- **Water Giant with Life filter.** Removed the unused Water Giant with Life classification from planetary discovery filters.

### Fixed

- **Startup recovery for unavailable catalogs.** If your saved catalog is missing, moved, on a disconnected drive, locked, inaccessible or unreadable, Orbitographer now lets you retry, locate an existing catalog, create a new catalog with explicit confirmation, or exit while preserving your saved journal folder and never overwriting existing files.
- **System picker.** The system picker now shows newly indexed systems without needing a filter, including after the journal or database connection is changed while indexing.
- **Atmospheric eclipses.** Atmospheric eclipses now preserve light from unobscured stars and avoid false dark patches on worlds whose modeled atmospheres are unusually extended. Two limitations remain: eclipse shadows on planets with optically thick atmospheres can still look wrong, with an abrupt dark edge, and a ring behind two overlapping foreground atmospheres can still show through them.
- **Calendar beyond year 9999.** Simulation time now continues past Elite year 9999. You can enter and seek to dates from year 0000 to 99999, and playback pauses with a notice at the upper limit. This range is a numerical and display limit; positions far from your scan dates are Keplerian extrapolations, not predictions of in-game positions over millennia.
- **Galactic dust banding.** Diffuse Galactic dust in the sky background shows less tonal banding. It is now stored at higher precision where the graphics hardware supports it and finely dithered everywhere, with the sky's appearance otherwise unchanged.
- **Texture memory.** Texture data from systems and inspected bodies you have moved away from is now released.
- **Record badges.** Opening a Galactic Record from a body badge works for ties and newly updated rankings, and keeps your current system, selection, camera and simulation time.
- **Third-party notices.** The notices now reproduce the MIT licence of Inigo Quilez's GLSL value-noise hash, which is used in the Body Inspector's black-hole sky and the optional young-star environment. The xxHash credit now lists every file that uses its constants, and the notices include the EDGGG credit.

### Security

- Windows release builds remove build-machine paths from distributed artifacts.

## [0.6.0] - 2026-11-29

The first public Beta. This entry consolidates development from the privately distributed Alpha through this release; **Changed** and **Fixed** describe differences from the Alpha that earlier testers may notice.

### Added

#### Orbital mechanics and scientific accuracy

- **Orbits from your journals.** Bodies move on Keplerian orbits calculated from the orbital elements recorded in journal scans, all synchronized on one shared simulation clock. The time at which each mean anomaly was recorded is kept separately from later, sparser scans.
- **System hierarchies.** Multi-star systems, barycentres, planets, moons and nested satellites are assembled from exact system and body identifiers. Direct parent evidence takes precedence over indirect paths, and contradictory or looping parent links are marked unresolved instead of being guessed.
- **Simulation time.** Pause, run in real time or accelerate up to 1,000,000x. **Fit Orbit** plays the selected body's orbit in 30 seconds and applies that speed to the whole system. Returning to 1x keeps the simulated time, **NOW** returns to the current UTC time, and opening another system starts it at the current time and 1x.
- **Elite Dangerous calendar.** The clock shows game-calendar dates (UTC plus 1,286 years), and you can seek to an exact game date and time without changing the playback speed.
- **Distance and size modes.** Switch between logarithmically compressed (LOG) and genuinely linear (REAL) orbital distances, and between enlarged (EXAG) and physical (REAL) body and ring sizes. Compressed spacing is continuous and relative to each host. Enlarged sizes stay ordered by recorded radius, shrink in crowded moon groups and are limited so that moons stay outside their parents and do not cover their neighbours. REAL size mode never invents an unknown radius, and display scaling never changes the underlying calculations.
- **System orientation.** Each system's orbital plane is shown at a display-only orientation within the galaxy. Sol uses the J2000 ecliptic; every other system receives a stable illustrative tilt derived from its system address, and the interface says which applies.
- **Incomplete and historical orbits.** Orbital completeness is judged field by field for journals of every era. Bodies without enough recorded geometry are placed with deterministic, visibly distinguished display-only schematics that reuse whatever size, shape and period was recorded, and unscanned ancestors are marked. When an inherited orbit cannot be resolved, the body list, inspector and focus notice name the ancestor responsible. A later valid scan replaces the schematic while keeping the body selected and followed.
- **Recorded Data Only.** Hides schematic positions while keeping every journal body and its recorded details available for inspection. Eclipses, encounter forecasts and other scientific outputs always use strict recorded orbits.
- **Encounter forecast.** On demand, screen the displayed system for overlaps of physical radii from 1 day to 10 years ahead, with estimated first-contact times and explicit coverage and computing limits. You can pause at contact, examine a refined local minimum, replay a brief encounter at 1000x and watch a monitored pair's live centre distance and surface clearance. Forecasts use fixed two-body orbits rather than full N-body dynamics and make no claim about how the game itself handles such events.
- **Modeled collision frequency.** For a forecast pair, a compact summary separates the theoretical alignment period from a modeled average interval between overlaps over windows of 1 to 50 years, and **NEXT COLLISION** moves the shared timeline to the next confirmed contact.
- **Live scan updates.** When a new scan changes the layout of the active system, bodies and their orbit paths ease smoothly into place, and the view reframes to include a newly positioned star or planet.

#### Stellar and planetary rendering

- **Original, journal-driven appearances.** Stars, planets and moons use original artwork chosen from recorded classes, temperatures, compositions and other scan data, with environmental classifications adapted from EDDiscovery/EliteDangerousCore references. The 3D view and the body inspector share the same appearance, and missing data stays neutral instead of being guessed.
- **Every supported star class.** Main-sequence O to M stars have temperature-led photospheres with convection, faculae, illustrative spots, colour-dependent limb darkening and gravity darkening from recorded rotation, radius and mass. L, T and Y brown dwarfs, T Tauri and Herbig Ae/Be stars, Wolf-Rayet, carbon and S-type stars, A/B/F supergiants, K/M giants, white dwarfs including variable types, neutron stars, black holes and the supermassive black hole each have their own treatment.
- **Brown dwarfs.** L, T and Y dwarfs show temperature-led cloud bands, condensate clumps and dim self-emission. An optional **Enhanced exposure** display aid reveals their illustrative cloud structure.
- **Neutron stars.** Illustrative jets follow the recorded spin axis, with knots that move outward on the simulation clock; their length is a display choice, not a measurement.
- **Optional illustrative stellar layers.** Off by default, because journals record none of these: young-star disks, accretion funnels and outflows that turn with the star's recorded rotation direction; dust shells and extended environments for evolved stars; O-star winds; pulsar beams that sweep at a neutron star's recorded rotation period; and a subtle brightness variation for variable white dwarfs. White dwarfs never receive jets.
- **Interacting binaries.** For resolved stellar pairs, conservative Roche-lobe screening from recorded masses, radii and orbits can draw an illustrative mass-transfer stream, focused wind, disk or hotspot. The inspector's **STELLAR INTERACTION** section, collapsed by default, separates journal facts, derived screening, assumptions and the illustrative effect.
- **Terrestrial worlds.** Rocky, icy, metal-rich and high-metal-content worlds draw on a shared material library built from processed 2K Fab/Quixel textures, selected from recorded class, temperature, composition and atmosphere. Earth-like, Water and Ammonia worlds are composed from oceans, land and cloud cover.
- **Geology.** Recorded volcanism is interpreted by substance, intensity and phase, so silicate vapour geysers, the most common recorded volcanism, are not drawn as lava plains. Magma worlds show volcanic provinces, mafic plains and solidified lava flows, and icy worlds show irregular tectonic fracture networks.
- **Impact craters.** Deterministic craters and ejecta are scaled from each world's recorded radius and gravity, with distinct rock and ice forms and fewer preserved craters where volcanism or an atmosphere resurfaces the body. Their locations, ages and history are illustrative.
- **Gas giants.** Every gas-giant family (Class I to V, water- and ammonia-based life, helium-rich, helium and water giants) has a distinct look. Band scale follows recorded rotation and radius, colour tone follows recorded temperature, the limb follows recorded gravity and composition, and storms are seeded per body.
- **Body inspector preview.** A rotating 3D model spins at the body's recorded rotation period and axial tilt on the shared simulation clock, with short warning notes below it and full provenance under **MODEL & DATA NOTES**. Clicking the model flies the main camera to the body and follows it.
- **Texture Quality.** Choose **Low**, **Standard** (default) or **High**. Low gives every star, planet and moon class a lightweight appearance with no texture generation or body effects; High adds impact craters and atmospheres and clouds.

#### Atmospheres and clouds

- **Journal-derived scattering.** Atmospheres scatter calculated starlight according to their recorded composition and pressure, using one model for the surface, clouds and limb in both the 3D view and the inspector. Opaque atmospheres hide the surface beneath them.
- **Composition-aware atmospheres.** Recorded gas fractions are interpreted with bounded phase curves and hydrostatics to estimate an illustrative cloud height and possible condensates. Where conditions allow, a seeded cloud deck of water, sulfur, ammonia, silicate, iron or mixed condensates adds reflected light above a separate diffuse haze. Uncertain and extreme regimes are identified, and the inspector labels proxy optics, candidate condensates and assumed profiles.
- **Atmospheric detail.** **Natural** or **Enhanced** (default) changes the contrast of modeled cloud and haze structure without changing atmospheric opacity.
- **Weather on living worlds.** Earth-like, Water and Ammonia worlds show seeded cyclones, latitude-dependent weather and clustered, multiscale cloud systems.

#### Rings, eclipses and illumination

- **Physical multi-star lighting.** Each star's light is calculated from its recorded radius and temperature at its physical position, so planets in multi-star systems show plausible colours, phases and relative brightness.
- **Exploration and Physical illumination.** **Exploration** (default) adds adaptive, neutral visibility assistance for dimly lit worlds. **Physical** shows only calculated starlight through a bounded observer exposure that adapts to dim systems without adding light. The 3D view and inspector share the setting, and scientific values are unchanged.
- **Planetary rings.** Rings are bounded exactly by their recorded radii, with density derived from recorded mass and labelled illustrative bands, ringlets and gaps. Icy, rocky, metal-rich and metallic rings look distinct. Rings scatter calculated starlight, receive their planet's shadow with a reddened atmospheric fringe, shadow their planet and receive moon shadows, and keep appropriate brightness at oblique viewing angles.
- **Mutual eclipses.** Planets and moons cast and receive shadows from each star separately, using finite stellar discs for umbral, penumbral and annular phases at physical positions. Shadows do not change with display scale or orientation, and bodies with missing data cast none.
- **Companion light on brown dwarfs.** L, T and Y dwarfs reflect calculated light from the other stars in their system.
- **Incomplete systems.** A body is lit by every star whose position relative to it follows from complete recorded orbits, even when the system's overall origin is unknown. In Exploration view only, stars that recorded orbits cannot fully locate may add lighting labelled as an ESTIMATE in the inspector. Physical view and Recorded Data Only never use estimated light, and no shadow is drawn from estimated geometry.
- **Asteroid belts.** Seeded, physically lit particle fields fill each belt's recorded radii, aligned to a plane inferred from planets around the same host, with composition-distinct looks and illustrative density. Particles orbit at Keplerian rates when the host's mass is recorded. Belt-cluster scan entries are listed as asteroid belts, and belts are kept distinct from genuine rings.

#### Galactic background and nebulae

- **Location-aware Milky Way.** The background sky is drawn from each system's recorded galactic position, with an illustrative disk, bulge, dust lanes and star density. Systems without a recorded position show a generic sky. The original Classic starfield and a plain background are also available, at Basic or Enhanced quality.
- **Galactic positions.** Recorded system coordinates are stored per system with their provenance, in the *Elite Dangerous* galactic frame. Existing catalogs are backfilled once from your journals.
- **EDAstro nebula catalogue.** The complete 5,875-entry derived catalogue (credit: EDAstro, CMDR Orvidius and CMDR Marx) determines whether a system is inside, hosts, may be inside or lies outside each catalogued nebula, and which nebulae are visible from there, based on apparent size, surface brightness and line-of-sight dust.
- **Nebulae panel.** Lists membership, visibility and the nearest catalogue entries with units, evidence levels and coverage, and can draw optional outlines on the sky.
- **Nebulae in the sky.** Catalogued nebulae are rendered from the system's position as exteriors, reviewed boundaries and interiors, and validated planetary-nebula host systems show an illustrative interior sky. **Nebula visibility** (Natural or Enhanced) and **Nebula previews** (Illustrative or Established) control what is shown.
- **Gravitational lensing.** Black holes bend the same location-aware sky.

#### Exploration and inspection tools

- **System catalog.** Search every visited system as you type, with paginated scrolling and no fixed system limit; the picker keeps your search and scroll position. A contents filter finds systems by recorded star classes, planet classes and terraformable or landable worlds, matching all or any criteria, combined with the text search and explained for each result.
- **Go to Current System.** Opens the latest system recorded in your journals and resumes automatic following as you travel.
- **Body list.** Shows specific scan-based classifications, including terraforming state, with All, Stars, Planets and Moons filters. A single click inspects a body without moving the camera; double-click, **F** or **Focus** flies to it and follows it.
- **Body inspector.** Shows recorded scan details, ring composition, environmental and orbital fields, body signals and organic scans, standout values among the system's scanned bodies, the provenance of calculated values and the raw cached journal fields.
- **System history.** Each system shows its first recorded scan and its last visit in UTC, taken from your local journals.
- **Highlights & Records.** Current-system highlights and personal Galactic Records: rankings across your indexed systems for body and system categories, shared ranks for ties, rank badges in the body list and inspector, and one-click navigation to any record holder.
- **Labels and orbit lines.** Optional body labels select, fly to and follow their body when clicked, and orbit lines can be hidden without affecting the simulation or camera.
- **Synthetic demonstration systems.** Clearly labelled synthetic systems in the system picker, and in the browser preview, show the rendering without personal journals.

#### System Map

- **3D Orrery / System Map switch.** A persistent toggle opens an orthographic diagram that stacks stars by barycentre, extends planets from their hosts and arranges moon families below them, with rings and belts attached to their hosts.
- **An honest diagram.** Spacing and sizes are labelled as schematic, incomplete data is marked, and scientific orbit, lighting, eclipse and encounter calculations are unchanged.
- **Shared view.** The map uses the same celestial rendering, Galactic sky, selection, inspector and clock as the Orrery, keeps its own camera and restores your Orrery view when you switch back.
- **Map controls.** Drag to pan, scroll or pinch to zoom, use the arrow keys, plus, minus and Home from the keyboard, and select a label to focus on its branch. Map labels and hierarchy links can be toggled, and labels stay bounded in crowded systems.

#### UI and accessibility

- **Camera navigation.** Orbit freely around the current screen axes, including through inverted views, or choose **Restricted** to stay upright within 85 degrees of the reference plane. Right-drag pans and releases body following, scroll or pinch zooms, and selecting a body flies the camera smoothly from wherever it is.
- **Fit System and Reset Orientation.** **Fit System** frames every known body, orbit, ring and belt in the displayed system. **Reset Orientation** eases back to the upright overview angle while keeping your target and zoom. A brief orientation guide appears during camera movement and respects reduced-motion settings.
- **Uncluttered viewport.** Scale, sky and orientation notes live in View Settings and the inspector rather than on top of the view, and lower overlays do not overlap at common window sizes.
- **Keyboard-accessible panels.** The Activity, Nebulae and Highlights & Records panels and View Settings can be used from the keyboard, close with Escape and stay layered above the controls beneath them.
- **Unobtrusive notifications.** Journal notifications appear in the header without covering controls, unchanged journal checks stay silent and errors can be dismissed.
- **Context menu.** The generic browser context menu is suppressed except in text fields, which keep cut, copy and paste.
- **Version and icon.** The application version appears in the bottom-right corner of the main window, and Orbitographer has its own ringed-planet icon.

#### Journal ingestion and database reliability

- **Direct, read-only journals.** Orbitographer reads *Elite Dangerous* journals from your local journal folder without companion apps and never modifies them. It checks for new entries every six seconds and imports only new, complete lines.
- **Local catalog.** Systems, bodies and observations are kept in a local SQLite catalog. Exact 64-bit system and body identifiers are preserved as text, and partial scans are merged without discarding earlier evidence.
- **Signals and observations.** Body signals, surface signal scans and organic scans are indexed without overwriting the original scan data.
- **One-time catalog updates.** Existing catalogs are filled in from journals already imported, adding observations, system history, galactic positions and record indexes without rewriting journals or resetting import progress.
- **Background Activity.** An **Activity** panel shows journal-indexing progress with the actual amounts processed, reports completion only after the data is saved and keeps errors visible for the session.

#### Performance and resource management

- **Light on resources.** Animation and camera movement are capped at an evenly paced 30 frames per second on any display, idle redraws are kept to a minimum and rendering pauses while the window is minimized or hidden.
- **Preparation in the background.** Each view keeps one persistent renderer. Shaders are prepared before their first use, textures are generated by background workers with bounded concurrency, priorities and cancellation, and uploads are spread across frames. The previous view stays on screen while a new system is prepared, and the new scene appears as soon as it can be drawn; final materials may continue to arrive after that. A system is never shown with another system's sky.
- **Bounded memory.** The terrestrial texture cache is limited to 256 MiB and is cleared at Low Texture Quality.
- **Features that really switch off.** Turning off a rendering feature removes its generation, shader, animation and worker work, not just its visibility.
- **Graphics recovery.** The 3D views recover after the graphics context is lost.

#### Settings and customisation

- **View Settings.** One popover groups every display control into Display & Scaling, Planetary Rendering, Stellar Rendering, Galactic Environment, Navigation & Overlays and Performance. Settings that do not apply stay visible with the reason.
- **Rendering features.** Independent switches for impact craters, atmospheres and clouds, stellar plasma, black-hole lensing, asteroid belts and nebulae.
- **Presets.** **Default** and **Lightweight**. Lightweight is designed to reduce rendering cost, for example when running beside *Elite Dangerous*; its effect on lower-end hardware has not been measured yet. Presets change only rendering cost, never orbits, positions, lighting or journal data.
- **Saved preferences.** View Settings, including the System Map choice, are validated and restored between launches. They are stored locally and never written to journal data.

#### Installation, upgrades and data preservation

- **First-run setup.** The first launch asks you to confirm the journal folder and the database storage folder, with Browse buttons, before anything is read or indexed. Create a new catalog or use an existing Orbitographer catalog; an existing default catalog is adopted in place with its history and import progress.
- **Journal & Database Connection.** Change the journal folder or move the complete catalog to a new folder through a verified copy that keeps the original for recovery. Cancellation, conflicts and errors leave the previous connection active, and an unavailable catalog shows a recovery message with **Try again**.
- **Windows Beta installer.** `Orbitographer Beta_0.6.0_x64-setup.exe` is an unsigned, per-user NSIS installer for Windows x64 that needs no administrator rights. It installs **Orbitographer Beta** with its own application identity and data folders, separate from development and Alpha builds, includes the third-party notices and is set up to download the Microsoft Edge WebView2 Runtime if it is missing. There is no automatic updater.
- **Upgrades and uninstalling.** Installing a newer Beta over an older one keeps your journal folder, database location, catalog and View Settings. The uninstaller keeps your data unless you choose its data removal option.
- **Installation guide.** A [Windows installation guide](docs/INSTALL.md), linked from the README, covers checksum verification, Windows warnings for unsigned builds, first-run setup, updating, backups, uninstalling and rollback.

#### Security, privacy and licensing

- **Local and private.** Orbitographer runs locally without an online account, game-memory access or third-party companion apps, and does not upload journal data.
- **Open source.** The original application code is licensed under GNU GPL version 3 only (`GPL-3.0-only`). Third-party libraries, processed Fab/Quixel textures and EDAstro-derived data keep their own terms, listed in [THIRD-PARTY.md](THIRD-PARTY.md).
- **Credits.** EDAstro, CMDR Orvidius and CMDR Marx for nebula data; EDDiscovery/EliteDangerousCore for classification references; Fab/Quixel for licensed source materials used in the processed planetary textures.
- **Unofficial companion.** Orbitographer is an independent fan-made companion and is not affiliated with, sponsored by or endorsed by Frontier Developments.
- Documented the [trademark and branding guidelines](TRADEMARK.md) for forks and redistribution.

#### Testing and contributor workflow

- Added `check:quick` and `check:release` verification tiers, a failures-first test reporter (`test:report`) and a per-file test profiler (`test:profile`).
- **Build from source.** Windows builds use a pinned toolchain, and a browser preview with synthetic example systems runs without personal journals.
- **Automated quality checks.** A module-boundary and import-cycle guard, strict TypeScript, Rustfmt and strict Clippy, dependency licence inventory, public asset and documentation link audits, and a synthetic journal generator for tests that never need real journals.
- **Contributor documentation.** Contributing guide, code of conduct, security policy, performance standard, pull request template and issue forms for bug reports and feature requests.
- **Hardware and performance feedback form.** Collects the Windows, WebView2, CPU, GPU, memory and display details, Orbitographer settings, *Elite Dangerous* settings and responsiveness observations needed to interpret a report, with a privacy check.
- Added a changelog and a separate [What's New](WHATS_NEW.md) summary for release highlights.

### Changed

- **Version 0.6.0.** The application, installer and bottom-right version display use version 0.6.0.
- **Standard Texture Quality.** Standard now uses the same enhanced 2K terrestrial materials, colouring and geology as High, without impact craters or atmospheres and clouds. If the enhanced materials are unavailable, the original materials remain as a disclosed fallback.
- **Camera rotation.** The camera now orbits freely around the current screen axes by default, replacing the Alpha's rotation about the system pole. The upright behaviour remains available as **Restricted** in View Settings.
- Journal-import tests no longer depend on a developer's `ORRERY_JOURNAL_DIR` setting and cannot read real journals.
- A pending worker watchdog timer no longer keeps a test process alive for 60 seconds, reducing the Node test suite from about 68 s to about 9 s on the reference Windows machine.

### Fixed

#### Stellar and planetary rendering

- With REAL orbital distances and EXAG body sizes, planets no longer appear larger than their stars; enlarged planet sizes are scaled together with the stars' sizes.

#### Atmospheres and clouds

- A background ring no longer draws over the translucent atmospheric limb of a planet or moon in front of it.
- Overlapping atmospheres no longer show a dark crescent caused by how a foreground world was layered over the atmosphere behind it. This corrects that compositing defect only: eclipse shadows on planets with optically thick atmospheres can still look wrong, with an abrupt dark edge, and remain a known limitation.
- Clouds on Earth-like, Water and Ammonia worlds no longer form unnatural branching filaments.

#### Orbital mechanics and scientific accuracy

- Contradictory parent evidence no longer depends on the order in which records are read; equally authoritative conflicts are marked unresolved and kept out of strict positions and lighting.
- Extreme but finite orbital values now make a position unavailable, with the reason shown, instead of producing invalid positions.

#### Exploration and inspection tools

- Selecting systems in quick succession can no longer let an older or failed request replace the system on screen.
- The system picker refreshes after journal imports, so newly indexed systems appear without reopening it or changing filters.

#### Journal ingestion and database reliability

- Journal events without a system address that name a different system can no longer change bodies in the active system; malformed addresses are rejected.
- Restoring an older journal no longer overwrites newer measurements; each field keeps its most recent recorded value, while late records can still fill in missing values.
- Replaced or truncated journal files are detected before reading resumes, oversized records are bounded, and a journal file that cannot be read is deferred and retried later without blocking other files or repeating completed work.
- Journal indexing now waits for a briefly busy catalog, up to the existing 10-second limit, instead of failing at once, and retries automatically on the next journal check.
- The Activity panel clears a past indexing failure once indexing succeeds again, and reports a refresh that had to defer a journal file as partially indexed rather than complete.

#### Performance and resource management

- Reduced interface pauses when opening a system or changing Texture Quality: the galactic sky is prepared in the background, texture uploads are paced to the graphics driver, and replaced graphics resources are released only after their shaders finish compiling.

### Security

- Updated the bundled SQLite library to version 3.54.1 and the URL-handling dependency to clear known advisories.
- The production app window now loads only its own bundled content under a restrictive content security policy, cannot navigate elsewhere and does not open new windows.

## Versioning and release notes

- Orbitographer versions use `MAJOR.MINOR.PATCH`. Before version `1.0.0`, the `0.x.y` beta series may change in incompatible ways. Within that series, we use minor increments for significant features or compatibility-breaking changes and patch increments for compatible fixes.
- After `1.0.0`, major versions indicate incompatible changes to documented interfaces, minor versions add compatible functionality, and patch versions deliver compatible fixes. The documented application behavior, settings and supported data interchange are the relevant compatibility surface; internal modules and private database details are not promised as stable APIs.
- The first public Beta is version `0.6.0`, without a pre-release suffix. Later Beta or release-candidate builds may use SemVer pre-release identifiers. Build metadata (for example, `+build.42`) does not affect version precedence.
- Keep the application version consistent in `package.json`, `package-lock.json`, the Rust package metadata, and installer/release metadata before publishing a version. This document does not change the version currently checked into the source.
- During development, record noteworthy changes under **Unreleased**, grouped as **Added**, **Changed**, **Deprecated**, **Removed**, **Fixed** or **Security** as appropriate. Omit empty groups.
- When a release is published, move its entries into `## [X.Y.Z[-prerelease]] - YYYY-MM-DD`, newest first. Use the actual release date in ISO 8601 format, link the heading to its release tag, and link previous versions to comparisons between published tags.
- Once the first tag exists, replace the **Unreleased** link below with a comparison against the latest published tag. Do not create historical release entries or dates without a corresponding release.
- Keep [WHATS_NEW.md](WHATS_NEW.md) focused on what explorers will notice; this changelog is the more complete history of significant changes.

Version `0.6.0` is the first public Beta release.

[Unreleased]: https://github.com/Puppies-On-Acid/orbitographer/compare/v0.9.1...main
[0.9.1]: https://github.com/Puppies-On-Acid/orbitographer/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/Puppies-On-Acid/orbitographer/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/Puppies-On-Acid/orbitographer/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/Puppies-On-Acid/orbitographer/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/Puppies-On-Acid/orbitographer/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.6.0
