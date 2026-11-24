# Public-source publication boundary

**Status: preparation only.** The repository is private and does not yet contain the curated application source. A public visibility change is **not approved** merely by adding these policies.

## Core rule

Only a **new, independently reviewed source snapshot** may enter the public repository. Do not push, mirror, fork, transplant Git objects from or preserve commit history of any private maintainer repository. The initial public application snapshot must have a clean history and a reviewed file allowlist.

## Files that require special handling

- **User data:** Never commit Elite Dangerous journal histories belonging to testers, private SQLite catalogues, credentials, machine-specific paths, debug logs containing personal information or access tokens.
- **Research material:** Exclude private research libraries, third-party reference screenshots, source CSVs, archival LFS objects and development-only data.
- **Licensed textures:** Do not publish source Quixel/Fab materials, or processed derivatives as independently downloadable public Git assets, without explicit rights for that distribution format. The built application's licensing permission is a **separate question** from public-source distribution.
- **External catalogues:** Do not publish complete externally sourced or derived datasets as Git files without permission covering independent redistribution. EDAstro-derived data intended for embedded application use needs an approved source-safe build/provisioning solution.
- **Other external material:** Audit icons, fonts, copied code, screenshots, documentation examples and binary dependencies for attribution and source-redistribution rights.
- **Third-party notices:** Keep the relevant licence texts, notices and attributions for any material included in the public source and compiled release.

The public source must be reproducibly buildable **without private owner credentials or licensed source assets**. Where full production artwork or catalogue data cannot appear in Git, use independently authored alternatives or a rights-compliant provisioning method with a genuinely usable fallback. Never replace missing evidence with invented journal data.

## Publication checklist

Before approving any first public commit that contains application code:

- [ ] An Orbitographer-owned open-source licence is chosen and added, with compatible third-party licensing reviewed.
- [ ] A path allowlist and private-material denylist have been applied to the *actual candidate tree*, not just documentation.
- [ ] No private Git ancestry, tags, Git LFS objects, submodules, secrets or binary archives from private development are reachable.
- [ ] No restricted texture or external dataset is downloadable as an individual public Git object.
- [ ] A clean-room Windows checkout builds and tests with no private repository or texture path.
- [ ] Application bundles, generated frontend output, source maps, notices and installer extraction are checked separately.
- [ ] The owner reviews the complete public source and release candidate.
- [ ] The repo's GitHub collaboration/security settings and public release notes are verified before changing visibility.

Public PRs must undergo the same sensitive-file and rights checks. Maintainers must examine the **final merge result** as well as the submitted diff.
