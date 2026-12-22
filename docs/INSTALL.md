# Install Orbitographer Beta on Windows

Download the setup file from the [official Beta 0.9.1 release](https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.9.1). Check the filename, version and SHA-256 against the release notes. Orbitographer Beta 0.9.1 is an unsigned Windows x64 build with a per-user installer. It has been tested on Windows 11 x64. Windows 10, ARM64 devices and lower-end hardware have not been tested yet, and hardware minimums have yet to be established. Reports from other Windows configurations are welcome.

On Linux, Orbitographer is experimental and available as a source build only; see the [Linux source build guide](development/linux-source-builds.md).

## Verify the download

Use PowerShell to calculate the checksum for the exact installer you downloaded. Replace the filename below with the release's filename.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\Orbitographer.Beta_0.9.1_x64-setup.exe'
```

For Beta 0.9.1, the published SHA-256 is:

```text
8a1cf96138011c16169a55b525204d9823e4378a8541d3540e6c86e7543e6e4c
```

For any other version, use that version's release page and `SHA256SUMS.txt`. Compare the full hash with the one on the official release page. If it differs, stop and discard that download. An installer checksum verifies that the downloaded bytes match the project’s published bytes. A digital signature is a separate publisher verification.

An unsigned Beta build can show an unknown publisher or Microsoft Defender SmartScreen reputation warning. The prompt depends on the download and Windows policy. If Windows blocks the file, leave protections enabled and report the exact warning. Follow your organization’s policy on managed devices. [PowerShell checksum documentation](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.utility/get-filehash) · [Microsoft’s SmartScreen guidance](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)

## Install and connect your data

1. Close any running Orbitographer Beta window and run the verified installer. It installs for the current Windows user and does not need administrator rights. If Microsoft Edge WebView2 Runtime is missing, the installer may need network access to download Microsoft's runtime.
2. On first launch, confirm the Elite Dangerous journal folder and the database storage folder. Use Browse to choose another location. You can exit setup and return later.
3. Choose **Create a new catalog** for a fresh start. To use an existing Orbitographer catalog, select its directory and choose **Use an existing Orbitographer catalog**. Orbitographer reads journals locally.
4. To move the database later, use **Settings → Data & storage**. The app keeps the previous catalog for recovery after a successful verified copy.

## Update, uninstall or recover

Orbitographer does not update itself. Installing Beta 0.9.1 over an earlier Beta replaces the earlier installation in place and keeps your settings and catalog; if you are upgrading from 0.8 or earlier, your existing choices move into the **Settings** panel. Back up your data before installing a different version. If your catalog needs an upgrade on the first launch after updating, Orbitographer shows its progress until the upgrade finishes. Upgrade time varies with catalog size and hardware; the original journal files are never modified. The installed version appears in the bottom-right corner of the main window.

Close Orbitographer Beta before replacing a build or making a backup. Keep copies of the journal files, the configured database directory and `%APPDATA%\dev.orbitographer.beta\data-connection.json` in a separate location. Copy the complete database file set together, including any SQLite sidecars present after the application exits. An installed app may manage its files under `%LOCALAPPDATA%\Orbitographer Beta`. An installation path and a database path serve different purposes.

The Beta 0.9.1 uninstaller preserves exploration catalogs, community data, SQLite files, backups and Elite Dangerous journals. Both cleanup options are unchecked by default. **Remove Orbitographer preferences** resets view settings on the next launch, turns Spansh community data off and keeps your catalog connection. **Remove the default generated material cache** deletes the default cache and keeps caches in custom folders.

Keep an external backup. After reinstalling, confirm the selected database in **Settings → Data & storage** before indexing. If a configured database becomes unavailable (missing, moved, disconnected, locked, inaccessible or unreadable), startup recovery shows the unavailable path while preserving your saved journal folder and connection metadata. Use **Try again** after restoring or reconnecting it, **Locate existing catalog** to select a catalog, or **Create new catalog** to explicitly confirm a new catalog in an unused folder. You can also choose **Exit**.

For rollback, use a backup made with the earlier Beta version and retain the newer database separately. Verify the backup and prior installer before replacing files. Database changes across versions can affect compatibility. Restore into a separate directory and select the restored copy where possible.

## Optional generated-material cache

In **Settings → Graphics → Material cache**, turn on **Save generated materials** to reuse textures generated on your PC for terrestrial, full-resolution gas and stellar materials. The cache is off by default. Its default capacity is 5 GiB and you can set it from 1 to 20 GiB. Caching pauses at Low texture quality.

Use **Choose folder** to select a custom location, **Use default** to return to the default location, or **Clear cache** to delete generated textures from the active cache. Orbitographer regenerates textures as needed. Clearing the cache leaves exploration data intact.

## Optional community data from Spansh

In **Settings → Community data (Spansh)**, you can turn on community data from [Spansh](https://spansh.co.uk) to fill in details your journals did not record, show bodies you have not scanned (marked ◇ Spansh) and open systems you have never visited. It is off by default, and while it is off Orbitographer makes no network connection. When it is on, Orbitographer asks Spansh once for a system your journals leave incomplete, within Spansh's request limits, and keeps the answer. Your journal values always win, and community data never counts as scanned or discovered. It is stored in its own `community-data.sqlite` file beside your catalog, or in a folder you choose; **Clear community data** removes it.

For a performance or hardware report, use the [Beta hardware and performance form](https://github.com/Puppies-On-Acid/orbitographer/issues/new?template=hardware_performance.yml). Omit local journals, catalogs, private paths and account details.

## Community support

For installation, configuration and troubleshooting questions, join the [Orbitographer Discord community](https://discord.gg/S6X4GTDMJr) and use the technical-support forum. Use the public [GitHub issues](https://github.com/Puppies-On-Acid/orbitographer/issues) for reproducible defects and formal tracking. Share only sanitized diagnostics; never upload raw journals, catalogue databases, credentials or private paths. Report security vulnerabilities privately according to the [security policy](../SECURITY.md).
