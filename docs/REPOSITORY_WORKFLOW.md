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

The first curated-source PR, open-source licence selection and any later public visibility change each require their own review.
