# Validation and verification

These checks describe how to validate Orbitographer. They are targets, **not** a claim that every check has passed.

## Source and application

- A fresh Windows checkout installs locked Node dependencies with npm ci and compiles TypeScript/Vite.
- Scientific domain and UI contract tests pass using synthetic, non-personal journal fixtures.
- Rust formatting, strict Clippy and unit tests pass with the pinned MSVC toolchain.
- The native desktop app starts and imports local journals without changing source files.
- The source and built output retain all approved derived planetary maps, detail tiles, exactly one complete validated EDAstro nebula JSON, and the attributed EDGGG runtime catalogue. Check exact asset and catalogue pins; documentation screenshots must remain outside the application output.
- The public checkout contains no original Quixel source archives, unmodified scans, source CSV, personal journals, private research, secrets or private Git history.

## Scientific regressions

Test exact 64-bit SystemAddress transport, Kepler solver edge cases, incomplete hierarchies, unknown orbital phases, REAL/LOG distance and body size, system orientation, multi-star lighting and mutual eclipses. Use derived data honestly and separately from illustrative rendering.

## Visual and lifecycle checks

Inspect terrestrial worlds, stellar classes, rings, nebulae, complex binaries, camera navigation, journal follow and minimum/maximum quality modes. Confirm simulation time, body selection and scene resources remain stable across UI transitions and system changes. Test the released automatic inspection behavior (new scans and mappings select without moving the camera), explicit Fit System, Back/Forward, panel resizing and remembered inspector sections. Validate discovery evidence and threshold consistency, full-population record ranks and ties, and the distinction between Green Gas Giant predictions, catalogue matches and user observations.

Test unavailable-catalog startup recovery without overwriting existing data. Check optional generated-material cache limits, clearing, custom location, Low/Lightweight bypass and GPU gas generation with CPU fallback. Record actual performance measurements and untested hardware separately.

## Native packaging

Verify the intended application identity, per-user NSIS installer, notices, extracted resources, version, SHA-256 checksum and clean installation/uninstallation. Review the source, installer and release artifacts separately before distributing a build.

For every reported PASS, record the exact commit, Windows environment, executed command, results and any skipped/blocked cases. Do not count unexecuted checks as passed.
