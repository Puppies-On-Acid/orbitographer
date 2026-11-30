# Showcase screenshot assets

This folder is reserved for reviewed, sanitized screenshots of the released Orbitographer application. No original textures, journal files, databases, private paths, account information or copied game artwork belong here. See [publication rules](../../PUBLICATION_BOUNDARY.md).

## Adding screenshots

1. Capture the released app, let materials finish preparing, and keep the original PNG outside Git.
2. Export an optimized WebP copy: 2560 × 1440 for the hero (or preserve the original aspect ratio), around 1920 × 1080 for the gallery, quality 90–95. Prefer 300–700 KB for the hero and 150–400 KB for other images, without sacrificing legibility.
3. Review the image for personal information, redistribution rights and accurate feature captions. Strip unnecessary metadata.
4. Upload the WebP to this folder on the showcase branch using the exact filename below. Use the PR workflow; do not push to protected main.
5. In [SHOWCASE.md](../../SHOWCASE.md), replace the pending block and its Markdown comment with the image link provided in the comment. For featured images, do the same in [README.md](../../../README.md): in the table cell remove the pending text and comment delimiters; for the hero replace the pending block. Add a short accurate caption identifying the system/body and relevant settings if appropriate. Leave uncaptured slots as text (no broken image links).
6. Preview both pages on GitHub and submit the reviewed documentation PR. Maintainers must classify each new screenshot path under the synchronization policy and check the final tree before integration.

| Filename | Subject | README |
| --- | --- | --- |
| `hero-orrery.webp` | Complex multi-star orrery | Yes |
| `system-map.webp` | System Map | Yes |
| `planetary-family.webp` | Planetary family | Gallery only |
| `ringed-gas-giant.webp` | Ringed gas giant | Yes |
| `earthlike-world.webp` | Earth-like world | Yes |
| `sulfur-dioxide-atmosphere.webp` | Sulfur dioxide atmosphere | Gallery only |
| `methane-atmosphere.webp` | Methane-rich atmosphere | Gallery only |
| `carbon-dioxide-atmosphere.webp` | Carbon dioxide atmosphere | Gallery only |
| `volcanic-world.webp` | Volcanic rocky world | Gallery only |
| `icy-world.webp` | Icy world | Gallery only |
| `mutual-eclipse.webp` | Mutual eclipse | Gallery only |
| `black-hole.webp` | Black hole lensing | Yes |
| `neutron-star.webp` | Neutron star | Gallery only |
| `wolf-rayet.webp` | Wolf-Rayet star | Gallery only |
| `multi-star-illumination.webp` | Multi-star illumination | Gallery only |
| `nebula-environment.webp` | Nebula environment | Yes |
| `milky-way.webp` | Milky Way backdrop | Gallery only |
| `galactic-records.webp` | Galactic Records | Yes |
| `body-inspector.webp` | Body inspector | Gallery only |
| `system-search.webp` | System search and filters | Gallery only |
| `encounter-forecasting.webp` | Encounter forecasting | Gallery only |
| `lighting-comparison.webp` | Exploration and Physical lighting | Gallery only |
| `quality-comparison.webp` | Texture quality comparison | Gallery only |

For the social preview, use a separate 1280 × 640 branded image made from a genuine screenshot and upload it through repository Settings → General → Social preview. It need not be committed here.
