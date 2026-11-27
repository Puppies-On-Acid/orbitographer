# Changelog

All notable changes to Orbitographer are recorded here. Entries are written for people, not copied from Git commit messages.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and release versions follow [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Journal-import tests no longer depend on a developer's `ORRERY_JOURNAL_DIR` setting and cannot read real journals.
- A pending worker watchdog timer no longer keeps a test process alive for 60 seconds, reducing the Node test suite from about 68 s to about 9 s on the reference Windows machine.

### Added

- Added `check:quick` and `check:release` verification tiers, a failures-first test reporter (`test:report`) and a per-file test profiler (`test:profile`).
- Added a changelog and a separate [What's New](WHATS_NEW.md) summary for release highlights.
- Documented the [trademark and branding guidelines](TRADEMARK.md) for forks and redistribution.

## Versioning and release notes

- Orbitographer versions use `MAJOR.MINOR.PATCH`. Before version `1.0.0`, the `0.x.y` beta series may change in incompatible ways. Within that series, we use minor increments for significant features or compatibility-breaking changes and patch increments for compatible fixes.
- After `1.0.0`, major versions indicate incompatible changes to documented interfaces, minor versions add compatible functionality, and patch versions deliver compatible fixes. The documented application behavior, settings and supported data interchange are the relevant compatibility surface; internal modules and private database details are not promised as stable APIs.
- Beta and release-candidate builds may use SemVer pre-release identifiers such as `0.6.0-beta.1` and `0.6.0-rc.1`. Build metadata (for example, `+build.42`) does not affect version precedence.
- Keep the application version consistent in `package.json`, `package-lock.json`, the Rust package metadata, and installer/release metadata before publishing a version. This document does not change the version currently checked into the source.
- During development, record noteworthy changes under **Unreleased**, grouped as **Added**, **Changed**, **Deprecated**, **Removed**, **Fixed** or **Security** as appropriate. Omit empty groups.
- When a release is published, move its entries into `## [X.Y.Z[-prerelease]] - YYYY-MM-DD`, newest first. Use the actual release date in ISO 8601 format, link the heading to its release tag, and link previous versions to comparisons between published tags.
- Once the first tag exists, replace the **Unreleased** link below with a comparison against the latest published tag. Do not create historical release entries or dates without a corresponding release.
- Keep [WHATS_NEW.md](WHATS_NEW.md) focused on what explorers will notice; this changelog is the more complete history of significant changes.

The current source uses version `0.5.6` in its package metadata. No tagged beta release is implied by that number alone.

[Unreleased]: https://github.com/Puppies-On-Acid/orbitographer/commits/main
