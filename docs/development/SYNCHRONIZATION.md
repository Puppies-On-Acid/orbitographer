# Synchronizing changes and contributions

Pull requests are the normal way to contribute to Orbitographer. See [CONTRIBUTING](../../CONTRIBUTING.md) and the [repository workflow](../REPOSITORY_WORKFLOW.md).

Maintainers may exchange reviewed source changes with separate development environments. This repository keeps its own Git history. Each transfer should use a dedicated feature branch and a reviewable PR rather than merging unrelated histories or automatically copying every development commit.

The ordinary synchronization path targets `main` in the public repository and the maintainer's reviewed development line. All standard community pull requests target public `main`. A protected release tag identifies the exact published source and is not a synchronization destination. An optional `release/<major>.<minor>.x` maintenance line must use a separately reviewed branch-aware process before any transfers occur; preserve the main-line synchronization record, review the precise release source and forward-port fixes to `main`. See the [branching strategy](../REPOSITORY_WORKFLOW.md#branches-and-release-tags).

If the same file was changed independently, resolve the conflict explicitly. This includes binary resources, renamed files and deletions. A community PR merged here does not automatically update another development environment; maintainers must review its authorship, licence and Windows test results before importing it elsewhere.

Original Orbitographer application code is **GPL-3.0-only**. Contributions are made under the applicable project licence; contributing does not implicitly grant permission for a separately licensed proprietary edition. See the [GPLv3 text](../../LICENSE) and [GNU licensing FAQ](https://www.gnu.org/licenses/gpl-faq.html).

The repository includes **59 approved processed Fab/Quixel application textures**, their **two manifests**, the complete **5,875-entry EDAstro-derived runtime catalogue**, and the attributed **72-entry EDGGG-derived Green Gas Giant catalogue**. Keep these files, their integrity checks and the [third-party credits](../../THIRD-PARTY.md). Do not contribute original texture archives, original EDAstro CSV files, EDGGG artwork or source code not covered by the catalogue permission, or unapproved external materials.

Never attach personal journals, credentials, databases or private research to PRs. Use synthetic fixtures. Run the relevant Windows checks in the contributing guide and report actual outcomes. Synchronizing source is not the same as packaging or publishing a release.
