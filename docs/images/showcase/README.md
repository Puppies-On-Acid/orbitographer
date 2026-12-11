# Showcase screenshot assets

This folder is reserved for reviewed, sanitized screenshots of the released Orbitographer application. No original textures, journal files, databases, private paths, account information or copied game artwork belong here. See [publication rules](../../PUBLICATION_BOUNDARY.md).

## Adding screenshots

1. Capture the released app at high graphics quality after materials finish preparing.
2. Save a lossless PNG, preferably in SDR/sRGB. Preserve the original aspect ratio; 1920 × 1080 or 2560 × 1440 is preferred for new captures where practical. Lossless optimization is fine; do not reduce visual quality to meet a file-size target.
3. Review the image for personal information, redistribution rights and accurate feature captions. Strip unnecessary metadata without altering the image.
4. Upload the PNG (or a reviewed high-quality JPG/JPEG) to this folder on a documentation branch using the exact lowercase filename below (update the extension and all references together for JPG/JPEG). Use the PR workflow; do not push to protected main.
5. In [SHOWCASE.md](../../SHOWCASE.md), replace the matching future screenshot comment with a heading and Markdown image link using the documented filename. Add a short accurate caption identifying the system/body and relevant settings if appropriate. Keep uncaptured slots as comments so visitors see only real screenshots and local links resolve.
6. Preview the [project README](../../../README.md) and showcase on GitHub and submit the reviewed documentation PR. Maintainers must update the exact path, byte length and SHA-256 in `scripts/m7/check-public-assets.mjs` and classify each new or replaced screenshot under the synchronization policy. Run the source asset audit and regression tests before integration; never place screenshots in application inputs or build output.

| Filename | Subject | Placement | Status (v0.7.0 refresh) |
| --- | --- | --- | --- |
| `hero-orrery.png` | Complex multi-star orrery | README and gallery | Uploaded |
| `system-map.png` | System Map | README and gallery | Uploaded |
| `planetary-family.png` | Planetary family | Gallery only | Uploaded |
| `eccentric-orbit.png` | Eccentric orbit | Gallery only | Future |
| `binary-planets.png` | Binary planets | Gallery only | Future |
| `ringed-gas-giant.png` | Ringed gas giant | README and gallery | Uploaded |
| `green-gas-giant.png` | Green Gas Giant | README and gallery | Uploaded |
| `earthlike-world.png` | Earth-like world | README and gallery | Uploaded |
| `water-world.png` | Water world | Gallery only | Uploaded |
| `ammonia-world.png` | Ammonia world | Gallery only | Uploaded |
| `sulfur-dioxide-atmosphere.png` | Sulfur dioxide atmosphere | Gallery only | Uploaded |
| `methane-atmosphere.png` | Methane-rich atmosphere | Gallery only | Uploaded |
| `carbon-dioxide-atmosphere.png` | Carbon dioxide atmosphere | Gallery only | Uploaded |
| `volcanic-world.png` | Volcanic rocky world | Gallery only | Uploaded |
| `icy-world.png` | Icy world | Gallery only | Uploaded |
| `high-metal-content-world.png` | High metal content world | Gallery only | Future |
| `metal-rich-world.png` | Metal-rich world | Gallery only | Future |
| `mutual-eclipse.png` | Mutual eclipse | Gallery only | Future |
| `ring-shadow.png` | Ring shadows | Gallery only | Future |
| `ringed-brown-dwarf.png` | Ringed Y-class brown dwarf | README and gallery | Uploaded |
| `black-hole.png` | Black hole lensing | README and gallery | Uploaded |
| `neutron-star.png` | Neutron star | Gallery only | Uploaded |
| `wolf-rayet.png` | Wolf-Rayet star | Gallery only | Uploaded |
| `white-dwarf.png` | White dwarf | Gallery only | Future |
| `accretion-disk.png` | Accretion disks | Gallery only | Uploaded |
| `multi-star-illumination.png` | Multi-star illumination | Gallery only | Future |
| `nebula-environment.png` | Nebula environment | README and gallery | Uploaded |
| `milky-way.png` | Milky Way backdrop | Gallery only | Uploaded |
| `galactic-records.png` | Galactic Records | README and gallery | Uploaded |
| `body-inspector.png` | Body inspector | Gallery only | Uploaded |
| `system-search.png` | System search and filters | Gallery only | Future |
| `encounter-forecasting.png` | Encounter forecasting | Gallery only | Future |

For the social preview, use a separate 1280 × 640 branded image made from a genuine screenshot and upload it through repository Settings → General → Social preview. It need not be committed here.
