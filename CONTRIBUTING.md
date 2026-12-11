# Contributing to Orbitographer

Thanks for helping make Orbitographer more useful for *Elite Dangerous* explorers. Bug reports, feature suggestions, documentation fixes and code contributions are welcome.

## Community and support

Join the [official Orbitographer Discord community](https://discord.gg/S6X4GTDMJr) for usage questions, exploration discussion, beta testing and early feedback on feature ideas. GitHub remains the authoritative source for formal issues and pull requests. Keep reports sanitized and follow [SECURITY.md](SECURITY.md) for private vulnerability reporting.

## Start with an issue

Search existing issues and pull requests first. For large changes, open an issue describing the problem and your proposed approach before you write a lot of code. Small fixes can go straight to a pull request.

To contribute code:

1. Fork this repository and create a branch from the latest public `main` for one focused change (for example, `fix/journal-import` or `docs/install-guide`).
2. Make your change and add or update tests and documentation where useful.
3. Run the relevant checks on Windows and record what passed, failed or was not run.
4. Open a pull request against `main` using the [pull request template](.github/PULL_REQUEST_TEMPLATE.md).
5. Respond to review comments. A maintainer will merge approved changes.

Use `main` as the target for ordinary pull requests, even if you reported a problem in an older installer. Version tags identify exact released source; they are not PR targets. Mention the affected release in the issue or PR. A maintainer will coordinate any backport to an older supported release line. No permanent `develop` or `stable` branch is required. See the [branching strategy](docs/REPOSITORY_WORKFLOW.md#branches-and-release-tags).

Everything needed to build a contribution should come from this repository and documented public dependencies. Do not use or request access to private maintainer files or repositories.

## Changelog impact

Every pull request must declare its changelog impact. For a notable community application change, add a concise, user-facing entry under Unreleased in [CHANGELOG.md](CHANGELOG.md), using Added, Changed, Deprecated, Removed, Fixed or Security. Include relevant scientific accuracy, data integrity, rendering, usability, performance, compatibility and security improvements, even if not immediately visible. For major features or improvements, also propose a short highlight in [WHATS_NEW.md](WHATS_NEW.md). Maintainer source transfers may follow the paired documentation procedure described in the repository workflow; the integration is not complete until the entry is merged.

Routine internal refactoring, test maintenance, trivial documentation and repository administration may be exempt; explain why in the PR. Maintainers can help write or revise entries during review. Describe final implemented behavior, acknowledge important limitations, credit contributors where appropriate and link public issues or PRs when useful. Do not duplicate entries, include private or personal information, list planned features or modify published release sections without explicit review. See the [release documentation workflow](docs/REPOSITORY_WORKFLOW.md#reviews-and-releases).

## Engineering guidelines

- **Windows first.** Test on Windows 10/11. Do not claim macOS or Linux support without testing it.
- **Use journal evidence carefully.** Keep recorded data, derived calculations and illustrative visuals distinct. Unknown or missing data must stay identifiable as such.
- **Preserve exact IDs.** Represent 64-bit Elite Dangerous identifiers as decimal strings across the Rust/JavaScript boundary.
- **Keep orbital math physical.** Respect units, orbital hierarchies, barycentres and simulation time. Display scaling must not alter scientific calculations.
- **Mind performance.** Keep background tasks bounded and the interface responsive while Elite Dangerous runs. Include relevant measurements for costly rendering changes.
- **Respect privacy.** Never commit player journals, account details, database files, access tokens or sensitive local paths. Use synthetic fixtures or sanitized screenshots and logs.
- **Respect asset rights.** The included 59 processed Fab/Quixel application textures the 5,875-record derived EDAstro catalogue and the attributed 72-entry EDGGG-derived Green Gas Giant catalogue are approved project resources under their respective terms. Do not add original Quixel scans, source archives, the original EDAstro CSV, EDGGG photographs, website artwork or source code not covered by the catalogue permission, copied game artwork or unapproved third-party resources. Do not repackage the processed textures as a standalone stock library.
- **Do not interact with the game process.** Journal files are read-only inputs. Do not inspect game memory or change game files.
- **Keep changes maintainable.** Explain nonobvious formulas, their units and their assumptions, and add regression tests where appropriate.

See the [architecture](docs/architecture/system-architecture.md), [requirements](docs/product/requirements.md) and [performance guidelines](docs/development/PERFORMANCE_STANDARD.md).

## Build and test locally

Use the Windows toolchain listed in the [README](README.md). In PowerShell:

~~~powershell
npm.cmd ci --no-audit --no-fund
npm.cmd run check:all
npm.cmd run audit:licenses
~~~

`check:all` includes documentation and module checks, Node tests, source/distribution asset checks around the TypeScript/Vite build, Rust formatting, strict Clippy and Rust tests. The licence audit examines runtime dependencies and notice requirements; it is not a legal certification.

Three verification tiers are available:

| Command | Use |
|---|---|
| `npm.cmd run check:quick` | While iterating: documentation and module checks, `tsc --noEmit`, the Node tests with a failures-first report and the Rust tests. It is not a substitute for `check:all`. |
| `npm.cmd run check:all` | Before opening a pull request. |
| `npm.cmd run check:release` | Before packaging or distribution: `check:all` plus the licence and source/distribution asset audits. |

`npm.cmd run test:report` runs the Node tests and prints only failures, then the slowest files and tests. `npm.cmd run test:profile -- --jobs 1` reports each test file's wall time, including process start-up and any timer or handle that keeps a test process alive after its tests finish.

Journal-import tests must stay hermetic. They name a synthetic journal folder through their temporary test database, and the test-only resolver ignores `ORRERY_JOURNAL_DIR` and never falls back to your real Elite Dangerous journals. Do not change the process environment inside a test; use a subprocess instead. The application itself still honours `ORRERY_JOURNAL_DIR`. For changes to rendering, journal import or packaging, test the native Windows app too.

There is no hosted CI requirement. In your PR, say which commands you actually ran and include failures or untested areas; never report an unrun check as passed.

## Licensing and attribution

Orbitographer's original application code is under **GNU GPLv3 only** (`GPL-3.0-only`); see [LICENSE](LICENSE). By contributing, you must have the right to submit your work under the applicable licence. Identify borrowed code, third-party data, references or artwork, and provide their sources and licence information.

The project does not require a contributor licence agreement (CLA), developer certificate of origin (DCO) or sign-off line. The included textures, external data and third-party trademarks keep their separate rights and terms; see [THIRD-PARTY.md](THIRD-PARTY.md).

Please also follow our [code of conduct](CODE_OF_CONDUCT.md) and [security policy](SECURITY.md).
