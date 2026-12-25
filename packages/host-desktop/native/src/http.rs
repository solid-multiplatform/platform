//! `__solid.http`: HTTP and HTTPS requests, each on a worker thread that
//! blocks in the socket, through the app's HTTP cache (`http_cache.rs`). No
//! thread exists before the first request and none runs between requests.
//!
//! `http.send(method, url, headers, body, follow, cache, done, asset)`
//! starts a request and returns its id. `headers` is a flat array of names and
//! values, `body` bytes or `undefined`, `follow` whether redirects are
//! followed (up to 20, with `fetch`'s rules for the method, the body and the
//! credentials) or the redirect itself is the response, `cache` the cache
//! mode as `fetch` names it (`default`, `no-store`, `reload`, `no-cache`,
//! `force-cache`, `only-if-cached`, which never reaches the network;
//! `undefined` is `default`), `asset` true for a load of the renderer's
//! asset loader (an image, a font atlas): those wait behind the app's own
//! requests, take at most four of the six request threads, and fail with a
//! timeout when one exchange has not ended in 30 s, its body included, as
//! the renderer's contract asks of an image request. Later:
//! `done(error)` or `done(null, status, statusText, url, redirected,
//! headers, body)`, with the whole body in an `ArrayBuffer`, decompressed.
//! A response revalidated with a 304 arrives as the stored one, with the
//! 304's fields.
//!
//! Redirects are followed here, not in the client, one exchange at a time,
//! so that each goes through the cache: a permanent redirect can be stored,
//! and what a redirect leads to is stored under its own URL.
//!
//! `http.abort(id)`: `done` is never called. A request that is still waiting
//! for a thread never connects; one under way stops as its headers arrive or
//! at the next chunk of its body. A blocking socket cannot be interrupted
//! from outside, so a thread waiting in one is held until data comes or a
//! limit passes: connecting 30 s, the response's headers 120 s, any one read
//! or write 60 s, the whole body 5 minutes (each way). A server that sends,
//! or reads, a byte a minute can so hold a thread for 5 minutes, no longer.
//!
//! TLS is rustls with Mozilla's root certificates compiled in: no system
//! library, the same on every system, but a certificate authority that only
//! the machine's own store trusts is not trusted here.

use crate::http_cache::{self, Cache, Entry, Headers, Mode};
use crate::napi::*;
use crate::runtime::invoke;
use crate::worker::{self, Callback, Completion};
use std::cell::RefCell;
use std::collections::HashMap;
use std::io::Read;
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use ureq::http;

/// As `fetch` limits them.
const MAX_REDIRECTS: u32 = 20;
/// A response is held in memory whole: one larger than this is an error
/// rather than an exhausted machine.
const MAX_BODY: usize = 1 << 30;
/// The redirects `fetch` follows.
const REDIRECTS: [u16; 5] = [301, 302, 303, 307, 308];
/// Request fields that describe its body, dropped with it.
const BODY_FIELDS: [&str; 4] = ["content-encoding", "content-language", "content-location", "content-type"];

/// How long the client waits, in milliseconds: connecting, the response's
/// headers, the whole body (the request's or the response's), any one read
/// or write, and the whole of one exchange of an asset load (the renderer's
/// REQUEST_TIMEOUT).
const LIMITS_MS: [u64; 5] = [30_000, 120_000, 300_000, 60_000, 30_000];

/// The limits, or those `SOLID_DESKTOP_HTTP_TIMEOUTS_MS` gives
/// (`connect,response,body[,read[,asset]]`, `read` also limiting a write)
/// when `SOLID_DESKTOP_TEST` is set, so that a test of them takes seconds.
fn limits() -> [Duration; 5] {
    let mut limits = LIMITS_MS;
    if std::env::var_os("SOLID_DESKTOP_TEST").is_some() {
        if let Some(given) = std::env::var("SOLID_DESKTOP_HTTP_TIMEOUTS_MS").ok().as_deref().and_then(parse_limits) {
            limits[..given.len()].copy_from_slice(&given);
        }
    }
    limits.map(Duration::from_millis)
}

/// Three to five numbers of milliseconds, separated by commas.
fn parse_limits(text: &str) -> Option<Vec<u64>> {
    let values = text.split(',').map(|value| value.trim().parse().ok()).collect::<Option<Vec<u64>>>()?;
    (3..=5).contains(&values.len()).then_some(values)
}

/// How long one exchange of an asset load may take, its body included.
fn asset_limit() -> Duration {
    static LIMIT: OnceLock<Duration> = OnceLock::new();
    *LIMIT.get_or_init(|| limits()[4])
}

thread_local! {
    /// Requests in flight, by id: the flag that abandons one.
    static PENDING: RefCell<(u32, HashMap<u32, Arc<AtomicBool>>)> = RefCell::new((0, HashMap::new()));
}

/// One agent for all requests: it keeps connections open for reuse, in a
/// pool that is only looked at when a request is made.
fn agent() -> &'static ureq::Agent {
    static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
    AGENT.get_or_init(|| {
        let [connect, response, body, read, _] = limits();
        ureq::Agent::config_builder()
            // 4xx and 5xx are responses, as in `fetch`.
            .http_status_as_error(false)
            // `perform` follows redirects; a redirect is a response here.
            .max_redirects(0)
            .max_redirects_will_error(false)
            .timeout_connect(Some(connect))
            .timeout_recv_response(Some(response))
            .timeout_recv_body(Some(body))
            .timeout_per_read(Some(read))
            // An upload the server stops reading blocks a write as a stalled
            // body blocks a read.
            .timeout_send_body(Some(body))
            .timeout_per_write(Some(read))
            .user_agent(concat!("solid-desktop/", env!("CARGO_PKG_VERSION")))
            .build()
            .into()
    })
}

struct Request {
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Option<Vec<u8>>,
    follow: bool,
    /// As the request's own fields leave it (`http_cache::effective_mode`).
    mode: Mode,
    /// A load of the asset loader: one exchange has `asset_limit()`.
    asset: bool,
}

struct Response {
    status: u16,
    url: String,
    redirected: bool,
    headers: Headers,
    body: Arc<Vec<u8>>,
}

impl Response {
    fn stored(entry: Entry) -> Response {
        Response { status: entry.status, url: entry.url, redirected: false, headers: entry.headers, body: entry.body }
    }
}

fn aborted(abandoned: &AtomicBool) -> Result<(), String> {
    if abandoned.load(Ordering::Relaxed) {
        Err("aborted".to_owned())
    } else {
        Ok(())
    }
}

/// One exchange with the server, within `limit` as a whole when given.
fn network(
    method: &str,
    url: &str,
    headers: &[(String, String)],
    body: Option<&[u8]>,
    limit: Option<Duration>,
    abandoned: &AtomicBool,
) -> Result<Response, String> {
    // Abandoned while it waited for a thread or between redirects: it never
    // connects.
    aborted(abandoned)?;
    let method = http::Method::from_bytes(method.as_bytes()).map_err(|_| "invalid method".to_owned())?;
    let mut builder = http::Request::builder().method(method).uri(url);
    for (name, value) in headers {
        builder = builder.header(name, value);
    }
    let mut request = builder.body(body.unwrap_or_default()).map_err(|reason| reason.to_string())?;
    if let Some(limit) = limit {
        request = agent().configure_request(request).timeout_global(Some(limit)).build();
    }
    let mut response = agent().run(request).map_err(|reason| reason.to_string())?;
    // Abandoned while the server took its time: the body is not read.
    aborted(abandoned)?;
    let status = response.status().as_u16();
    let headers =
        response.headers().iter().map(|(name, value)| (name.as_str().to_owned(), value.as_bytes().to_vec())).collect();

    // In chunks, so that an abandoned request stops downloading.
    let mut body = Vec::new();
    let mut reader = response.body_mut().as_reader();
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        aborted(abandoned)?;
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                if body.len() + read > MAX_BODY {
                    return Err("the response is larger than 1 GiB".to_owned());
                }
                body.extend_from_slice(&chunk[..read]);
            }
            Err(reason) if reason.kind() == std::io::ErrorKind::Interrupted => {}
            Err(reason) => return Err(reason.to_string()),
        }
    }
    Ok(Response { status, url: url.to_owned(), redirected: false, headers, body: Arc::new(body) })
}

/// What the cache answers for a GET in `mode` without the server: a stored
/// response that needs no revalidation, or the error of `only-if-cached`
/// without one. `None` when the server must be asked.
fn answer(mode: Mode, url: &str, stored: Option<&Entry>) -> Option<Result<Response, String>> {
    match (mode, stored) {
        (Mode::OnlyIfCached, None) => Some(Err(format!("{url} is not in the cache (only-if-cached)"))),
        (Mode::OnlyIfCached | Mode::ForceCache, Some(entry)) => Some(Ok(Response::stored(entry.clone()))),
        (Mode::Default, Some(entry)) if entry.fresh(http_cache::now_seconds()) => {
            Some(Ok(Response::stored(entry.clone())))
        }
        _ => None,
    }
}

/// The cache's whole answer to a GET, on the file pool before the request
/// waits for a request thread: `None` when the server must be asked or a
/// stored redirect followed (which `perform` does).
fn from_cache(cache: &Cache, request: &Request) -> Option<Result<Response, String>> {
    let answer = answer(request.mode, &request.url, cache.lookup(&request.url, &request.headers).as_ref())?;
    match &answer {
        Ok(response)
            if request.follow
                && REDIRECTS.contains(&response.status)
                && http_cache::field(&response.headers, "location").is_some() =>
        {
            None
        }
        _ => Some(answer),
    }
}

/// One exchange through the cache (RFC 9111, `fetch`'s cache modes).
#[allow(clippy::too_many_arguments)]
fn exchange(
    cache: Option<&Cache>,
    method: &str,
    url: &str,
    headers: &[(String, String)],
    body: Option<&[u8]>,
    mode: Mode,
    limit: Option<Duration>,
    abandoned: &AtomicBool,
) -> Result<Response, String> {
    let has =
        |fields: &[(String, String)], name: &str| fields.iter().any(|(field, _)| field.eq_ignore_ascii_case(name));
    let mut sent = headers.to_vec();
    for (name, value) in mode.headers() {
        if !has(headers, name) {
            sent.push(((*name).to_owned(), (*value).to_owned()));
        }
    }
    let Some(cache) = cache.filter(|_| method == "GET") else {
        // Only a GET is answered from the cache, and only when there is one:
        // anything else asked for only-if-cached is a network error, unsent.
        if mode == Mode::OnlyIfCached {
            return Err(format!("{url} is not in the cache (only-if-cached)"));
        }
        let response = network(method, url, &sent, body, limit, abandoned)?;
        // A request that may change what the URL names leaves what was
        // stored for it out of date (RFC 9111, 4.4).
        if let Some(cache) = cache.filter(|_| !matches!(method, "HEAD" | "OPTIONS" | "TRACE")) {
            if response.status < 400 {
                cache.remove(url);
            }
        }
        return Ok(response);
    };

    let stored = match mode {
        Mode::NoStore | Mode::Reload => None,
        _ => cache.lookup(url, headers),
    };
    if let Some(answer) = answer(mode, url, stored.as_ref()) {
        return answer;
    }
    // Stale, or to be revalidated: asked for on a condition when it can be.
    let validating = stored.as_ref().map(Entry::conditions).filter(|conditions| !conditions.is_empty());
    if let Some(conditions) = &validating {
        sent.extend(conditions.iter().cloned());
    }
    let request_time = http_cache::now_seconds();
    let response = network(method, url, &sent, None, limit, abandoned)?;
    let response_time = http_cache::now_seconds();

    if let (304, Some(stored), Some(_)) = (response.status, &stored, &validating) {
        let refreshed = stored.refreshed(&response.headers, request_time, response_time);
        if http_cache::storable(refreshed.status, &refreshed.headers, headers, response_time) {
            cache.store(refreshed.clone());
        } else {
            cache.remove(url);
        }
        return Ok(Response::stored(refreshed));
    }
    if mode == Mode::NoStore {
        return Ok(response);
    }
    let variant = http_cache::variant(&response.headers, headers);
    match variant {
        Some(variant) if http_cache::storable(response.status, &response.headers, headers, response_time) => {
            cache.store(Entry::new(
                url,
                variant,
                response.status,
                &response.headers,
                response.body.clone(),
                request_time,
                response_time,
            ));
        }
        // What was stored is out of date, and its successor is not kept.
        _ if stored.is_some() => cache.remove(url),
        _ => {}
    }
    Ok(response)
}

/// `scheme://authority`, `/path` and `?query` of an absolute URL.
fn parts(url: &str) -> Option<(&str, &str, &str, Option<&str>)> {
    let (scheme, rest) = url.split_once("://")?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, rest) = rest.split_at(end);
    let rest = rest.split('#').next().unwrap_or("");
    let (path, query) = match rest.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (rest, None),
    };
    Some((scheme, authority, path, query))
}

/// `path` without its `.` and `..` segments (RFC 3986, 5.2.4).
fn remove_dots(path: &str) -> String {
    let segments: Vec<&str> = path.split('/').collect();
    let mut kept: Vec<&str> = Vec::new();
    for (at, segment) in segments.iter().enumerate() {
        let last = at + 1 == segments.len();
        match *segment {
            "." | ".." => {
                if *segment == ".." && kept.len() > 1 {
                    kept.pop();
                }
                if last {
                    kept.push("");
                }
            }
            segment => kept.push(segment),
        }
    }
    kept.join("/")
}

/// A redirect's `Location` resolved against the URL it answered (RFC 3986,
/// 5.2), without a fragment. `None` unless it is an http(s) URL.
fn resolve(base: &str, location: &str) -> Option<String> {
    let location = location.trim().split('#').next().unwrap_or("");
    let has_scheme = location.split_once(':').is_some_and(|(scheme, _)| {
        scheme.starts_with(|c: char| c.is_ascii_alphabetic())
            && scheme.bytes().all(|b| b.is_ascii_alphanumeric() || b"+-.".contains(&b))
    });
    let (scheme, authority, path, query) = parts(base)?;
    let joined = if has_scheme {
        location.to_owned()
    } else if location.starts_with("//") {
        format!("{scheme}:{location}")
    } else {
        let (reference, reference_query) = match location.split_once('?') {
            Some((path, query)) => (path, Some(query)),
            None => (location, None),
        };
        let (path, query) = if reference.is_empty() {
            (path.to_owned(), reference_query.or(query))
        } else if reference.starts_with('/') {
            (reference.to_owned(), reference_query)
        } else {
            let directory = &path[..path.rfind('/').map_or(0, |slash| slash + 1)];
            let directory = if directory.is_empty() { "/" } else { directory };
            (format!("{directory}{reference}"), reference_query)
        };
        let path = if path.is_empty() { "/".to_owned() } else { path };
        let query = query.map(|query| format!("?{query}")).unwrap_or_default();
        format!("{scheme}://{authority}{path}{query}")
    };
    let (scheme, authority, path, query) = parts(&joined)?;
    let scheme = scheme.to_ascii_lowercase();
    if !(scheme == "http" || scheme == "https") || authority.is_empty() {
        return None;
    }
    let path = if path.is_empty() { "/".to_owned() } else { remove_dots(path) };
    Some(format!("{scheme}://{authority}{path}{}", query.map(|query| format!("?{query}")).unwrap_or_default()))
}

/// Scheme, host and port: what two URLs must share to be one origin.
fn origin(url: &str) -> Option<(String, String, u16)> {
    let uri: http::Uri = url.parse().ok()?;
    let scheme = uri.scheme_str()?.to_ascii_lowercase();
    let port = uri.port_u16().unwrap_or(if scheme == "https" { 443 } else { 80 });
    Some((scheme, uri.host()?.to_ascii_lowercase(), port))
}

fn perform(request: Request, abandoned: &AtomicBool) -> Result<Response, String> {
    let Request { mut method, mut url, mut headers, mut body, follow, mode, asset } = request;
    let cache = http_cache::active();
    let limit = asset.then(asset_limit);
    let mut redirects = 0;
    loop {
        let mut response =
            exchange(cache.as_deref(), &method, &url, &headers, body.as_deref(), mode, limit, abandoned)?;
        response.redirected = redirects > 0;
        let location = match http_cache::field(&response.headers, "location") {
            Some(location) if follow && REDIRECTS.contains(&response.status) => location,
            // Not a redirect, not one to follow, or one without a place to go.
            _ => return Ok(response),
        };
        redirects += 1;
        if redirects > MAX_REDIRECTS {
            return Err(format!("more than {MAX_REDIRECTS} redirects"));
        }
        let next =
            std::str::from_utf8(location).ok().and_then(|location| resolve(&url, location)).ok_or_else(|| {
                format!("{url} redirects to {}, which is not an http(s) URL", String::from_utf8_lossy(location))
            })?;
        // As `fetch` does: a POST answered with 301 or 302, and anything but
        // GET or HEAD answered with 303, become a GET without the body.
        let status = response.status;
        if (matches!(status, 301 | 302) && method == "POST")
            || (status == 303 && !matches!(method.as_str(), "GET" | "HEAD"))
        {
            method = "GET".to_owned();
            body = None;
            headers.retain(|(name, _)| !BODY_FIELDS.contains(&name.to_ascii_lowercase().as_str()));
        }
        // Credentials stay with the origin they were given for.
        if origin(&url) != origin(&next) {
            headers.retain(|(name, _)| {
                !name.eq_ignore_ascii_case("authorization") && !name.eq_ignore_ascii_case("cookie")
            });
        }
        url = next;
    }
}

/// The strings of a JavaScript array, or `None` if it is not an array of
/// strings.
unsafe fn strings(env: napi_env, array: napi_value) -> Option<Vec<String>> {
    let mut is_array = false;
    napi_is_array(env, array, &mut is_array);
    if !is_array {
        return None;
    }
    let mut length = 0u32;
    napi_get_array_length(env, array, &mut length);
    let mut result = Vec::with_capacity(length as usize);
    for index in 0..length {
        let mut item = ptr::null_mut();
        napi_get_element(env, array, index, &mut item);
        result.push(string_argument(env, item)?);
    }
    Some(result)
}

/// `http.send(method, url, headers, body, follow, cache, done, asset)`.
unsafe extern "C" fn send(env: napi_env, info: napi_callback_info) -> napi_value {
    let [method, url, headers, body, follow, cache, done, asset] = arguments::<8>(env, info);
    let (Some(method), Some(url)) = (string_argument(env, method), string_argument(env, url)) else {
        return throw(env, "http.send: the method and the URL must be strings");
    };
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return throw(env, "http.send: only http: and https: URLs are requested");
    }
    let Some(flat) = strings(env, headers).filter(|flat| flat.len() % 2 == 0) else {
        return throw(env, "http.send: the headers must be an array of names and values");
    };
    let mut pairs = flat.into_iter();
    let mut headers = Vec::new();
    while let (Some(name), Some(value)) = (pairs.next(), pairs.next()) {
        headers.push((name, value));
    }
    let mut kind = NAPI_UNDEFINED;
    napi_typeof(env, body, &mut kind);
    let body = if kind == NAPI_UNDEFINED || kind == NAPI_NULL {
        None
    } else {
        let Some((data, length)) = bytes_of(env, body) else {
            return throw(env, "http.send: the body must be a typed array or an ArrayBuffer");
        };
        // The worker cannot read memory the collector owns: copied. A null
        // pointer comes only with a length of 0.
        Some(if length == 0 { Vec::new() } else { std::slice::from_raw_parts(data, length).to_vec() })
    };
    let mut follows = true;
    napi_get_value_bool(env, follow, &mut follows);
    let mut is_asset = false;
    napi_get_value_bool(env, asset, &mut is_asset);
    napi_typeof(env, cache, &mut kind);
    let mode = if kind == NAPI_UNDEFINED {
        Some(Mode::Default)
    } else {
        string_argument(env, cache).as_deref().and_then(Mode::parse)
    };
    let Some(mode) = mode else {
        return throw(env, "http.send: the cache mode must be one of fetch's");
    };
    napi_typeof(env, done, &mut kind);
    if kind != NAPI_FUNCTION {
        return throw(env, "http.send: the last argument must be a callback");
    }

    let abandoned = Arc::new(AtomicBool::new(false));
    let id = PENDING.with(|pending| {
        let mut pending = pending.borrow_mut();
        pending.0 = pending.0.wrapping_add(1).max(1);
        let id = pending.0;
        pending.1.insert(id, abandoned.clone());
        id
    });
    let done = Callback(reference(env, done));
    let mode = http_cache::effective_mode(mode, &headers);
    let request = Request { method, url, headers, body, follow: follows, mode, asset: is_asset };
    let network = move |request: Request, abandoned: Arc<AtomicBool>, done: Callback| {
        let asset = request.asset;
        worker::submit_request(
            move || {
                let result = perform(request, &abandoned);
                respond(id, abandoned, done, result)
            },
            asset,
        )
    };
    let cache = http_cache::active()
        .filter(|_| request.method == "GET" && !matches!(request.mode, Mode::NoStore | Mode::Reload));
    match cache {
        // A stored answer does not wait behind requests to the network for
        // a request thread: the cache is asked first, on the file pool.
        Some(cache) => worker::submit_waiting_optional(move || match from_cache(&cache, &request) {
            Some(result) => Some(respond(id, abandoned, done, result)),
            None => {
                network(request, abandoned, done);
                None
            }
        }),
        None => network(request, abandoned, done),
    }
    number(env, id as f64)
}

/// What JavaScript gets for request `id`: `done` with the result, unless it
/// was aborted.
fn respond(id: u32, abandoned: Arc<AtomicBool>, done: Callback, result: Result<Response, String>) -> Completion {
    Box::new(move |env| unsafe {
        let done = done;
        PENDING.with(|pending| pending.borrow_mut().1.remove(&id));
        // Aborted: JavaScript has its answer already.
        if !abandoned.load(Ordering::Relaxed) {
            let function = dereference(env, done.0);
            // The body is copied into memory the collector counts; the
            // response's own buffer is freed with it, unless the cache
            // keeps it.
            let result = result.and_then(|response| Ok((copy_bytes(env, &response.body)?, response)));
            match result {
                Ok((body, response)) => {
                    let mut headers = ptr::null_mut();
                    napi_create_array(env, &mut headers);
                    for (index, (name, value)) in response.headers.iter().enumerate() {
                        // Header values are bytes; anything that is not
                        // UTF-8 is read as Latin-1, as `fetch` does.
                        let value = match std::str::from_utf8(value) {
                            Ok(text) => text.to_owned(),
                            Err(_) => value.iter().map(|&byte| byte as char).collect(),
                        };
                        napi_set_element(env, headers, index as u32 * 2, string(env, name));
                        napi_set_element(env, headers, index as u32 * 2 + 1, string(env, &value));
                    }
                    let reason = http::StatusCode::from_u16(response.status)
                        .ok()
                        .and_then(|status| status.canonical_reason())
                        .unwrap_or("");
                    let arguments = [
                        null(env),
                        number(env, response.status as f64),
                        string(env, reason),
                        string(env, &response.url),
                        boolean(env, response.redirected),
                        headers,
                        body,
                    ];
                    invoke(env, function, &arguments);
                }
                Err(message) => invoke(env, function, &[error(env, &message)]),
            }
        }
        napi_delete_reference(env, done.0);
    })
}

/// `http.abort(id)`.
unsafe extern "C" fn abort(env: napi_env, info: napi_callback_info) -> napi_value {
    let [id] = arguments::<1>(env, info);
    let id = number_or(env, id, 0.0) as u32;
    PENDING.with(|pending| {
        if let Some(abandoned) = pending.borrow().1.get(&id) {
            abandoned.store(true, Ordering::Relaxed);
        }
    });
    undefined(env)
}

pub unsafe fn install(env: napi_env, host: napi_value) {
    let object = define_object(env, host, c"http");
    define_function(env, object, c"send", send);
    define_function(env, object, c"abort", abort);
    http_cache::install(env, object);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_redirect_locations() {
        let base = "http://a.test:8080/b/c/d;p?q#f";
        for (location, expected) in [
            ("https://x.test/y", "https://x.test/y"),
            ("//x.test/y?z", "http://x.test/y?z"),
            ("/g", "http://a.test:8080/g"),
            ("g", "http://a.test:8080/b/c/g"),
            ("./g/", "http://a.test:8080/b/c/g/"),
            ("../g", "http://a.test:8080/b/g"),
            ("../../../g", "http://a.test:8080/g"),
            ("?y", "http://a.test:8080/b/c/d;p?y"),
            ("", "http://a.test:8080/b/c/d;p?q"),
            ("#s", "http://a.test:8080/b/c/d;p?q"),
            ("g#s", "http://a.test:8080/b/c/g"),
            ("..", "http://a.test:8080/b/"),
            ("HTTP://X.test/./a/../b", "http://X.test/b"),
        ] {
            assert_eq!(resolve(base, location).as_deref(), Some(expected), "{location}");
        }
        assert_eq!(resolve("http://a.test", "g").as_deref(), Some("http://a.test/g"));
        for refused in ["ftp://x/y", "file:///etc/passwd", "javascript:alert(1)", "http://"] {
            assert_eq!(resolve(base, refused), None, "{refused}");
        }
    }

    #[test]
    fn origins_compare_scheme_host_and_port() {
        assert_eq!(origin("http://A.test/x"), origin("http://a.test:80/y"));
        assert_ne!(origin("http://a.test/"), origin("https://a.test/"));
        assert_ne!(origin("http://a.test/"), origin("http://a.test:81/"));
        assert_ne!(origin("http://a.test/"), origin("http://b.test/"));
    }

    #[test]
    fn test_limits_take_three_to_five_numbers() {
        assert_eq!(parse_limits("2000,2000,1500"), Some(vec![2000, 2000, 1500]));
        assert_eq!(parse_limits("1, 2, 3, 4"), Some(vec![1, 2, 3, 4]));
        assert_eq!(parse_limits("1,2,3,4,5"), Some(vec![1, 2, 3, 4, 5]));
        assert_eq!(parse_limits("1,2"), None);
        assert_eq!(parse_limits("1,2,3,4,5,6"), None);
        assert_eq!(parse_limits("1,x,3"), None);
    }
}
