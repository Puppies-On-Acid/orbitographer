// Research routes accept bounded identifiers and never resolve caller-supplied paths.
use super::{elapsed, read_payload, valid_hex, write_payload, Research, Sample, MAX_PAYLOAD};
use crate::material_cache::{
    format::{hash, hex, parse_hex, Kind, Layout},
    scheduler::{Delivery as CacheDelivery, Priority},
};
use crate::material_transport::{receive, reply, serve_material, single, Access, Protocol, Reply, Transfers};
use hyper::{
    body::{Bytes, Incoming},
    header::{self, HeaderValue},
    server::conn::http1,
    service::service_fn,
    Method, Request, StatusCode,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{
    convert::Infallible,
    io,
    net::TcpListener,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{Manager, Wry};
use tokio::sync::OwnedSemaphorePermit;

pub(super) struct Listener {
    pub(super) endpoint: String,
    socket: Mutex<Option<TcpListener>>,
    transfers: Transfers,
}

impl Listener {
    pub(super) fn discard_pending_upload(&self) {
        self.transfers.invalidate();
    }
}

pub fn configure(
    builder: tauri::Builder<Wry>,
    mut context: tauri::Context<Wry>,
) -> io::Result<(tauri::Builder<Wry>, tauri::Context<Wry>)> {
    let Some(research) = Research::from_environment()? else {
        return Ok((builder, context));
    };
    if research.terrain && research.engine.is_none() {
        return Ok((builder.manage(research), context));
    }
    let socket = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
    socket.set_nonblocking(true)?;
    let endpoint = format!("http://{}", socket.local_addr()?);
    let security = &mut context.config_mut().app.security;
    for csp in [&mut security.csp, &mut security.dev_csp].into_iter().flatten() {
        let mut directives: std::collections::HashMap<_, _> = csp.clone().into();
        directives.entry("connect-src".to_string()).or_default().push(&endpoint);
        *csp = directives.into();
    }
    let listener = Listener { endpoint, socket: Mutex::new(Some(socket)), transfers: Transfers::new() };
    Ok((builder.manage(research).manage(listener), context))
}

pub fn start(app: &tauri::App<Wry>) -> io::Result<()> {
    let Some(listener) = app.try_state::<Listener>() else {
        return Ok(());
    };
    let socket = listener
        .socket
        .lock()
        .map_err(|_| io::Error::other("QA listener lock poisoned"))?
        .take()
        .ok_or_else(|| io::Error::other("QA listener already started"))?;
    let host = HeaderValue::from_str(&listener.endpoint[7..]).map_err(io::Error::other)?;
    let origin =
        HeaderValue::from_static(if tauri::is_dev() { "http://127.0.0.1:1420" } else { "http://tauri.localhost" });
    let token = HeaderValue::from_str(&app.state::<Research>().token).map_err(io::Error::other)?;
    let app = app.handle().clone();
    if app.state::<Research>().terrain {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                handle.state::<Listener>().transfers.expire();
            }
        });
    }
    tauri::async_runtime::spawn(async move {
        let Ok(socket) = tokio::net::TcpListener::from_std(socket) else {
            return;
        };
        let connections = Arc::new(tokio::sync::Semaphore::new(8));
        while let Ok((stream, peer)) = socket.accept().await {
            let Ok(permit) = connections.clone().try_acquire_owned() else {
                continue;
            };
            if !peer.ip().is_loopback() {
                continue;
            }
            let _ = stream.set_nodelay(true);
            let (app, host, origin, token) = (app.clone(), host.clone(), origin.clone(), token.clone());
            tauri::async_runtime::spawn(async move {
                let service = service_fn(move |request| {
                    let (app, host, origin, token) = (app.clone(), host.clone(), origin.clone(), token.clone());
                    async move { Ok::<_, Infallible>(serve(request, &app, &host, &origin, &token).await) }
                });
                let mut server = http1::Builder::new();
                server
                    .timer(TokioTimer::new())
                    .header_read_timeout(Duration::from_secs(4))
                    .max_headers(24)
                    .max_buf_size(32 * 1024);
                let connection = server.serve_connection(TokioIo::new(stream), service);
                let _ = tokio::time::timeout(Duration::from_secs(45), connection).await;
                drop(permit);
            });
        }
    });
    Ok(())
}

const RESEARCH: Protocol = Protocol {
    prefix: "/v1/",
    token: "x-issue130-token",
    priority: "x-issue130-priority",
    digest: "x-issue130-decoded-sha256",
    upload_id: "x-issue130-upload-id",
    offset: "x-issue130-chunk-offset",
    allowed_headers:
        "content-type, x-issue130-token, x-issue130-priority, x-issue130-upload-id, x-issue130-chunk-offset",
};

struct Delivery(Vec<u8>, #[allow(dead_code)] OwnedSemaphorePermit);

impl AsRef<[u8]> for Delivery {
    fn as_ref(&self) -> &[u8] {
        &self.0
    }
}

async fn serve(
    request: Request<Incoming>,
    app: &tauri::AppHandle,
    host: &HeaderValue,
    origin: &HeaderValue,
    token: &HeaderValue,
) -> Reply {
    let denied = || reply(StatusCode::FORBIDDEN, "", None);
    if single(request.headers(), "host") != Some(host)
        || single(request.headers(), "origin") != Some(origin)
        || request.uri().authority().is_some()
    {
        return denied();
    }
    let status = |code| reply(code, "", Some(origin));
    let research = app.state::<Research>();
    if research.terrain {
        let access = research.engine.as_ref().map(|(store, scheduler)| Access {
            store: store.clone(),
            scheduler: scheduler.clone(),
            token: token.clone(),
            epoch: store.generation(),
        });
        return serve_material(request, &app.state::<Listener>().transfers, access, RESEARCH, origin).await;
    }
    let Some(id) = request.uri().path().strip_prefix("/v1/object/").and_then(|id| id.parse::<u16>().ok()) else {
        return status(StatusCode::NOT_FOUND);
    };
    if request.uri().query().is_some() {
        return status(StatusCode::NOT_FOUND);
    }
    if request.method() == Method::OPTIONS {
        if !matches!(
            request.headers().get(header::ACCESS_CONTROL_REQUEST_METHOD).and_then(|v| v.to_str().ok()),
            Some("GET" | "POST")
        ) {
            return denied();
        }
        let mut response = status(StatusCode::NO_CONTENT);
        let headers = response.headers_mut();
        headers.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, POST"));
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static(
                "x-issue130-token, x-issue130-digest, x-issue130-bytes, x-issue130-priority, content-type",
            ),
        );
        headers.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("7200"));
        return response;
    }
    if request.headers().get("x-issue130-token") != Some(token) {
        return denied();
    }
    let Ok(transfer) = app.state::<Listener>().transfers.reads.clone().try_acquire_owned() else {
        return status(StatusCode::TOO_MANY_REQUESTS);
    };
    let Ok(_permit) = research.enter() else {
        return status(StatusCode::TOO_MANY_REQUESTS);
    };
    let length = |key| {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|&n| n > 0 && n <= MAX_PAYLOAD)
    };
    let priority = if request.headers().get("x-issue130-priority").is_some_and(|value| value == "selected") {
        Priority::Selected
    } else {
        Priority::Scene
    };
    let epoch = research.engine.as_ref().and_then(|(store, _)| store.generation());
    match *request.method() {
        Method::GET => {
            let Some(bytes) = length("x-issue130-bytes") else {
                return status(StatusCode::BAD_REQUEST);
            };
            let Some(key) =
                request.headers().get("x-issue130-digest").and_then(|v| v.to_str().ok()).filter(|v| valid_hex(v, 64))
            else {
                return status(StatusCode::BAD_REQUEST);
            };
            if let Some((store, scheduler)) = &research.engine {
                let Some(epoch) = epoch else {
                    return status(StatusCode::NOT_FOUND);
                };
                let started = Instant::now();
                let Some(delivery) = scheduler
                    .read(store.clone(), epoch, parse_hex(key).expect("validated digest"), bytes, priority)
                    .await
                else {
                    return status(StatusCode::NOT_FOUND);
                };
                let metrics = delivery.metrics();
                research.record(Sample {
                    id,
                    kind: "read",
                    bytes,
                    copy_ms: 0.0,
                    hash_ms: metrics.hash_ms,
                    io_ms: metrics.io_ms,
                    blocking_ms: elapsed(started),
                });
                return reply(
                    StatusCode::OK,
                    Bytes::from_owner(EngineDelivery { payload: delivery, _transfer: transfer }),
                    Some(origin),
                );
            }
            match read_payload(&research, id, key.to_owned(), bytes).await {
                Ok(payload) => reply(StatusCode::OK, Bytes::from_owner(Delivery(payload, transfer)), Some(origin)),
                Err(_) => status(StatusCode::NOT_FOUND),
            }
        }
        Method::POST => {
            let Some(bytes) = length("content-length") else {
                return status(StatusCode::LENGTH_REQUIRED);
            };
            let Ok(Ok((payload, copy_ms))) =
                tokio::time::timeout(Duration::from_secs(10), receive(request.into_body(), bytes)).await
            else {
                return status(StatusCode::BAD_REQUEST);
            };
            if let Some((store, scheduler)) = &research.engine {
                let Some(epoch) = epoch else {
                    return status(StatusCode::SERVICE_UNAVAILABLE);
                };
                let Some(layout) = fixture_layout(id, bytes) else {
                    return status(StatusCode::BAD_REQUEST);
                };
                let recipe = hash(format!("orbitographer/synthetic/r1/raw/{id}/{bytes}").as_bytes());
                let Ok(slot) = scheduler.acquire(Priority::Background, true, bytes).await else {
                    return status(StatusCode::TOO_MANY_REQUESTS);
                };
                let store = store.clone();
                let native_start = Instant::now();
                let write = tokio::task::spawn_blocking(move || {
                    let _slot = slot;
                    store.write(epoch, recipe, layout, &payload)
                })
                .await;
                let Ok(Ok(metrics)) = write else {
                    return status(StatusCode::INSUFFICIENT_STORAGE);
                };
                research.record(Sample {
                    id,
                    kind: "write",
                    bytes,
                    copy_ms,
                    hash_ms: metrics.hash_ms,
                    io_ms: metrics.io_ms,
                    blocking_ms: elapsed(native_start),
                });
                return reply(StatusCode::OK, hex(&recipe), Some(origin));
            }
            match write_payload(&research, id, payload, copy_ms).await {
                Ok(digest) => reply(StatusCode::OK, digest, Some(origin)),
                Err(_) => status(StatusCode::INSUFFICIENT_STORAGE),
            }
        }
        _ => status(StatusCode::METHOD_NOT_ALLOWED),
    }
}

struct EngineDelivery {
    payload: Arc<CacheDelivery>,
    _transfer: OwnedSemaphorePermit,
}

impl AsRef<[u8]> for EngineDelivery {
    fn as_ref(&self) -> &[u8] {
        self.payload.as_ref().as_ref()
    }
}

fn fixture_layout(id: u16, bytes: usize) -> Option<Layout> {
    const MIB: usize = 1024 * 1024;
    match bytes {
        size if size == MIB / 2 => Some(Layout { kind: Kind::Gas, width: 512, height: 256 }),
        size if size == 8 * MIB => {
            Some(Layout { kind: if id % 200 >= 191 { Kind::Stellar } else { Kind::Gas }, width: 2048, height: 1024 })
        }
        size if size == 24 * MIB => Some(Layout { kind: Kind::Terrestrial, width: 2048, height: 1024 }),
        _ => None,
    }
}
