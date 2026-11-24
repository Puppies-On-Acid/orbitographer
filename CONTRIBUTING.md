# Contributing to Orbitographer

Thank you for your interest in a scientifically grounded *Elite Dangerous* exploration orrery.

> **Not accepting external code yet.** This repository is private while the public source is curated and a source-code licence is selected. The workflow below takes effect when the maintainers announce that contributions are open.

## How to contribute

1. Search existing issues and pull requests before starting work; open an issue to discuss substantial changes.
2. Fork the **public** Orbitographer repository, create a focused branch in your fork and make a small, reviewable change.
3. Open a pull request against this repository's `main` with the template completed, including the tests you ran locally.
4. Keep the branch up to date with public `main`, respond to reviews, and let a maintainer merge it after approval.

Do not attempt to access or build against private maintainer repositories. Community contributions should require only the published source, openly redistributable dependencies, and documented build inputs.

## Engineering rules

- **Windows first:** Verify on Windows 10/11; do not claim macOS or Linux support without approval and real tests.
- **Science and provenance:** Keep measured journal facts separate from calculated ephemerides and illustrative planetary or stellar appearance. Missing data is not measured data.
- **Exact identifiers:** Carry Elite Dangerous 64-bit IDs as exact decimal strings, not potentially imprecise JavaScript numbers.
- **Orbital correctness:** Respect units, barycentres, hierarchy, time, relative orbit geometry and the distinction between display scaling and physical calculations.
- **Performance:** Preserve bounded work and responsiveness while Elite Dangerous is running. Report relevant Windows GPU/CPU measurements for rendering changes.
- **No redistributed private material:** Do not submit personal journals, game account information, passwords, raw or processed third-party textures without approved source-distribution rights, unreleased datasets, private research screenshots or copied unlicensed artwork.
- **No live game manipulation:** Read documented journal data; do not scan or modify game memory or game files.
- **Maintainability:** Document nonobvious formulas and units; add focused regression tests with changes.

## Local checks

The reproducible Windows source checkout instructions and exact commands will be added **with the first curated application-source commit**. Do not assume a development environment or build script is available from this preparation-only repository yet.

When the application source is present, run the documented TypeScript tests, Rust format/Clippy/tests, resource boundary checks and relevant Windows native runtime checks. Write *not run* for tests that you did not actually execute; hosted CI is not configured.

## Licensing and authorship

The Orbitographer-owned source licence is **not yet chosen**. Do not submit external code until the repository includes a licence and the maintainers have announced the contribution terms. Contributions must be the submitter's own work or legitimately reusable under compatible terms; disclose external references, third-party material and relevant licences in the PR.

A project-wide CLA, DCO, or sign-off rule has **not** been established. Do not assume one is required.

## Conduct and security

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for collaboration expectations and [SECURITY.md](SECURITY.md) for reporting vulnerabilities. Avoid posting private journal paths, usernames or log files in public issues.
