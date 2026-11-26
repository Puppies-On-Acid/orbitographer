# Validation and verification

These checks describe how to validate Orbitographer. They are targets, **not** a claim that every check has passed.

## Source and application

- A fresh Windows checkout installs locked Node dependencies with npm ci and compiles TypeScript/Vite.
- Scientific domain and UI contract tests pass using synthetic, non-personal journal fixtures.
- Rust formatting, strict Clippy and unit tests pass with the pinned MSVC toolchain.
- The native desktop app starts and imports local journals without changing source files.
- The source and built output retain all approved derived planetary maps, detail tiles and exactly one complete validated EDAstro nebula JSON.
- The public checkout contains no original Quixel source archives, unmodified scans, source CSV, personal journals, private research, secrets or private Git history.

## Scientific regressions

Test exact 64-bit SystemAddress transport, Kepler solver edge cases, incomplete hierarchies, unknown orbital phases, REAL/LOG distance and body size, system orientation, multi-star lighting and mutual eclipses. Use derived data honestly and separately from illustrative rendering.

## Visual and lifecycle checks

Inspect terrestrial worlds, stellar classes, rings, nebulae, complex binaries, camera navigation, journal follow and minimum/maximum quality modes. Confirm simulation time, body selection and scene resources remain stable across UI transitions and system changes.

## Native packaging

Verify the intended application identity, per-user NSIS installer, notices, extracted resources, version, SHA-256 checksum and clean installation/uninstallation. Review the source, installer and release artifacts separately before distributing a build.

For every reported PASS, record the exact commit, Windows environment, executed command, results and any skipped/blocked cases. Do not count unexecuted checks as passed.
