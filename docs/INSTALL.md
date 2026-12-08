# Install Orbitographer Beta on Windows

Use the setup file from the project's [official release page](https://github.com/Puppies-On-Acid/orbitographer/releases). Check the filename, version and SHA-256 against the release notes. Orbitographer Beta 0.6.0 is an unsigned Windows x64 build with a per-user installer. It has been tested on Windows 11 x64. Windows 10, ARM64 devices and lower-end hardware have not been tested yet, and hardware minimums have yet to be established. Reports from other Windows configurations are welcome.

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

Orbitographer does not update itself. To update, close Orbitographer Beta, verify the newer installer as described above and run it. It replaces the installed application and keeps your journal folder, database location, catalog and View Settings. The version appears in the bottom-right corner of the main window.

Close Orbitographer Beta before replacing a build or making a backup. Keep copies of the journal files, the configured database directory and `%APPDATA%\dev.orbitographer.beta\data-connection.json` in a separate location. Copy the complete database file set together, including any SQLite sidecars present after the application exits. An installed app may manage its files under `%LOCALAPPDATA%\Orbitographer Beta`. An installation path and a database path serve different purposes.

In Beta 0.6.0, leave **Delete the application data** unchecked to preserve the data stored by Orbitographer. Starting with Beta 0.7.0, the uninstaller preserves exploration catalogues, their SQLite files and backups, and Elite Dangerous journals. It offers two optional choices. Both start unchecked.

- **Remove Orbitographer preferences** removes material-cache preferences and resets View Settings and workspace layout on the next launch. The catalogue connection stays available for reinstallation.
- **Remove the default generated material cache** removes verified generated textures from the default location. Caches in custom folders are preserved. Use **Clear cache** while that location is selected to remove its saved materials.

Keep an external backup. After reinstalling, confirm the selected database in **Journal & Database Connection** before indexing. If a configured database becomes unavailable, restore or reconnect the intended catalog before continuing.

For rollback, use a backup made with the earlier Beta version and retain the newer database separately. Verify the backup and prior installer before replacing files. Database changes across versions can affect compatibility. Restore into a separate directory and select the restored copy where possible.

## Optional material cache

Open **View Settings → Performance & quality → Material cache** to turn on storage for generated terrestrial surfaces, full-resolution gas giants and stellar photospheres. The cache starts Off and fills as you visit systems. The default capacity is 5 GiB and can be set to any whole value from 1 to 20 GiB. The panel shows actual usage and the configured location. Low texture quality and the Lightweight preset pause cache activity.

The default cache uses a dedicated application-local folder. To store it elsewhere, choose a local parent folder. Orbitographer creates or reuses its own cache subfolder there. Changing location can leave data in the previous cache for reuse. Use the appropriate location and **Clear cache** to reclaim that space. Generated textures are disposable and independent of exploration data. When a cache is unavailable, the application generates textures as needed.

For a performance or hardware report, use the [Beta hardware and performance form](https://github.com/Puppies-On-Acid/orbitographer/issues/new?template=hardware_performance.yml). Omit local journals, catalogs, private paths and account details.
