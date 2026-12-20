//! Optional community system data (Spansh), pure core.
//!
//! No I/O, network, database or UI lives here. This module only:
//! - parses one `GET /api/dump/{id64}` response exactly (64-bit ids stay `u64`
//!   and are never passed through floating point) ([`spansh`]);
//! - normalizes Spansh bodies into the journal `Scan` vocabulary and SI units
//!   that the catalogue and frontend already use ([`spansh`]);
//! - decides whether a journal system has missing information worth one
//!   request ([`compose::missing_info`]);
//! - composes journal and external data at read time, journal first, with
//!   per-field provenance and conflicts ([`compose::compose`]).
//!
//! Invariants (tested): a journal-recorded value is never replaced; external
//! data never enters the journal catalogue, personal records or discovery; a
//! mean anomaly is only ever used together with its own sample epoch; absent
//! or unrecognised external values stay absent, never zero or guessed.
//!
//! P2 adds the separate store ([`store`]), the opt-in setting and import
//! ([`service`]) and snapshot composition ([`snapshot`]). P3 adds the live
//! client ([`live`]): the application's only outbound HTTP code, used only
//! while the user has turned community data on.
#![cfg_attr(not(test), allow(dead_code))]

pub mod compose;
pub mod live;
pub mod service;
pub mod snapshot;
pub mod spansh;
pub mod store;

#[cfg(test)]
mod owner_samples;
