//! Exact-layout material delivery shared by the shipping service and isolated QA.
use crate::material_cache::{
    format::{hex, parse_hex, Digest, Kind, Layout},
    scheduler::{Delivery as CacheDelivery, Priority, Scheduler},
    Store,
};
use http_body_util::{BodyExt, Full};
use hyper::{
    body::{Bytes, Incoming},
    header::{self, HeaderValue},
    Method, Request, Response, StatusCode,
};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

pub(crate) struct Access {
    pub store: Arc<Store>,
    pub scheduler: Arc<Scheduler>,
    pub token: HeaderValue,
    pub epoch: Option<u64>,
}

#[derive(Clone, Copy)]
pub(crate) struct Protocol {
    pub prefix: &'static str,
    pub token: &'static str,
    pub priority: &'static str,
    pub digest: &'static str,
    pub upload_id: &'static str,
    pub offset: &'static str,
    pub allowed_headers: &'static str,
}

pub(crate) const SHIPPING: Protocol = Protocol {
    prefix: "/materials/v1/",
    token: "x-orbitographer-cache-key",
    priority: "x-orbitographer-cache-priority",
    digest: "x-orbitographer-cache-digest",
    upload_id: "x-orbitographer-cache-upload",
    offset: "x-orbitographer-cache-offset",
    allowed_headers: "content-type, x-orbitographer-cache-key, x-orbitographer-cache-priority, x-orbitographer-cache-upload, x-orbitographer-cache-offset",
};

pub(crate) struct Transfers {
    pub reads: Arc<Semaphore>,
    writes: Arc<Semaphore>,
    upload: Mutex<Option<Upload>>,
}

impl Transfers {
    pub fn new() -> Self {
        Self { reads: Arc::new(Semaphore::new(2)), writes: Arc::new(Semaphore::new(1)), upload: Mutex::new(None) }
    }

    pub fn invalidate(&self) {
        if let Ok(mut upload) = self.upload.lock() {
            *upload = None;
        }
    }

    pub fn expire(&self) {
        if let Ok(mut upload) = self.upload.lock() {
            if upload.as_ref().is_some_and(|entry| entry.deadline <= Instant::now()) {
                *upload = None;
            }
        }
    }
}

struct Upload {
    epoch: u64,
    token: HeaderValue,
    id: u64,
    recipe: Digest,
    layout: Layout,
    deadline: Instant,
    pixels: Vec<u8>,
}

pub(crate) type Reply = Response<Full<Bytes>>;

const TERRAIN: Layout = Layout { kind: Kind::Terrestrial, width: 2048, height: 1024 };
const WRITE_CHUNK_BYTES: usize = 4 * 1024 * 1024;

pub(crate) fn single<'a>(headers: &'a hyper::HeaderMap, name: &str) -> Option<&'a HeaderValue> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?;
    if values.next().is_some() {
        None
    } else {
        Some(value)
    }
}

pub(crate) fn reply(status: StatusCode, bytes: impl Into<Bytes>, origin: Option<&HeaderValue>) -> Reply {
    let mut response = Response::new(Full::new(bytes.into()));
    *response.status_mut() = status;
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/octet-stream"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    if let Some(origin) = origin {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    }
    response
}

pub(crate) async fn serve_material(
    request: Request<Incoming>,
    listener: &Transfers,
    access: Option<Access>,
    protocol: Protocol,
    origin: &HeaderValue,
) -> Reply {
    let status = |code| reply(code, "", Some(origin));
    let Some((family, digest)) =
        request.uri().path().strip_prefix(protocol.prefix).and_then(|path| path.split_once('/'))
    else {
        return status(StatusCode::NOT_FOUND);
    };
    let layout = match family {
        "terrestrial" => TERRAIN,
        "gas" => Layout { kind: Kind::Gas, width: 2048, height: 1024 },
        "stellar" => Layout { kind: Kind::Stellar, width: 2048, height: 1024 },
        _ => return status(StatusCode::NOT_FOUND),
    };
    let Some(recipe) = parse_hex(digest) else {
        return status(StatusCode::NOT_FOUND);
    };
    let bytes = layout.bytes().expect("fixed material layout");
    let headers = request.headers();
    if request.uri().query().is_some() || headers.contains_key(header::TRANSFER_ENCODING) {
        return status(StatusCode::BAD_REQUEST);
    }
    if request.method() == Method::OPTIONS {
        if access.is_none() {
            return reply(StatusCode::FORBIDDEN, "", None);
        }
        let requested_method = single(headers, "access-control-request-method").and_then(|value| value.to_str().ok());
        let requested_headers = single(headers, "access-control-request-headers").and_then(|value| value.to_str().ok());
        if !matches!(requested_method, Some("GET" | "POST"))
            || !requested_headers.is_some_and(|names| {
                names.split(',').all(|name| {
                    ["content-type", protocol.token, protocol.priority, protocol.upload_id, protocol.offset]
                        .iter()
                        .any(|allowed| name.trim().eq_ignore_ascii_case(allowed))
                })
            })
            || headers.contains_key(header::CONTENT_LENGTH)
                && single(headers, "content-length") != Some(&HeaderValue::from_static("0"))
        {
            return status(StatusCode::BAD_REQUEST);
        }
        let mut response = status(StatusCode::NO_CONTENT);
        let headers = response.headers_mut();
        headers.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, POST"));
        headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static(protocol.allowed_headers));
        headers.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
        return response;
    }
    let Some(access) = access else {
        return reply(StatusCode::FORBIDDEN, "", None);
    };
    let Access { store, scheduler, token, epoch } = access;
    if single(headers, protocol.token) != Some(&token) {
        return reply(StatusCode::FORBIDDEN, "", None);
    }
    let Some(epoch) = epoch.filter(|&epoch| store.generation() == Some(epoch)) else {
        return status(StatusCode::SERVICE_UNAVAILABLE);
    };
    let method = request.method();
    let length = single(headers, "content-length").and_then(|value| value.to_str().ok());
    if method == Method::GET && (headers.contains_key(header::CONTENT_LENGTH) && length != Some("0")) {
        return status(StatusCode::BAD_REQUEST);
    }
    match *method {
        Method::GET => {
            let Ok(transfer) = listener.reads.clone().try_acquire_owned() else {
                return status(StatusCode::TOO_MANY_REQUESTS);
            };
            let priority = if single(headers, protocol.priority) == Some(&HeaderValue::from_static("selected")) {
                Priority::Selected
            } else {
                Priority::Scene
            };
            let delivery = scheduler.read(store.clone(), epoch, recipe, bytes, priority).await;
            if store.generation() != Some(epoch) {
                return status(StatusCode::SERVICE_UNAVAILABLE);
            }
            let Some(delivery) = delivery.filter(|delivery| delivery.layout() == layout) else {
                return status(StatusCode::NOT_FOUND);
            };
            let digest = hex(&delivery.metrics().decoded);
            let mut response = reply(
                StatusCode::OK,
                Bytes::from_owner(EngineDelivery { payload: delivery, _transfer: transfer }),
                Some(origin),
            );
            response
                .headers_mut()
                .insert(header::ACCESS_CONTROL_EXPOSE_HEADERS, HeaderValue::from_static(protocol.digest));
            response.headers_mut().insert(protocol.digest, HeaderValue::from_str(&digest).expect("hex digest"));
            response
        }
        Method::POST => {
            let number = |name| {
                single(request.headers(), name)
                    .and_then(|value| value.to_str().ok())
                    .filter(|value| !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()))
            };
            let Some(id) = number(protocol.upload_id).and_then(|value| value.parse::<u64>().ok()).filter(|id| *id > 0)
            else {
                return status(StatusCode::BAD_REQUEST);
            };
            let Some(offset) = number(protocol.offset)
                .and_then(|value| value.parse::<usize>().ok())
                .filter(|offset| *offset < bytes && offset.is_multiple_of(WRITE_CHUNK_BYTES))
            else {
                return status(StatusCode::BAD_REQUEST);
            };
            let chunk_bytes = WRITE_CHUNK_BYTES.min(bytes - offset);
            if length.and_then(|value| value.parse::<usize>().ok()) != Some(chunk_bytes)
                || single(headers, "content-type") != Some(&HeaderValue::from_static("application/octet-stream"))
            {
                return status(StatusCode::BAD_REQUEST);
            }
            let Ok(transfer) = listener.writes.clone().try_acquire_owned() else {
                return status(StatusCode::TOO_MANY_REQUESTS);
            };
            let Ok(Ok((chunk, _))) =
                tokio::time::timeout(Duration::from_secs(5), receive(request.into_body(), chunk_bytes)).await
            else {
                return status(StatusCode::BAD_REQUEST);
            };
            let payload = {
                let Ok(mut pending) = listener.upload.lock() else {
                    return status(StatusCode::SERVICE_UNAVAILABLE);
                };
                if store.generation() != Some(epoch) {
                    return status(StatusCode::SERVICE_UNAVAILABLE);
                }
                if offset == 0 {
                    *pending = Some(Upload {
                        epoch,
                        token: token.clone(),
                        id,
                        recipe,
                        layout,
                        deadline: Instant::now() + Duration::from_secs(10),
                        pixels: Vec::with_capacity(bytes),
                    });
                }
                let Some(upload) = pending.as_mut().filter(|upload| {
                    upload.epoch == epoch
                        && upload.token == token
                        && upload.id == id
                        && upload.recipe == recipe
                        && upload.layout == layout
                        && upload.pixels.len() == offset
                        && upload.deadline > Instant::now()
                }) else {
                    return status(StatusCode::CONFLICT);
                };
                upload.pixels.extend_from_slice(&chunk);
                if upload.pixels.len() != bytes {
                    return status(StatusCode::ACCEPTED);
                }
                pending.take().expect("completed upload").pixels
            };
            drop(chunk);
            let Ok(slot) = scheduler.acquire(Priority::Background, true, bytes).await else {
                return status(StatusCode::TOO_MANY_REQUESTS);
            };
            let writer = store.clone();
            let write = tokio::task::spawn_blocking(move || {
                let (_slot, _transfer) = (slot, transfer);
                writer.write(epoch, recipe, layout, &payload)
            })
            .await;
            match write {
                Ok(Ok(metrics)) => reply(StatusCode::OK, hex(&metrics.decoded), Some(origin)),
                _ if store.generation() != Some(epoch) => status(StatusCode::SERVICE_UNAVAILABLE),
                _ => status(StatusCode::INSUFFICIENT_STORAGE),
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

pub(crate) async fn receive(mut body: Incoming, bytes: usize) -> Result<(Vec<u8>, f64), ()> {
    let mut payload = Vec::with_capacity(bytes);
    let mut copy_ms = 0.0;
    while let Some(frame) = body.frame().await {
        let data = frame.map_err(|_| ())?.into_data().map_err(|_| ())?;
        if data.len() > bytes - payload.len() {
            return Err(());
        }
        let start = Instant::now();
        payload.extend_from_slice(&data);
        copy_ms += start.elapsed().as_secs_f64() * 1000.0;
    }
    if payload.len() != bytes {
        return Err(());
    }
    Ok((payload, copy_ms))
}
