# Contributing to Orbitographer

Thank you for your interest in a scientifically grounded *Elite Dangerous* exploration orrery.

> **Not accepting external code yet.** Orbitographer-owned application code uses GNU GPLv3 only (`GPL-3.0-only`). The curated application-source import is under review in [PR #2](https://github.com/Puppies-On-Acid/orbitographer/pull/2). This repository remains private; the workflow below applies when maintainers explicitly open it for contributions.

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
- **No redistributed private material:** Do not submit personal journals, account information, passwords, original Quixel/Fab source scans, raw texture archives, original EDAstro CSV, private research screenshots or copied unlicensed artwork. The 59 owner-approved processed Fab application resources and full derived EDAstro runtime JSON are intentionally included in the reviewed public application source under their own terms; contributors must not add unapproved assets or repackage the processed textures as a standalone stock library.
- **No live game manipulation:** Read documented journal data; do not scan or modify game memory or game files.
- **Maintainability:** Document nonobvious formulas and units; add focused regression tests with changes.

## Local checks

The first curated application-source commit is on the separate PR #2 branch, not yet on `main`. Once the reviewed source is merged, follow the toolchain/setup requirements in the root README (Node.js 24.21.0, npm 11.19.0, Rust 1.98.1 with Windows MSVC, Visual Studio C++ Build Tools and WebView2), then run in a Windows PowerShell checkout:

```powershell
npm.cmd ci --no-audit --no-fund
npm.cmd run check:all
npm.cmd run audit:licenses
```

`check:all` runs documentation/module checks, Node regression tests, TypeScript/Vite build and Rust formatting, strict Clippy and unit tests. `audit:licenses` inventories runtime dependencies and flags applicable source/notice obligations; it is not legal clearance. When relevant, perform a native Windows launch and asset/installer payload checks as well. Hosted CI is not configured. Report actual results and mark any check you did not run as **not run**.

## Licensing and authorship

Orbitographer-owned application code uses **GNU GPL version 3 only** (`GPL-3.0-only`). The complete GPLv3 text is already present as `LICENSE` in [the curated source PR #2](https://github.com/Puppies-On-Acid/orbitographer/pull/2), pending merge. Do not submit external code until that source PR is reviewed, the repository is opened for contributions, and the contributor terms are announced. Contributions must be the submitter's own work or legitimately reusable under compatible terms; disclose external references, third-party material and relevant licences in the PR. Separately licensed third-party textures, catalogues and trademarks are not relicensed by GPLv3.

A project-wide CLA, DCO, or sign-off rule has **not** been established. Do not assume one is required.

## Conduct and security

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for collaboration expectations and [SECURITY.md](SECURITY.md) for reporting vulnerabilities. Avoid posting private journal paths, usernames or log files in public issues.
