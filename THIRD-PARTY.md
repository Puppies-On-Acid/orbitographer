# Third-party credits, asset licences and source availability

Orbitographer is an **unofficial, independently developed Elite Dangerous companion**. It is not affiliated with, approved by, sponsored by, or endorsed by Frontier Developments. **Elite Dangerous** and related names and marks belong to Frontier Developments. Orbitographer reads local game journal files; it does not modify the game, inject code, inspect game memory, or use account credentials.

## Orbitographer application code

Original Orbitographer code is made available under **GNU GPL version 3 only** (`GPL-3.0-only`); see [LICENSE](LICENSE). The GPL declaration is **not** a claim of copyright ownership or a licence grant for the separate third-party code, artwork, data, marks and other resources described below. Their own licence terms, copyright notices and use permissions continue to apply. Keep these credits when redistributing modified projects.

For any distributed binary, the corresponding source for the relevant released revision, including scripts used to build/install it, must be made available under the applicable GPLv3 terms. Source instructions are in [README.md](README.md). The current Windows Beta uses the `package:beta` tooling in this repository; private experiments and development Git history are not part of released corresponding source.

## Fab / Quixel Megascans — incorporated textures

Orbitographer uses **30 processed terrestrial composite maps** and **29 processed terrestrial detail tiles**, with two curated manifests, derived from owner-acquired Fab Standard License materials. These **59 processed files are owner-approved for inclusion in the public Orbitographer source repository as incorporated project resources** and in the application/installer. Their presence in the repository does not turn them into GPL-licensed artwork or a separately licensed stock-texture pack.

- Licence: [Fab Standard License](https://www.fab.com/eula); its terms continue to govern the licensed content.
- Do not distribute **original** Quixel/Fab source scans, ZIP archives or original acquisition packages.
- Do not describe these processed application resources as freely relicensable GPL stock textures or assemble/distribute an unrelated standalone texture pack.
- The public repository contains only the processed, approved application resources pinned by `scripts/m7/approved-public-runtime-assets.v1.json`; SHA-256 and manifest checks guard the public-source and built output.

This records the **owner's settled distribution approval**, not a new approval request.

## EDAstro — nebula coordinate data

The complete **5,875-entry** derived runtime catalogue `src/data/nebulae/edastro-nebulae.v1.json` is **approved for inclusion as a file in the public Orbitographer source repository** and for bundling in the application. Owner-reported direct permission covers the use/inclusion, including the public-source JSON. Credit: **EDAstro, CMDR Orvidius and CMDR Marx**.

The **original source CSV** and the private research/reference tree are intentionally not copied into public Git or builds. EDAstro credits/permissions are independent of the GPL licence for original Orbitographer code; the resulting catalogue is not represented as GPL-owned data.

## EDDiscovery / EliteDangerousCore — credited classification adaptation

Orbitographer adapted **planet classification/reference-selection logic**, not artwork, from EDDiscovery/EliteDangerousCore source:

- `BodyDefinitions.cs`, copyright **2023–2025 EDDiscovery development team**
- `Planets.cs`, copyright **2016–2023 EDDiscovery development team**
- Upstream reference commit `dbc884d0c9fb8c93d6eecdcd3098e526b88be403`

The upstream materials are under **Apache License 2.0**. The adaptation changes behavior for Orbitographer's rendering/classification context. Preserve source attribution and applicable notices. See [Apache 2.0 licence text](licenses/Apache-2.0.txt) and the public code's adapted implementation. EDDiscovery contributors are **not** asserted to endorse Orbitographer. No EDDiscovery artwork is included.

## Orbitographer icon

The app's ringed-planet icon derives from an **owner-created original Canva Pro composition with no Canva stock illustrations, graphics or artwork**. The owner approved its AI-assisted stylized variants. This is Orbitographer's own application identity, **not** an Elite Dangerous or Frontier logo. The icon has already passed Windows app/installer visual review; no unspecified further Canva-stock permission or generic branding-check gate is outstanding. No claim of registered trademark or exclusive protection is made.

## Runtime dependencies and notices

Orbitographer uses third-party libraries for its UI and native Windows executable; they are **not seven unlicensed components**. The locked inventory last verified **5 frontend runtime packages and 182 Rust runtime packages, with zero licence-audit errors**. The generator `scripts/m6/dependency-licenses.mjs` inventories the exact versions and builds a detailed `THIRD-PARTY-NOTICES.txt` for the installer.

Seven **informational reviews** are recorded for these unique Rust packages:

| Component | Licence | Why flagged |
| --- | --- | --- |
| `alloc-stdlib@0.3.0` | BSD-3-Clause | Published crate omits licence text; text supplied from recorded upstream repository commit |
| `cssparser@0.37.0` | MPL-2.0 | File-level copyleft notice and covered-source access |
| `dtoa-short@0.3.5` | MPL-2.0 | Same MPL notice/source-access obligation |
| `option-ext@0.2.0` | MPL-2.0 | Same MPL notice/source-access obligation |
| `selectors@0.38.0` | MPL-2.0 | MPL obligation **and** upstream licence-text supplement |
| `webview2-com@0.39.1` | MIT | Published crate omits licence text; supplement from recorded upstream commit |
| `webview2-com-sys@0.39.1` | MIT | Same upstream MIT source as `webview2-com` |

**Four MPL packages** and **four upstream licence-text checks** overlap on `selectors`, producing **seven unique informational flags**, not eight blockers. The installed notice generator reproduces licence text and includes **exact-version `.crate` source archive URLs** for the four unmodified MPL components. **Upstream text verification completed 2026-11-24:** the supplemental files for `alloc-stdlib`, `webview2-com`, and `webview2-com-sys` match the recorded upstream `LICENSE` files **byte-for-byte at their pinned commits**. The `selectors` supplemental MPL-2.0 text matches the canonical licence file from the related public `servo/rust-cssparser` repository, blob `14e2f777f6c395e7e04ab4aa306bbcc4b0c1120e`. These checks resolve the four **text provenance** questions; the MPL source-access/notice obligations remain documented in the generated notices, not an owner reapproval request. The engineering inventory is not a legal certification.

Useful Windows commands:

```powershell
npm.cmd ci
npm.cmd run audit:licenses
npm.cmd run check
npm.cmd run package:beta
```

## Frontier terms and project boundaries

Only independently authored Orbitographer graphics and approved project resources are distributed; no Frontier/Elite Dangerous screenshots, game source files, logos, audio, game assets or proprietary binaries are included in the runtime. Use your legitimate local game journal data. For terms, consult [Frontier EULA](https://www.frontier.co.uk/legal/eula), [Frontier Code of Conduct](https://www.frontier.co.uk/legal/frontier-code-of-conduct) and [Frontier's third-party log tooling guidance](https://customersupport.frontier.co.uk/hc/en-us/articles/4405945325970-Network-Options-Configuration). This notice explains project behavior and affiliation, not a claim that Frontier approved or licensed the project.
