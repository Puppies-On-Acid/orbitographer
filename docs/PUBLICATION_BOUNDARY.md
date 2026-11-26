# Repository content and privacy rules

This repository contains the source code and reviewed resources needed to build Orbitographer. It has its own Git history, separate from the maintainers' development environments. Contributions should preserve that separation and keep private information out of source control.

## What belongs in this repository

- Orbitographer application source, tests, build instructions and documentation.
- The **30 approved processed planetary composite maps**, **29 processed terrain detail tiles** and their **two manifests**, incorporated into Orbitographer under the Fab Standard License.
- The complete validated **5,875-record derived EDAstro nebula catalogue** at `src/data/nebulae/edastro-nebulae.v1.json`, with its attribution and validation checks.
- Applicable licence texts, dependency notices and credits.

These approved processed textures and the derived catalogue are not GPL-licensed stock assets. See [third-party credits](../THIRD-PARTY.md) for their terms and attribution. Do not remove or reduce them simply because the original source packages are not included.

## What must stay out

- Player journals, local SQLite catalogues, credentials, tokens, secrets and identifiable personal logs.
- Original Quixel/Fab scans, ZIPs, unmodified source texture maps and source archives.
- The original EDAstro CSV, private research collections and unapproved third-party datasets.
- Copied game artwork, Frontier logos or files, unlicensed screenshots, and assets without adequate redistribution rights.
- Private development Git history, private-only dependencies, machine-specific paths and internal research documents.

Use synthetic test fixtures and sanitized screenshots instead of personal data. If you discover something sensitive already committed, alert maintainers privately rather than posting its contents.

## Reviewing a contribution

Before merging a PR, check that it:

1. Changes only the intended source, documentation and approved application resources.
2. Includes no personal data, credentials, original source asset archives or unrelated Git history.
3. Preserves required credits and documents any new third-party code, artwork or data.
4. Builds and passes the relevant Windows tests, with skipped checks clearly stated.
5. Preserves the verified asset manifests and catalogue integrity checks, or supplies an explicitly reviewed update when these resources change.

Review the final merged file tree, not only the individual commits. Imported maintainer changes should arrive as reviewed file changes on a feature branch, never as a mirror of another repository. See the [repository workflow](REPOSITORY_WORKFLOW.md) and [synchronization guide](development/SYNCHRONIZATION.md).

## Releases

A source merge does not automatically create an installer or a release. Before distributing a build, verify the exact source revision, Windows installer contents, licence notices, corresponding source obligations and the release artifacts. Keep evidence of the checks actually performed.
