//! The application's only outbound HTTP code.
//!
//! Two request shapes exist, both sent only while the user has turned
//! community data on (checked by the callers in [`super::service`]):
//! `GET https://spansh.co.uk/api/dump/{id64}` (P3) and, when the user
//! submits a search, `GET https://spansh.co.uk/api/search/systems?q=TEXT`
//! (P4). Nothing from the journals, no commander name and no other personal
//! data is ever sent; a request reveals only the system address or the typed
//! search text, the user's IP address and the User-Agent below.
//!
//! Spansh usage policy (owner, 2026-12-13): at most one request per second and
//! ten per minute, a descriptive User-Agent with a contact, documented
//! endpoints only, no key. The limits live in the constants here; if Spansh's
//! maintainer asks for different behaviour, change them in one place.

use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{Duration, Instant},
};

use reqwest::{
    header::{ACCEPT, RETRY_AFTER},
    redirect, StatusCode, Url,
};

use super::store::MAX_PAYLOAD_BYTES;

pub const HOST: &str = "spansh.co.uk";
pub const API_BASE: &str = "https://spansh.co.uk/api";
/// Contact details the owner chose (2026-12-16) so Spansh's maintainer can
/// reach us if the app misbehaves.
pub const CONTACT: &str =
    "+https://github.com/Puppies-On-Acid/orbitographer; mailto:orbitographer@gmail.com; https://discord.gg/S6X4GTDMJr";

pub const MIN_SPACING: Duration = Duration::from_secs(1);
pub const WINDOW: Duration = Duration::from_secs(60);
pub const MAX_PER_WINDOW: usize = 10;
/// Pause after Spansh says "too many requests" without a usable Retry-After.
pub const SLOW_DOWN_PAUSE: Duration = Duration::from_secs(300);
/// Pause after a server error (5xx), so a struggling server is left alone.
pub const SERVER_ERROR_PAUSE: Duration = Duration::from_secs(60);
const MAX_RETRY_AFTER: Duration = Duration::from_secs(3600);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_REDIRECTS: usize = 3;

pub fn user_agent() -> String {
    format!("Orbitographer/{} ({CONTACT})", env!("CARGO_PKG_VERSION"))
}

/// The system-dump URL (exact decimal address).
pub fn dump_url(address: u64) -> String {
    format!("{API_BASE}/dump/{address}")
}

/// Search text limits: Spansh matches names or id64s, typo-tolerant.
pub const MIN_QUERY_CHARS: usize = 2;
pub const MAX_QUERY_CHARS: usize = 100;

/// Trim and check a search query; the error is a reader-facing sentence.
pub fn normalize_query(query: &str) -> Result<String, &'static str> {
    let query = query.trim();
    let length = query.chars().count();
    if length < MIN_QUERY_CHARS {
        return Err("Type at least two characters to search Spansh.");
    }
    if length > MAX_QUERY_CHARS {
        return Err("That search is too long.");
    }
    if query.chars().any(char::is_control) {
        return Err("That search contains characters that cannot be sent.");
    }
    Ok(query.to_string())
}

/// The system-search URL with the query percent-encoded.
pub fn search_url(query: &str) -> Url {
    Url::parse_with_params(&format!("{API_BASE}/search/systems"), &[("q", query)]).expect("the API base is a valid URL")
}

/// Redirects are followed only over HTTPS, only within Spansh's host.
fn redirect_allowed(url: &Url, previous: usize) -> bool {
    previous < MAX_REDIRECTS && url.scheme() == "https" && url.host_str() == Some(HOST)
}

/// The usage-policy limiter, shared by every request the app makes.
/// Requests that would exceed it are not queued: the caller is told how long
/// to wait and decides whether the request is still wanted then.
#[derive(Default)]
pub struct Limiter {
    state: Mutex<LimiterState>,
}

#[derive(Default)]
struct LimiterState {
    sent: VecDeque<Instant>,
    paused_until: Option<Instant>,
}

impl Limiter {
    /// Reserve one request at `now`, or say how long until one is allowed.
    pub fn try_acquire(&self, now: Instant) -> Result<(), Duration> {
        let Ok(mut state) = self.state.lock() else { return Err(WINDOW) };
        if let Some(until) = state.paused_until {
            if until > now {
                return Err(until - now);
            }
            state.paused_until = None;
        }
        while state.sent.front().is_some_and(|sent| now.saturating_duration_since(*sent) >= WINDOW) {
            state.sent.pop_front();
        }
        if let Some(last) = state.sent.back() {
            let since = now.saturating_duration_since(*last);
            if since < MIN_SPACING {
                return Err(MIN_SPACING - since);
            }
        }
        if state.sent.len() >= MAX_PER_WINDOW {
            let oldest = state.sent[0];
            return Err((oldest + WINDOW).saturating_duration_since(now).max(Duration::from_millis(1)));
        }
        state.sent.push_back(now);
        Ok(())
    }

    /// Stop every request until `now + pause` (extends, never shortens).
    pub fn pause(&self, now: Instant, pause: Duration) {
        if let Ok(mut state) = self.state.lock() {
            let until = now + pause;
            if state.paused_until.is_none_or(|current| current < until) {
                state.paused_until = Some(until);
            }
        }
    }
}

/// What one request produced.
#[derive(Debug, PartialEq)]
pub enum Response {
    /// HTTP 200: the raw body text (parsed and validated by the store).
    Found(String),
    /// HTTP 404: Spansh has no record of the system.
    NotFound,
    /// Anything else. `pause` asks the caller to stop all requests for a while.
    Failed { message: String, pause: Option<Duration> },
}

/// How a non-success status is reported and whether it pauses requests.
fn classify(status: StatusCode, retry_after: Option<&str>) -> Response {
    if status == StatusCode::NOT_FOUND {
        return Response::NotFound;
    }
    if status == StatusCode::TOO_MANY_REQUESTS {
        let requested = retry_after.and_then(|v| v.trim().parse::<u64>().ok()).map(Duration::from_secs);
        let pause = requested.map_or(SLOW_DOWN_PAUSE, |d| d.clamp(SERVER_ERROR_PAUSE, MAX_RETRY_AFTER));
        return Response::Failed {
            message: format!("Spansh asked Orbitographer to slow down; requests paused for {} s.", pause.as_secs()),
            pause: Some(pause),
        };
    }
    let pause = status.is_server_error().then_some(SERVER_ERROR_PAUSE);
    Response::Failed { message: format!("Spansh answered HTTP {}.", status.as_u16()), pause }
}

pub struct Client {
    http: reqwest::Client,
}

impl Client {
    pub fn new() -> Result<Self, String> {
        // rustls needs a process-wide crypto provider; another caller may
        // already have installed the same one. rustls 0.23.48+ deprecates
        // the ring provider only for lacking post-quantum key exchange, which
        // public game data does not need; the alternative (aws-lc-rs) carries
        // the OpenSSL licence, which the dependency licence audit rejects.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let http = reqwest::Client::builder()
            .user_agent(user_agent())
            .https_only(true)
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .redirect(redirect::Policy::custom(|attempt| {
                if redirect_allowed(attempt.url(), attempt.previous().len()) {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .build()
            .map_err(|error| format!("Could not prepare the connection to Spansh: {error}"))?;
        Ok(Self { http })
    }

    /// `GET /api/dump/{address}` with a size-capped body.
    pub async fn dump(&self, address: u64) -> Response {
        self.get_text(dump_url(address)).await
    }

    /// `GET /api/search/systems?q=…` (an already normalized query).
    pub async fn search(&self, query: &str) -> Response {
        self.get_text(search_url(query).to_string()).await
    }

    async fn get_text(&self, url: String) -> Response {
        let failed = |message: String| Response::Failed { message, pause: None };
        let response = match self.http.get(url).header(ACCEPT, "application/json").send().await {
            Ok(response) => response,
            Err(error) if error.is_timeout() => return failed("Spansh did not answer in time.".into()),
            Err(error) if error.is_connect() => return failed("Could not connect to Spansh.".into()),
            Err(error) => return failed(format!("The request to Spansh failed: {error}")),
        };
        let status = response.status();
        if status != StatusCode::OK {
            let retry_after = response.headers().get(RETRY_AFTER).and_then(|v| v.to_str().ok()).map(str::to_owned);
            return classify(status, retry_after.as_deref());
        }
        if response.content_length().is_some_and(|length| length > MAX_PAYLOAD_BYTES as u64) {
            return failed("Spansh's answer is larger than Orbitographer accepts.".into());
        }
        let mut response = response;
        let mut body = Vec::new();
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) => {
                    if body.len() + chunk.len() > MAX_PAYLOAD_BYTES {
                        return failed("Spansh's answer is larger than Orbitographer accepts.".into());
                    }
                    body.extend_from_slice(&chunk);
                }
                Ok(None) => break,
                Err(error) => return failed(format!("Spansh's answer was interrupted: {error}")),
            }
        }
        match String::from_utf8(body) {
            Ok(text) => Response::Found(text),
            Err(_) => failed("Spansh's answer was not valid text.".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_agent_names_the_app_version_and_the_owner_chosen_contacts() {
        let agent = user_agent();
        assert_eq!(
            agent,
            format!(
                "Orbitographer/{} (+https://github.com/Puppies-On-Acid/orbitographer; mailto:orbitographer@gmail.com; https://discord.gg/S6X4GTDMJr)",
                env!("CARGO_PKG_VERSION")
            )
        );
        assert!(agent.is_ascii() && !agent.contains('\n'));
    }

    #[test]
    fn only_the_documented_dump_endpoint_is_requested_with_exact_addresses() {
        assert_eq!(dump_url(10477373803), "https://spansh.co.uk/api/dump/10477373803");
        // Above 2^53: never rounded through floating point.
        assert_eq!(dump_url(18_014_398_509_481_985), "https://spansh.co.uk/api/dump/18014398509481985");
        let url = Url::parse(&dump_url(1)).unwrap();
        assert!(redirect_allowed(&url, 0));
        assert!(!redirect_allowed(&url, MAX_REDIRECTS));
        assert!(!redirect_allowed(&Url::parse("http://spansh.co.uk/api/dump/1").unwrap(), 0));
        assert!(!redirect_allowed(&Url::parse("https://example.com/api/dump/1").unwrap(), 0));
        assert!(!redirect_allowed(&Url::parse("https://spansh.co.uk.example.com/").unwrap(), 0));
    }

    #[test]
    fn search_queries_are_trimmed_bounded_and_percent_encoded() {
        assert_eq!(normalize_query("  Sol  "), Ok("Sol".into()));
        assert!(normalize_query(" a ").is_err());
        assert!(normalize_query(&"x".repeat(MAX_QUERY_CHARS + 1)).is_err());
        assert_eq!(normalize_query(&"é".repeat(MAX_QUERY_CHARS)).map(|q| q.chars().count()), Ok(MAX_QUERY_CHARS));
        assert!(normalize_query("Sol\nrm").is_err());
        let url = search_url("Graea Hypue TJ-Q d5-19 & #1");
        assert_eq!(url.host_str(), Some(HOST));
        assert_eq!(url.path(), "/api/search/systems");
        assert_eq!(url.query(), Some("q=Graea+Hypue+TJ-Q+d5-19+%26+%231"));
        assert_eq!(url.query_pairs().next().unwrap().1, "Graea Hypue TJ-Q d5-19 & #1");
    }

    #[test]
    fn limiter_enforces_one_per_second_and_ten_per_minute_without_queueing() {
        let limiter = Limiter::default();
        let t0 = Instant::now();
        assert_eq!(limiter.try_acquire(t0), Ok(()));
        assert_eq!(limiter.try_acquire(t0 + Duration::from_millis(400)), Err(Duration::from_millis(600)));
        // Ten requests spaced one second apart fill the minute.
        for i in 1..10 {
            assert_eq!(limiter.try_acquire(t0 + Duration::from_secs(i)), Ok(()), "request {i}");
        }
        let wait = limiter.try_acquire(t0 + Duration::from_secs(10)).unwrap_err();
        assert_eq!(wait, Duration::from_secs(50), "the oldest request leaves the window at 60 s");
        // A refused attempt reserves nothing.
        assert!(limiter.try_acquire(t0 + Duration::from_secs(59)).is_err());
        assert_eq!(limiter.try_acquire(t0 + Duration::from_secs(60)), Ok(()));
    }

    #[test]
    fn pauses_stop_every_request_and_only_extend() {
        let limiter = Limiter::default();
        let t0 = Instant::now();
        limiter.pause(t0, SLOW_DOWN_PAUSE);
        limiter.pause(t0, SERVER_ERROR_PAUSE);
        assert_eq!(limiter.try_acquire(t0 + Duration::from_secs(100)), Err(Duration::from_secs(200)));
        assert_eq!(limiter.try_acquire(t0 + SLOW_DOWN_PAUSE), Ok(()));
    }

    #[test]
    fn statuses_map_to_not_found_slow_down_and_server_pauses() {
        assert_eq!(classify(StatusCode::NOT_FOUND, None), Response::NotFound);
        let slow = |retry| match classify(StatusCode::TOO_MANY_REQUESTS, retry) {
            Response::Failed { pause, .. } => pause,
            other => panic!("{other:?}"),
        };
        assert_eq!(slow(None), Some(SLOW_DOWN_PAUSE));
        assert_eq!(slow(Some("120")), Some(Duration::from_secs(120)));
        assert_eq!(slow(Some("1")), Some(SERVER_ERROR_PAUSE), "never shorter than a minute");
        assert_eq!(slow(Some("999999")), Some(MAX_RETRY_AFTER));
        assert_eq!(slow(Some("Wed, 21 Oct 2026 07:28:00 GMT")), Some(SLOW_DOWN_PAUSE));
        match classify(StatusCode::BAD_GATEWAY, None) {
            Response::Failed { message, pause } => {
                assert_eq!(pause, Some(SERVER_ERROR_PAUSE));
                assert!(message.contains("502"));
            }
            other => panic!("{other:?}"),
        }
        assert!(matches!(classify(StatusCode::BAD_REQUEST, None), Response::Failed { pause: None, .. }));
    }

    #[test]
    fn the_client_builds_with_the_ring_provider_and_no_network() {
        // Building prepares TLS only; nothing connects until a request is sent.
        assert!(Client::new().is_ok());
        assert!(Client::new().is_ok(), "a second client reuses the installed provider");
    }
}
