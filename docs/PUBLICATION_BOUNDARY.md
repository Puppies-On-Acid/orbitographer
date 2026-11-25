# Public-source publication boundary

**Status: preparation only.** The repository is private and does not yet contain the curated application source. A public visibility change is **not approved** merely by adding these policies.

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

Before approving any first public commit that contains application code:

- [x] Owner selected GPL-3.0-only for Orbitographer-owned public code; full licence and third-party notice/credits validated in the Windows staged public source and Beta installer. The actual public source import PR is still pending.
- [ ] A path allowlist and private-material denylist have been applied to the *actual candidate tree*, not just documentation.
- [ ] No private Git ancestry, tags, Git LFS objects, submodules, secrets or binary archives from private development are reachable.
- [ ] Public import contains precisely the 59 approved processed application textures, two manifests and 5,875-entry derived EDAstro JSON, with correct credits; excludes original scans/archives/CSV and any unapproved source or dataset. These approved resources retain their separate terms.
- [x] A clean, independent staged Windows source checkout passed 795 Node tests, TypeScript/Vite production build, 17 Rust tests, format and strict Clippy checks; the new GPLv3 Beta installer passed its payload audit and controlled installation/uninstall QA (November 24, 2026). The *new public Git branch* must still be compared byte-for-byte with the audited staging tree before first source PR.
- [x] The staged production output (90 embedded files), NSIS extraction (8 packaged files), GPLv3 and third-party notices, full EDAstro rows, and processed texture pins were audited on Windows. Installer SHA-256: `003093e88c80b35306c853316b3f10a836fc1164816b6c63373843c3d0411443`.
- [ ] The owner reviews the complete public source and release candidate.
- [ ] The repo's GitHub collaboration/security settings and public release notes are verified before changing visibility.

Public PRs must undergo the same sensitive-file and rights checks. Maintainers must examine the **final merge result** as well as the submitted diff.
