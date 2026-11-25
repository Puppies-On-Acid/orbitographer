# Public-source publication boundary

**Status (2026-11-24): curated GPLv3 source validated; public release not authorized.** The independent, buildable application source was prepared through [PR #2](https://github.com/Puppies-On-Acid/orbitographer/pull/2) and its complete source tree verified on Windows. The repository remains private. Neither the source import nor any repository-policy merge authorizes public visibility, a signed installer or release.

## Core rule

Only a **new, independently reviewed source snapshot** may enter the public repository. Do not push, mirror, fork, transplant Git objects from or preserve commit history of any private maintainer repository. The initial public application snapshot must have a clean history and a reviewed file allowlist.

## Files that require special handling

- **User data:** Never commit Elite Dangerous journal histories belonging to testers, private SQLite catalogues, credentials, machine-specific paths, debug logs containing personal information or access tokens.
- **Research material:** Exclude private research libraries, third-party reference screenshots, source CSVs, archival LFS objects and development-only data.
- **Licensed textures:** The owner has approved the **30 processed application composites and 29 processed detail tiles**, with two manifests, for inclusion as incorporated resources in both public Git and the installer under the Fab Standard License. Exclude original Quixel/Fab scans, source ZIPs, unmodified maps, archives and independent texture packs. Do not relicense these resources as GPLv3 or redistribute them as a standalone stock library.
- **External catalogues:** The owner has approved the **complete 5,875-entry transformed EDAstro runtime JSON** as an incorporated public source and application resource, with credit to EDAstro, CMDR Orvidius and CMDR Marx. Preserve the full derived catalogue and its integrity checks. Exclude the original source CSV and unapproved datasets.
- **Other external material:** Audit icons, fonts, copied code, screenshots, documentation examples and binary dependencies for attribution and source-redistribution rights.
- **Third-party notices:** Keep the relevant licence texts, notices and attributions for any material included in the public source and compiled release.

The public source must be reproducibly buildable **without private owner credentials, private source texture archives or the original EDAstro CSV**. It intentionally includes the owner-approved processed application textures and complete derived runtime JSON. Do not substitute reduced textures/catalogues or invent journal data.

## Publication checklist

First source-import evidence and remaining publication gates:

- [x] Owner selected `GPL-3.0-only` for Orbitographer-owned public code. The full `LICENSE` text, credits and third-party notices are included in draft source PR #2 and were audited in its byte-identical Windows staging tree and Beta installer.
- [x] The actual 425-file source tree was curated using a pinned file allowlist and private-material checks. Git tree `96b9ed18555fbb67eeb63b4b6dbac0690f8f38f1` matches the audited source checkout exactly.
- [x] The source import commit `6a3336b0b0df8cf9ea74a29a81bf5964b6e7db38` has **only the independent public `main` root commit as parent**, not private ancestry. The public source audit rejected original archives, credential patterns, Git LFS pointers and unapproved asset paths. Reinspect the final merge tree before publishing.
- [x] Draft source PR #2 contains the approved 59 processed application textures, two manifests, complete 5,875-entry derived EDAstro JSON and credits, with original scans/archives/CSV excluded. These incorporated resources retain separate terms.
- [x] The **independent public Git checkout** was compared byte-for-byte to the audited staging tree and passed 795 Node tests, TypeScript/Vite production build, 17 Rust tests, Rust fmt/strict Clippy and dependency notice audit on Windows (November 24, 2026). The GPLv3 Beta installer from the identical source tree passed payload and owner-reported install/restart/uninstall isolation checks. The eventual combined documentation-only merge has not been rerun on Windows.
- [x] The staged production output (90 embedded files), NSIS extraction (8 packaged files), GPLv3 and third-party notices, full EDAstro rows, and processed texture pins were audited on Windows. Installer SHA-256: `003093e88c80b35306c853316b3f10a836fc1164816b6c63373843c3d0411443`.
- [ ] The owner reviews the complete public source and release candidate.
- [ ] The repo's GitHub collaboration/security settings and public release notes are verified before changing visibility.

Public PRs must undergo the same sensitive-file and rights checks. Maintainers must examine the **final merge result** as well as the submitted diff.
