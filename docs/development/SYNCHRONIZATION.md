# Contributions and source synchronization

Orbitographer accepts contributions through forks and pull requests in this repository. Fork the project, create a topic branch, and follow [CONTRIBUTING](../../CONTRIBUTING.md) and the [repository workflow](../REPOSITORY_WORKFLOW.md). Keep a PR focused and retain contributor and third-party attribution.

Maintainers exchange reviewed file changes with their development environment. This repository keeps its own Git history. Synchronization arrives on a separate feature branch and a reviewable PR; it never merges an unrelated repository history or overwrites community development automatically. Changes made independently to the same file stop for explicit resolution, including binary resources and rename/delete cases.

A merged community PR may subsequently be incorporated into a maintainer development branch. Maintainers record the reviewed public commits, authorship, licensing and local Windows checks. Importing a contribution does not automatically merge it into another development branch.

Original public application code is **GPL-3.0-only**. A public contribution does not implicitly grant permission for a separately licensed proprietary edition. Maintainers must retain the GPL rights or obtain separate permission from the relevant rights holders before such distribution. See the [GPLv3 text](../../LICENSE) and [GNU licensing FAQ](https://www.gnu.org/licenses/gpl-faq.html).

The approved **59 processed Fab/Quixel application textures**, their **two manifests**, and the complete **5,875-entry derived EDAstro runtime JSON** belong in this source tree and application under their respective terms. Preserve their approved hashes and [credits](../../THIRD-PARTY.md), including EDAstro, CMDR Orvidius, CMDR Marx, EDDiscovery/EliteDangerousCore and the Frontier disclaimer. Original scans/archives and the original source CSV must never be contributed. New textures, datasets and other external inputs need separate review.

Do not attach personal journals, credentials, local databases or source archives to PRs. Use synthetic regression fixtures. Run the local Windows checks described in the contributing guide, including source/assets, documentation, TypeScript/Vite, tests, Rust and dependency notices. Hosted CI is not required or enabled by synchronization. A source PR does not publish a release or installer.
