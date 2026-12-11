# Repository workflow

Orbitographer's application source and community contributions live in this repository. Maintainers may also work in separate development environments, but this repository keeps an independent Git history.

## Branches and release tags

The default branch, `main`, is the only permanent development branch. It contains the latest reviewed, buildable source and may be ahead of the current downloadable installer. A source merge does not itself publish a release. There is no permanent `develop` or `stable` branch.

Protected version tags such as `v0.7.0` identify the exact source revision for a packaged release. Browse that tag to inspect the corresponding source; use the associated GitHub release to obtain the installer. Never move, replace or delete a published version tag.

Use short-lived topic branches for focused changes:

| Pattern | Purpose |
| --- | --- |
| `feat/*` | New features |
| `fix/*` | Bug fixes |
| `docs/*` | Documentation |
| `perf/*` | Performance |
| `refactor/*` | Internal restructuring |
| `chore/*` | Maintenance |
| `research/*` | Experiments, normally in the maintainer development environment |
| `sync/*` | Reviewed maintainer source transfers |
| `release/*` | Release preparation or maintenance, only as needed |

A focused public PR is normally squash-merged after review, retaining contributor attribution; a normal merge may be appropriate when its history is useful. Delete integrated topic branches when they are no longer needed. All ordinary contributions target `main`.

### Optional release maintenance

If a released series needs a fix while `main` contains unsuitable unreleased changes, maintainers may create a temporary protected branch such as `release/0.7.x` from the appropriate published tag. A patch release on that branch must have its own verification, exact version tag, source and installer review. Review and forward-port the fix to `main` to avoid regressions. Maintainers must first establish a reviewed release-branch synchronization procedure; the ordinary main-to-main workflow must not be applied to an older release line. No release-maintenance branch is required today.

## Contributing changes

Fork the repository, create a focused branch and submit a pull request against `main`. Include the tests you ran and any relevant screenshots, limitations, licences and source references. Read [CONTRIBUTING.md](../CONTRIBUTING.md) before opening a PR.

Maintainers review each change for Windows behavior, scientific correctness, privacy and rights to redistributed materials. Use pull requests rather than direct pushes to `main`. Do not force-push or delete `main`. Hosted CI is not part of the current workflow; local test results must be recorded in PRs.

## Maintainer development and synchronization

Maintainers bring approved changes into this repository on dedicated review branches. Changes are transferred as selected files or patches, **not** by merging unrelated private Git histories, mirroring branches or overwriting the public source.

Never publish private-only assets, credentials, journals, local paths or internal research as part of synchronization. The repository's [content and privacy rules](PUBLICATION_BOUNDARY.md) apply to maintainer and community PRs alike.

A community change merged here does not automatically update other development environments. Maintainers can import it through a reviewed patch while retaining authorship, attribution and GPLv3 obligations. Conflicts must be resolved intentionally rather than silently replacing a contributor's changes. See [synchronization](development/SYNCHRONIZATION.md).

## Reviews and releases

Check the diff, provenance and final merge tree. Run relevant automated checks and native Windows tests; state clearly which checks were not run. A merged PR is not a promise of a packaged release. The release process includes a separate installer, licence, source-availability and user-experience review.

For release notes, maintain the [changelog](../CHANGELOG.md) as the authoritative record of notable integrated changes, and the explorer-facing [What's New](../WHATS_NEW.md) for major highlights. Follow Keep a Changelog and Semantic Versioning. Every PR declares changelog impact; community application PRs include appropriate entries under Unreleased or explicitly explain an exemption. Maintainers review wording, credit, limitations and public-safe references. Maintainer source transfers may use a paired documentation PR as part of the same reviewed integration sequence; complete the paired update before closing integration. Never duplicate community entries when transferring changes between development environments.

At release preparation, reconcile Unreleased against the exact candidate and previous published tag, remove or correct pending entries for reverted or deferred changes, and verify versions, dates, tag links, installer and GitHub release notes. Only publish versioned release entries when the corresponding build is released; retain Unreleased for the next cycle. Do not silently rewrite released entries or promise functionality or delivery dates on the basis of a source merge. Keep project branding and fork identification consistent with the [trademark notice](../TRADEMARK.md).

The code is licensed under [GNU GPLv3 only](../LICENSE). Third-party data and assets retain their own terms, described in [THIRD-PARTY.md](../THIRD-PARTY.md).
