# Journal ingestion and local data

Orbitographer reads Elite Dangerous journal JSON-line files **locally and without modifying them**. A Tauri/Rust importer persists observations in an SQLite catalogue and makes it available through typed commands to the React application.

## First launch and folder changes

On a fresh Windows profile, choose or confirm the Elite Dangerous journal folder and database storage folder before Orbitographer opens the catalog or indexes journals. The form shows the resolved defaults. Use **Browse** to open a folder picker for either field. The app saves the two paths together in its local configuration, outside SQLite.

An existing installation using the default database location keeps its catalog, saved journal location, system history and import cursors. To change folders later, open **Journal & Database Connection**. A journal-folder change keeps existing data and cursors. Database relocation verifies a complete copy, including committed SQLite WAL data, before switching the saved path. The original remains in place for recovery. A cancelled or unsuccessful move keeps the previous connection. If an existing catalog is unavailable at startup, recovery shows the unavailable path, preserves the saved journal folder and connection metadata, and offers Try again, Locate existing catalog, explicitly confirmed Create new catalog in an unused folder, or Exit.

## Input and history

The importer reads Journal.*.log chronologically, tracks a byte offset for each file, and resumes incremental reading on the next poll. It must not commit an incomplete trailing line or split UTF-8 character. Journal file rotation and duplicate observations must not corrupt the catalogue.

- FSDJump and Location events set the system context and supply StarPos when recorded.
- Scan and ScanBaryCentre provide bodies and their hierarchy or orbital elements.
- FSSBodySignals, SAASignalsFound, SAAScanComplete and ScanOrganic contribute independent observations; they must not overwrite recorded measurements.
- A partially discovered body remains in the catalogue even if its parent or classification is unknown.
- Versioned local replay or migration operations are transactional and do not change the original journals.

The **Activity** panel shows catalog work such as journal indexing, progress when available, and completion or error states. The system picker refreshes stale results after import while preserving active browsing. **System Highlights** shows discoveries and Interesting Quirks for the active system; **Galactic Records** ranks eligible observations across the local journal catalog, including ties. Beta 0.7.0 builds the new discovery and record indexes once during catalog upgrade. Configurable discovery thresholds do not turn modeled candidates into observations. Synthetic examples are separate from personal records. While following the current system, eligible newly appended planet/moon scans and surface mappings can select the exact body for inspection without moving the camera; historical replay and manual browsing do not trigger automatic inspection.

## Data identity

SystemAddress is an **exact 64-bit identifier** and crosses the Rust/JavaScript boundary as a decimal string. Never coerce it to a JavaScript Number. Each body is identified by SystemAddress **and** BodyID, not by display name.

The catalogue stores source provenance, incomplete observations and system-level search facets. Unknown data stays unknown; missing temperatures, pressures, phases, inclinations or radii are not replaced with plausible measurements.

## Privacy and caching

Orbitographer's catalogue lives on the local computer. Importing journals does not require a web service or an EDDiscovery installation. The source journal files remain in their original game folder. Development tests use synthetic examples and should never contain a player's unredacted local catalogue. The offline EDGGG catalogue is matched to locally scanned bodies; the predictor, published matches and retractable local observations retain distinct provenance. The optional generated-material cache stores derived rendering results separately from exploration data. Clearing it must not delete the journal or catalog.

## Development tests

Exercise file rotation, truncation, partial final lines, missing ancestors, conflicting hierarchy, sparse Scan merges, 64-bit addresses above Number.MAX_SAFE_INTEGER and idempotent replay. Separate pure scientific tests from Windows filesystem and native startup checks.

See [system architecture](system-architecture.md) and [product requirements](../product/requirements.md).

## Journal continuity and catalogue recovery

A recorded SystemAddress is kept as exact unsigned 64-bit text. An invalid explicit address is skipped. A missing address can be resolved only from confirmed travel context in the same journal session. File replacements are re-read after continuity checks without automatically deleting earlier cached evidence. A file that changes during indexing can be retried. The reader skips malformed and oversized records and continues to other files.

For a suspected historical catalogue inconsistency, close the app and keep a consistent SQLite backup of the original catalogue, including committed WAL contents, plus the original connection configuration and journals. Create a fresh catalogue in an isolated Windows profile against copies of your retained journals. Compare representative systems and coverage before deciding whether to use the rebuild. Journals that are no longer available cannot be reconstructed. Keep the original catalogue so its surviving history remains available. To restore it, close the app and restore the original configuration with the matching catalogue. Avoid combining database and WAL files from different snapshots.

Historical journals may be available in a different order from their observations.
When a scan omits the system address, its name must agree with the established
journal context if a name is supplied. Dated measurements and discovery
observations retain their own ordering. Older scans can fill missing measurements
without replacing newer ones. Legacy aggregate timestamps are a conservative
cutoff for existing measurements with unknown field dates, and a measurement
without a usable date is preserved. An unknown orbital phase epoch remains
unknown after a later sparse scan.
