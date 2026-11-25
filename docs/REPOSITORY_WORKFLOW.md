# Public repository workflow

This repository is the eventual public source and contribution destination, **not** a mirror of private development history.

## Maintainer changes

A maintainer selects an approved change, applies it to a dedicated branch in a separate public checkout, removes any private-only dependencies or assets, and submits a normal pull request to this repository's `main`. That PR is reviewed and validated on Windows before merging.

Synchronizing application code from a separate development environment must be a selective content transfer. Do not use `git push --mirror`, copy a private `.git` directory, merge unrelated private history or configure automatic publication of every development commit.

Maintain a mapping of exported source snapshots and public PRs in **maintainer-private records**; do not publish private repository paths, raw history or internal discussion.

## Community changes

After opening the repository for contributions, external developers fork the public repo and open PRs against public `main`. Maintainers review them using the same Windows, scientific correctness, privacy and asset-licensing standards.

Approved public contributions can be incorporated into separate maintainer development environments through a reviewed patch/import, rather than by merging unrelated Git histories. Track whether the changes are integrated in both code lines. Do not presume that merging a public PR updates any other repository.

## Review gates

Pull requests are preferred over direct pushes to public `main`. Before the public beta opens, enable branch protection or repository rules that block force pushes and deletion and require review, consistent with the owner's governance decisions.

**Hosted CI and automatic releases are not configured or authorized.** Until explicitly approved, Windows builds, regression tests, artefact audit and owner visual acceptance are performed locally and results are recorded manually.

## First source-import checkpoint (2026-11-24)

The owner has selected **GNU GPLv3 only** (`GPL-3.0-only`) for original Orbitographer code. The complete license and third-party credits accompany the **425-file**, independently staged source in [draft PR #2](https://github.com/Puppies-On-Acid/orbitographer/pull/2); its parent is the public repository's original `main`, not a private development commit. Windows staging, complete regression/build checks and an unsigned GPL-aware Beta installer audit and controlled install/uninstall tests were completed for this source revision.

[Foundation PR #1](https://github.com/Puppies-On-Acid/orbitographer/pull/1) established contributor policies before the independently reviewed [application-source PR #2](https://github.com/Puppies-On-Acid/orbitographer/pull/2). Their shared `.gitignore` was reconciled and the source README links to the contribution/security/publication documents. Verify the final combined source tree and test results before any future release. Each repository merge and visibility change requires separate owner authorization; opening or merging a PR is not release approval.

**Still pending:** reviewed private-to-public synchronization mechanics, community-to-private patch flow, public repository protection/security settings, separate visibility authorization and signed/published release decisions. No hosted CI has been authorized.
