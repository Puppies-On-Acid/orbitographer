//! Journal byte boundaries and continuity checkpoints. No journal writes.
use super::JournalContext;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use sha2::Sha256;
use std::fs::{File, Metadata};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_RECORD_BYTES: usize = 1024 * 1024;

pub(super) struct Record {
    pub bytes: u64,
    pub complete: bool,
    pub oversized: bool,
}

// Drain past the size limit without growing the buffer. The caller can store
// its discard state when a writer has not terminated the oversized record yet.
pub(super) fn bounded_line(reader: &mut impl BufRead, line: &mut Vec<u8>, discard: bool) -> io::Result<Record> {
    line.clear();
    let mut record = Record { bytes: 0, complete: false, oversized: discard };
    loop {
        let buffer = reader.fill_buf()?;
        if buffer.is_empty() {
            return Ok(record);
        }
        let n = buffer.iter().position(|&byte| byte == b'\n').map_or(buffer.len(), |i| i + 1);
        record.complete = buffer[n - 1] == b'\n';
        record.bytes += n as u64;
        record.oversized |= record.bytes > MAX_RECORD_BYTES as u64;
        if !record.oversized {
            line.extend_from_slice(&buffer[..n]);
        }
        reader.consume(n);
        if record.complete {
            return Ok(record);
        }
    }
}

pub(super) struct FileStamp {
    pub len: u64,
    pub key: String,
}

impl FileStamp {
    pub fn of(metadata: Metadata) -> io::Result<Self> {
        if !metadata.is_file() {
            return Err(io::Error::other("Journal is not a regular file"));
        }
        let stamp = |time: io::Result<SystemTime>| {
            time.ok().and_then(|value| value.duration_since(UNIX_EPOCH).ok()).map(|value| value.as_nanos())
        };
        let len = metadata.len();
        Ok(Self { len, key: format!("{len}:{:?}:{:?}", stamp(metadata.created()), stamp(metadata.modified())) })
    }
}

pub(super) fn hash_range(input: &mut File, from: u64, to: u64, digest: &mut Sha256) -> io::Result<()> {
    input.seek(SeekFrom::Start(from))?;
    let mut reader = input.take(to - from);
    io::copy(&mut reader, digest)?;
    if reader.limit() != 0 {
        return Err(io::Error::other("Journal shrank while validating its prefix"));
    }
    Ok(())
}

pub(super) fn parse_event(line: &[u8]) -> Option<Value> {
    let text = std::str::from_utf8(line).ok()?;
    let event: Value = serde_json::from_str(text.trim().trim_start_matches('\u{feff}')).ok()?;
    event.is_object().then_some(event)
}

pub(super) fn recover_context(input: &mut File, offset: u64) -> io::Result<JournalContext> {
    input.seek(SeekFrom::Start(0))?;
    let mut reader = BufReader::new(input).take(offset);
    let mut line = Vec::new();
    let mut context = JournalContext::default();
    loop {
        let record = bounded_line(&mut reader, &mut line, false)?;
        if !record.complete {
            return Ok(context);
        }
        if record.oversized {
            context = JournalContext::default();
            continue;
        }
        if let Some(event) = parse_event(&line) {
            context.observe(&event);
        } else {
            context = JournalContext::default();
        }
    }
}

pub(super) fn cursor(conn: &Connection, path: &str) -> rusqlite::Result<u64> {
    Ok(conn
        .query_row("SELECT byte_offset FROM cursors WHERE file_path=?1", [path], |row| row.get::<_, i64>(0))
        .optional()?
        .unwrap_or(0)
        .max(0) as u64)
}

pub(super) struct Checkpoint {
    pub offset: u64,
    pub stamp: String,
    pub hash: Vec<u8>,
    pub context: JournalContext,
    pub discarding: bool,
}

impl Checkpoint {
    pub fn load(conn: &Connection, path: &str) -> rusqlite::Result<Option<Self>> {
        conn.query_row(
            "SELECT byte_offset,stamp,prefix_hash,system_address,system_name,discarding FROM journal_checkpoints WHERE file_path=?1",
            [path], |row| Ok(Self {
                offset: row.get::<_, i64>(0)?.max(0) as u64,
                stamp: row.get(1)?,
                hash: row.get(2)?,
                context: JournalContext { address: row.get(3)?, name: row.get(4)? },
                discarding: row.get(5)?,
            })
        ).optional()
    }

    pub fn store(&self, conn: &Connection, path: &str) -> rusqlite::Result<()> {
        conn.execute(
            "INSERT INTO cursors(file_path,byte_offset) VALUES(?1,?2)
             ON CONFLICT(file_path) DO UPDATE SET byte_offset=excluded.byte_offset",
            params![path, self.offset as i64],
        )?;
        conn.execute(
            "INSERT INTO journal_checkpoints(file_path,byte_offset,stamp,prefix_hash,system_address,system_name,discarding)
             VALUES(?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT(file_path) DO UPDATE SET byte_offset=excluded.byte_offset,stamp=excluded.stamp,
                prefix_hash=excluded.prefix_hash,system_address=excluded.system_address,
                system_name=excluded.system_name,discarding=excluded.discarding",
            params![path, self.offset as i64, self.stamp, self.hash, self.context.address, self.context.name, self.discarding],
        )?;
        Ok(())
    }
}
