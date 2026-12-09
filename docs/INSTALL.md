# Install Orbitographer Beta on Windows

Download the setup file from the [official Beta 0.6.0 release](https://github.com/Puppies-On-Acid/orbitographer/releases/tag/v0.6.0). Check the filename, version and SHA-256 against the release notes. For Beta 0.7.0 progress, see the [Unreleased highlights](../WHATS_NEW.md#unreleased). Orbitographer Beta 0.6.0 is an unsigned Windows x64 build with a per-user installer. It has been tested on Windows 11 x64. Windows 10, ARM64 devices and lower-end hardware have not been tested yet, and hardware minimums have yet to be established. Reports from other Windows configurations are welcome.

## Verify the download

Use PowerShell to calculate the checksum for the exact installer you downloaded. Replace the filename below with the release's filename.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\Orbitographer.Beta_0.6.0_x64-setup.exe'
```

Compare the full hash with the one on the official release page. If it differs, stop and discard that download. An installer checksum verifies that the downloaded bytes match the project’s published bytes. A digital signature is a separate publisher verification.

An unsigned Beta build can show an unknown publisher or Microsoft Defender SmartScreen reputation warning. The prompt depends on the download and Windows policy. If Windows blocks the file, leave protections enabled and report the exact warning. Follow your organization’s policy on managed devices. [PowerShell checksum documentation](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.utility/get-filehash) · [Microsoft’s SmartScreen guidance](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)

## Install and connect your data

1. Close any running Orbitographer Beta window and run the verified installer. It installs for the current Windows user and does not need administrator rights. If Microsoft Edge WebView2 Runtime is missing, the installer may need network access to download Microsoft's runtime.
2. On first launch, confirm the Elite Dangerous journal folder and the database storage folder. Use Browse to choose another location. You can exit setup and return later.
3. Choose **Create a new catalog** for a fresh start. To use an existing Orbitographer catalog, select its directory and choose **Use an existing Orbitographer catalog**. Orbitographer reads journals locally.
4. To move the database later, use **Journal & Database Connection**. The app keeps the previous catalog for recovery after a successful verified copy.

## Update, uninstall or recover

Orbitographer does not update itself. Before installing a different version, back up your data and follow the instructions for that release. The installed version appears in the bottom-right corner of the main window.

Close Orbitographer Beta before replacing a build or making a backup. Keep copies of the journal files, the configured database directory and `%APPDATA%\dev.orbitographer.beta\data-connection.json` in a separate location. Copy the complete database file set together, including any SQLite sidecars present after the application exits. An installed app may manage its files under `%LOCALAPPDATA%\Orbitographer Beta`. An installation path and a database path serve different purposes.

In Beta 0.6.0, leave **Delete the application data** unchecked when uninstalling to preserve the data stored by Orbitographer.

Keep an external backup. After reinstalling, confirm the selected database in **Journal & Database Connection** before indexing. If a configured database becomes unavailable (missing, moved, disconnected, locked, inaccessible or unreadable), startup recovery shows the unavailable path while preserving your saved journal folder and connection metadata so you can retry after restoring or reconnecting it, locate an existing catalog, explicitly confirm creating a new catalog in an unused folder, or exit.

For rollback, use a backup made with the earlier Beta version and retain the newer database separately. Verify the backup and prior installer before replacing files. Database changes across versions can affect compatibility. Restore into a separate directory and select the restored copy where possible.

For a performance or hardware report, use the [Beta hardware and performance form](https://github.com/Puppies-On-Acid/orbitographer/issues/new?template=hardware_performance.yml). Omit local journals, catalogs, private paths and account details.
