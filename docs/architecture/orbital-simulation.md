# Orbital propagation and display scales

Orbitographer models known bodies using a validated **Keplerian two-body solution**, preserving journal-supplied hierarchy and orbital elements. An inferred orbit or missing phase is not equivalent to an observed instantaneous location.

## Physical solution

For suitable recorded elements, mean anomaly evolves as M(t) = M0 + n(t - t0), where n = 2π/P. The Kepler solver finds the eccentric anomaly from M = E - e sin(E), then calculates the orbital radius and true anomaly. Orientation comes from the journal elements and parent hierarchy. Safeguards handle invalid periods, epochs, eccentricity and unresolved parent links.

Barycentres and parent-relative offsets must be resolved consistently. Every calculation uses the **same simulated UTC**. The clock can pause, run at 1× or accelerate, and reset to Now without silently discarding a user-selected timeline when a view setting changes. Beta 0.7.0 supports Elite UTC years 0000–99999 and pauses at the upper limit. Long-range Keplerian extrapolations are not predictions of in-game positions over millennia.

The actual physical position is in metres. Lighting, eclipses, close-approach screening and other science use this physical representation, never the compressed screen position.

## Display-only scaling

- **REAL distance:** a consistent linear transform in metres per scene unit, preserving relative separations and orbital shapes.
- **LOG distance:** parent-relative compression so wide hierarchies remain navigable; it is an explicitly illustrative transform.
- **REAL body size:** known physical radii and ring radii follow the consistent size conversion; absent radii remain unknown.
- **EXAG body size:** illustrative size curves for legibility, independent of physical irradiance and encounter calculations.

An orbit path and its moving body must use the same transform at the same simulated time. LOG/EXAG does not constitute a physical scale model, and labels must not imply otherwise.

## Historical and incomplete orbits

Orbital completeness is evaluated field by field for journals of any date. When the full position is unknown, the viewport can use recorded geometry and a deterministic illustrative node or starting phase. Dashed paths mark schematic orbits. Diamonds mark unscanned ancestors or bodies without a usable shape. A recorded period can animate the illustration. Without a usable period, the placement stays static relative to its parent.

Use **View Settings → Navigation & Overlays → Recorded Data Only** to hide schematic positions and keep listed bodies and inspector measurements. Schematic placement remains illustrative in REAL view and cannot supply eclipses or encounter forecasts. Later observations can resolve an orbit without changing the body's identity.

## Lighting incomplete systems

Starlight needs only the displacement between a world and each star. When complete recorded orbits link them, that displacement is exact even if the whole group has no known absolute origin, in both Physical and Exploration views. When recorded orbits do not locate a star but every orbit between them has a recorded size, Exploration view lights the world from a labelled estimate: the recorded size, shape and period with an illustrative orientation and phase, using the star's recorded radius and temperature. Recorded Data Only and Physical view never use it, and it never enters irradiance totals, the Physical status, eclipses or forecasts. A star in an unrelated frame, or one separated by an orbit without a recorded size, stays unresolved with a stated reason. Only an unambiguous pair under a barycentre with compatible recorded size, period, eccentricity, inclination and opposed periapses can share an illustrative orbit phase. Compatible recorded nodes and phase epochs constrain missing values before seeded defaults are used. The L/T/Y companion-light inspector distinguishes recorded and estimated reflection.

## System orientation

Sol uses an astronomical J2000 ecliptic orientation. Other systems use a deterministic identity-seeded whole-system rotation so orbital planes do not all share an artificial Galactic alignment. This display transform never changes internal relative inclinations or physics.

Camera drag uses the current screen axes by default, including when the view is upside down. **View Settings → Navigation & Overlays → Camera rotation** offers **Restricted** mode for upright navigation, limited to 85° above or below the system plane. **Reset Orientation**, beside **Fit System**, restores the upright overview angle while keeping the current target and zoom. The three-axis reference appears during camera motion. A single body-list click inspects without flying the camera; double-click, Focus or the inspector preview explicitly focuses a body. In Beta 0.7.0, automatic inspection of new scans and mappings does not reframe the system; use Fit System when desired.

## Confidence

Distinguish recorded elements, derived positions, geometry-only orbits, illustrative orientation and unknown phase. Test extreme eccentricity, retrograde and inclined orbits, deep barycentre hierarchies, wide systems, large exact addresses and the continuity of visual transformations.
