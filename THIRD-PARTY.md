# Third-party credits and licences

Orbitographer is an **unofficial, independently developed Elite Dangerous companion**. It is not affiliated with, approved by, sponsored by, or endorsed by Frontier Developments. **Elite Dangerous** and related names and marks belong to Frontier Developments. Orbitographer reads local game journal files; it does not modify the game, inject code, inspect game memory, or use account credentials.

## Orbitographer application code

Original Orbitographer code is made available under **GNU GPL version 3 only** (`GPL-3.0-only`); see [LICENSE](LICENSE). The GPL declaration is **not** a claim of copyright ownership or a licence grant for the separate third-party code, artwork, data, marks and other resources described below. Their own licence terms, copyright notices and use permissions continue to apply. Keep these credits when redistributing modified projects.

For any distributed binary, the corresponding source for the relevant released revision, including scripts used to build/install it, must be made available under the applicable GPLv3 terms. Source instructions are in [README.md](README.md). The Windows beta installer can be built with the `package:beta` tooling in this repository. Source for distributed builds must match the version being distributed.

## Fab / Quixel Megascans — incorporated textures

Orbitographer uses **30 processed terrestrial composite maps** and **29 processed terrestrial detail tiles**, with two curated manifests, derived from owner-acquired Fab Standard License materials. These **59 processed files are included as incorporated project resources** in the repository and application/installer under their applicable licence terms. Their presence in the repository does not turn them into GPL-licensed artwork or a separately licensed stock-texture pack.

- Licence: [Fab Standard License](https://www.fab.com/eula); its terms continue to govern the licensed content.
- Do not distribute **original** Quixel/Fab source scans, ZIP archives or original acquisition packages.
- Do not describe these processed application resources as freely relicensable GPL stock textures or assemble/distribute an unrelated standalone texture pack.
- The repository contains the processed application resources pinned by `scripts/m7/approved-public-runtime-assets.v1.json`; SHA-256 and manifest checks guard the public-source and built output.

## EDAstro — nebula coordinate data

The complete **5,875-entry** derived runtime catalogue `src/data/nebulae/edastro-nebulae.v1.json` is included in the Orbitographer source repository and bundled with the application under the project's permission to use the transformed catalogue. Credit: **EDAstro, CMDR Orvidius and CMDR Marx**.

The **original source CSV** and private research materials are not included in this repository or application builds. EDAstro credits/permissions are independent of the GPL licence for original Orbitographer code; the resulting catalogue is not represented as GPL-owned data.

## EDGGG — confirmed Green Gas Giant catalogue data

The derived runtime catalogue `src/data/ggg/edggg-catalogue.v1.json` (72 confirmed Green Gas Giants: system and body designations, published galactic coordinates and published characteristics) is built from the EDGGG catalogue and included in the Orbitographer source repository and application with the EDGGG maintainer's permission. Source: **EDGGG — https://ed-ggg.github.io/edggg/** (repository https://github.com/ed-ggg/edggg, commit `ac1c4498516560a8dd0348a2f650e7a141fe4d2a`, retrieved 2026-12-05).

The EDGGG maintainer permits the use and distribution of EDGGG material with attribution to the site. Orbitographer uses only the catalogue data above and, in the test fixture `tests/fixtures/ggg-reference-cases.json`, twelve published preset inputs from EDGGG's "How a Green Gas Giant happens" page (credited to EDGGG and contributors). No EDGGG photographs, screenshots, website artwork or source code are included. Orbitographer's Green Gas Giant appearance predictor is an independent implementation of the rule published by EDGGG. EDGGG material is not represented as GPL-owned data: it is included under the EDGGG maintainer's permission, while Orbitographer's own code (including the deterministic build script `scripts/issue-102/build-ggg-catalogue.mjs`, which records the pinned commit and input hashes in the catalogue) is licensed under the GPL. Attribution: "Catalogue data and prediction research provided by EDGGG (https://ed-ggg.github.io/edggg/)".

## EDDiscovery / EliteDangerousCore — credited classification adaptation

Orbitographer adapted **planet classification/reference-selection logic**, not artwork, from EDDiscovery/EliteDangerousCore source:

- `BodyDefinitions.cs`, copyright **2023–2025 EDDiscovery development team**
- `Planets.cs`, copyright **2016–2023 EDDiscovery development team**
- Upstream reference commit `dbc884d0c9fb8c93d6eecdcd3098e526b88be403`

The upstream materials are under **Apache License 2.0**. The adaptation changes behavior for Orbitographer's rendering/classification context. Preserve source attribution and applicable notices. See [Apache 2.0 licence text](licenses/Apache-2.0.txt) and the public code's adapted implementation. EDDiscovery contributors are **not** asserted to endorse Orbitographer. No EDDiscovery artwork is included.

## Adapted display and rendering code; procedural algorithm credits

The following source-specific notices supplement the existing dependency inventory. They distinguish adapted implementation fragments from established mathematical algorithms and independently developed Orbitographer systems. The complete applicable upstream notices are reproduced below. These credits do not change Orbitographer's GPL-3.0-only terms for original application code. The small GLSL value-noise hash is credited under the MIT licence verified in its original Shadertoy header.

```text
1.4 TerjeRu/orrery — display scaling (MIT)
The parent-relative logarithmic display compression in src/domain/kepler.ts
(compressDistance and compressOffset) is adapted from TerjeRu/orrery,
shared/src/display-scale.js, revision 891ac46dcab1d24cb1339ef26c3f34321b9009b0.
Orbitographer substantially revised the original scaling and orbital code;
its near-orbit allowance is smooth, and display scaling is not physical
orbital motion. This credit covers the adapted code, not the ownership of
standard Keplerian mathematics.
Source: https://github.com/TerjeRu/orrery/blob/891ac46dcab1d24cb1339ef26c3f34321b9009b0/shared/src/display-scale.js

MIT License

Copyright (c) 2026 Terje

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

1.5 Three.js and Stephen Hill — fitted ACES tone mapping
Orbitographer adapts the ACESFilmicToneMapping fit and matrices from Three.js
(r181 source; locked package three@0.181.2) in src/rendering/blackHoleLens.ts,
src/rendering/stellarMaterial.ts, src/rendering/atmosphereToneMap.ts and
src/domain/photosphereShading.ts.
This keeps custom shaders and the CPU mirror consistent with the renderer.
Three.js references the matching fit in the LTC research repository.
Baking Lab credits Stephen Hill for developing and implementing the fit.
Preserve both upstream notices and the LTC paper reference.
Three.js source: https://github.com/mrdoob/three.js/blob/r181/src/renderers/shaders/ShaderChunk/tonemapping_pars_fragment.glsl.js
LTC source: https://github.com/selfshadow/ltc_code/blob/31e5e96b54f98f33098f8503003119ba2231a1c6/webgl/shaders/ltc/ltc_blit.fs
Authorship reference: https://github.com/TheRealMJP/BakingLab/blob/master/BakingLab/ACES.hlsl

The MIT License

Copyright © 2010-2025 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

Copyright (c) 2017, Eric Heitz, Jonathan Dupuy, Stephen Hill and David Neubelt.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

* If you use (or adapt) the source code in your own work, please include a
  reference to the paper:

  Real-Time Polygonal-Light Shading with Linearly Transformed Cosines.
  Eric Heitz, Jonathan Dupuy, Stephen Hill and David Neubelt.
  ACM Transactions on Graphics (Proceedings of ACM SIGGRAPH 2016) 35(4), 2016.
  Project page: https://eheitzresearch.wordpress.com/415-2/

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

1.6 Deterministic procedural algorithms and integer mixers
- Mulberry32: Tommy Ettinger (2017), public-domain dedication (CC0 1.0).
  src/domain/seededRandom.ts; the integer recurrence is retained.
  https://gist.github.com/tommyettinger/46a874533244883189143505d203312c
- Lowbias32: Chris Wellons, public-domain code; the final mixing operations
  appear in the CPU and GLSL implementations of galacticSky.ts.
  https://nullprogram.com/blog/2018/07/31/
  https://nullprogram.com/
- FNV-1a: Fowler, Noll and Vo; see the informational RFC 9923 (2026).
  src/domain/seededRandom.ts hashes UTF-16 code units, not standard octets.
  This is an algorithm reference, not a claim that RFC sample code was copied.
  https://www.rfc-editor.org/rfc/rfc9923.html
- SplitMix64: Guy L. Steele Jr., Doug Lea and Christine H. Flood (2014),
  and Sebastiano Vigna's 2015 public-domain reference implementation.
  src/domain/systemOrientation.ts uses BigInt arithmetic to preserve exact IDs.
  https://doi.org/10.1145/2714064.2660195
  https://prng.di.unimi.it/splitmix64.c
- Linear congruential generation: the recurrence described by Donald E. Knuth
  in The Art of Computer Programming, Vol. 2, section 3.2.1, is used in
  src/rendering/stellarFilaments.ts, src/rendering/backgroundStars.ts and
  src/domain/terrestrialSurface.ts.
  https://cs.stanford.edu/~knuth/taocp.html
- MurmurHash3: Austin Appleby, public-domain algorithm and reference code.
  Some constants in src/domain/terrestrialRecipe.ts and
  src/domain/terrestrialSurface.ts resemble its integer mixers; these are
  algorithm references, not claims of a copied complete implementation.
  https://github.com/aappleby/smhasher/blob/master/src/MurmurHash3.cpp
- xxHash32-style mixing: Yann Collet. The coordinate hashes in
  src/domain/planetaryRings.ts and src/domain/asteroidBelts.ts use recognizable
  xxHash32 constants and mixing operations, not a full xxHash implementation.
  The lattice hashes in src/domain/gasAppearance.ts, src/domain/stellarSurface.ts
  and src/rendering/gasGpuPrototype.ts multiply by two of the same xxHash32
  prime constants.
  Retain the upstream BSD 2-Clause notice conservatively.
  https://github.com/Cyan4973/xxHash/blob/v0.8.3/LICENSE

xxHash Library
Copyright (c) 2012-2021 Yann Collet
All rights reserved.

BSD 2-Clause License (https://www.opensource.org/licenses/bsd-license.php)

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice, this
  list of conditions and the following disclaimer in the documentation and/or
  other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

1.7 Inigo Quilez — GLSL value-noise hash (MIT)
The skyHash and youngHash helpers in src/rendering/blackHoleLens.ts and
src/rendering/youngStarEnvironment.ts reproduce the 3D value-noise hash from
Inigo Quilez's Shadertoy shader 4sfGzS, whose header carries the MIT licence
below (original header verified on 2026-12-07). The Godot sky shader demo
reproduces the same hash with a credit to Inigo Quilez. The surrounding
Orbitographer rendering systems were independently authored; this notice
covers the hash.
Source: https://www.shadertoy.com/view/4sfGzS
Also credited in: https://github.com/godotengine/godot-demo-projects/blob/master/3d/sky_shaders/sky_volumetric_clouds.gdshader

The MIT License
Copyright © 2013 Inigo Quilez
https://www.youtube.com/c/InigoQuilez
https://iquilezles.org/

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Orbitographer icon

The app's ringed-planet icon derives from an **owner-created original Canva Pro composition with no Canva stock illustrations, graphics or artwork**. Its AI-assisted stylized variants are part of the approved application artwork. This is Orbitographer's own application identity, **not** an Elite Dangerous or Frontier logo. The icon has been reviewed in the Windows application and installer. No registered-trademark status is claimed. See [TRADEMARK.md](TRADEMARK.md) for guidance on identifying official Orbitographer releases and independent forks.

## Runtime dependencies and notices

Orbitographer uses third-party libraries for its UI and native Windows executable. The current lockfiles account for **5 frontend runtime packages and 211 Rust runtime packages**, with zero licence-audit errors in the Windows audit. The generator `scripts/m6/dependency-licenses.mjs` inventories the exact versions and builds a detailed `THIRD-PARTY-NOTICES.txt` for the installer.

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

**Four MPL packages** and **four upstream licence-text checks** overlap on `selectors`, producing **seven unique informational flags**, not eight blockers. The installed notice generator reproduces licence text and includes **exact-version `.crate` source archive URLs** for the four unmodified MPL components. **Upstream text verification completed 2026-11-24:** the supplemental files for `alloc-stdlib`, `webview2-com`, and `webview2-com-sys` match the recorded upstream `LICENSE` files **byte-for-byte at their pinned commits**. The `selectors` supplemental MPL-2.0 text matches the canonical licence file from the related public `servo/rust-cssparser` repository, blob `14e2f777f6c395e7e04ab4aa306bbcc4b0c1120e`. These checks resolved the four **text provenance** questions. MPL source-access and notice obligations remain documented in the generated notices. The engineering inventory is not a legal certification.

Useful Windows commands:

```powershell
npm.cmd ci
npm.cmd run audit:licenses
npm.cmd run check
npm.cmd run package:beta
```

## Frontier terms and project boundaries

Only independently authored Orbitographer graphics and approved project resources are distributed; no Frontier/Elite Dangerous screenshots, game source files, logos, audio, game assets or proprietary binaries are included in the runtime. Use your legitimate local game journal data. For terms, consult [Frontier EULA](https://www.frontier.co.uk/legal/eula), [Frontier Code of Conduct](https://www.frontier.co.uk/legal/frontier-code-of-conduct) and [Frontier's third-party log tooling guidance](https://customersupport.frontier.co.uk/hc/en-us/articles/4405945325970-Network-Options-Configuration). This notice explains project behavior and affiliation, not a claim that Frontier approved or licensed the project.
