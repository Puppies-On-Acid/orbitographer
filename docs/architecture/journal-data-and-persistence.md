# Journal ingestion and local data

Orbitographer reads Elite Dangerous journal JSON-line files **locally and without modifying them**. A Tauri/Rust importer persists observations in an SQLite catalogue and makes it available through typed commands to the React application.

## First launch and folder changes

On a fresh Windows profile, choose or confirm the Elite Dangerous journal folder and database storage folder before Orbitographer opens the catalog or indexes journals. The form shows the resolved defaults. Use **Browse** to open a folder picker for either field. The app saves the two paths together in its local configuration, outside SQLite.

An existing installation using the default database location keeps its catalog, saved journal location, system history and import cursors. To change folders later, open **Journal & Database Connection**. A journal-folder change keeps existing data and cursors. Database relocation verifies a complete copy, including committed SQLite WAL data, before switching the saved path. The original remains in place for recovery. A cancelled or unsuccessful move keeps the previous connection.

## Input and history

The importer reads Journal.*.log chronologically, tracks a byte offset for each file, and resumes incremental reading on the next poll. It must not commit an incomplete trailing line or split UTF-8 character. Journal file rotation and duplicate observations must not corrupt the catalogue.

- FSDJump and Location events set the system context and supply StarPos when recorded.
- Scan and ScanBaryCentre provide bodies and their hierarchy or orbital elements.
- FSSBodySignals, SAASignalsFound, SAAScanComplete and ScanOrganic contribute independent observations; they must not overwrite recorded measurements.
- A partially discovered body remains in the catalogue even if its parent or classification is unknown.
- Versioned local replay or migration operations are transactional and do not change the original journals.

The **Activity** panel shows catalog work such as journal indexing, progress when available, and completion or error states. The system picker refreshes stale results after import while preserving active browsing. **Highlights & Records** shows noteworthy recorded facts for the active system and ranks eligible observations across the local journal catalog. Synthetic examples are separate from personal records.

## Data identity

SystemAddress is an **exact 64-bit identifier** and crosses the Rust/JavaScript boundary as a decimal string. Never coerce it to a JavaScript Number. Each body is identified by SystemAddress **and** BodyID, not by display name.

The catalogue stores source provenance, incomplete observations and system-level search facets. Unknown data stays unknown; missing temperatures, pressures, phases, inclinations or radii are not replaced with plausible measurements.

## Privacy and caching

Orbitographer's catalogue lives on the local computer. Importing journals does not require a web service or an EDDiscovery installation. The source journal files remain in their original game folder. Development tests use synthetic examples and should never contain a player's unredacted local catalogue.

## Development tests

Exercise file rotation, truncation, partial final lines, missing ancestors, conflicting hierarchy, sparse Scan merges, 64-bit addresses above Number.MAX_SAFE_INTEGER and idempotent replay. Separate pure scientific tests from Windows filesystem and native startup checks.

See [system architecture](system-architecture.md) and [product requirements](../product/requirements.md).
