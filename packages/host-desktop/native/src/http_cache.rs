//! `__solid.http.cache`: the HTTP cache of `__solid.http` (RFC 9111), a
//! private one for one app. Responses to GET requests are kept in memory and
//! on disk, so that a poster shown again or an answer asked for again does
//! not cross the network while it is fresh, and costs a conditional request
//! (a 304 and no body) when it is stale and has a validator.
//!
//! `cache.configure(id, { memoryBytes, diskBytes })`: the host calls it as
//! the app starts; until then nothing is cached. `id` is the app's id, as
//! `storage.rs` checks it; the disk tier lives in `<cache home>/<id>/http`,
//! so one app's cache never answers another's request. `cache.clear(done)`
//! empties both tiers. `cache.stats()`: what each holds and how many disk
//! writes are under way (`disk` is `null` before the first write has looked
//! at the directory).
//!
//! What is kept: responses with a status of 200, 203, 204, 300, 301, 308,
//! 404 or 410 that are fresh for a while or carry a validator (`ETag`,
//! `Last-Modified`), never `no-store` ones, never `Vary: *`, and for a
//! request with `Authorization` only those marked `public` or `s-maxage`.
//! Freshness is `max-age`, else `Expires` minus `Date`, else a tenth of the
//! time since `Last-Modified`, at most a day. Headers named by `Vary` take
//! part in the match, with the request's values; one variant is kept per
//! URL. A request that changes what a URL names (POST, PUT, DELETE, ...)
//! drops what was stored for it.
//!
//! Memory: the most recently used responses, up to `memoryBytes`, evicted
//! as one is added. Disk: one file per URL, named by a hash of it and
//! holding it, so a collision is a miss; written whole to a temporary file
//! that then takes the name, on the file pool, which also deletes the least
//! recently used files when the total passes `diskBytes`. A response larger
//! than an eighth of a tier's budget is not kept in it.
//!
//! Nothing runs between requests: no timer and no sweep. The directory is
//! read once, by the first write, on the file pool; until then a lookup
//! opens the one file its URL names. Reads happen on the request's own
//! thread, never on the JavaScript thread.

use crate::napi::*;
use crate::runtime::invoke;
use crate::storage;
use crate::worker::{self, Callback};
use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::PathBuf;
use std::ptr;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

/// Response header fields, names in lower case, values as sent.
pub type Headers = Vec<(String, Vec<u8>)>;

pub const DEFAULT_MEMORY_BYTES: u64 = 32 << 20;
pub const DEFAULT_DISK_BYTES: u64 = 256 << 20;
/// The longest a heuristic makes a response fresh for.
const MAX_HEURISTIC_SECONDS: u64 = 24 * 60 * 60;
/// What a cache may store without explicit freshness, as RFC 9110 lists
/// them, less 206 (no ranges here), 405, 414 and 501.
const STORABLE: [u16; 8] = [200, 203, 204, 300, 301, 308, 404, 410];
/// Fields that describe one connection, not the response (RFC 9110, 7.6.1).
const HOP_BY_HOP: [&str; 8] = [
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
];
/// Request fields that ask the server a question of their own: such a
/// request is sent as it is and its answer is not stored, as `fetch` does.
const OWN_QUESTION: [&str; 6] =
    ["if-match", "if-modified-since", "if-none-match", "if-range", "if-unmodified-since", "range"];

/// A request's cache mode, as `fetch` names them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// Fresh from the cache, stale revalidated, the answer stored.
    Default,
    /// The network only, and nothing stored or changed.
    NoStore,
    /// The network, and the answer stored.
    Reload,
    /// Revalidated when stored, the answer stored.
    NoCache,
    /// What is stored, fresh or stale; else the network.
    ForceCache,
    /// What is stored, fresh or stale; else an error, and nothing sent.
    OnlyIfCached,
}

impl Mode {
    pub fn parse(name: &str) -> Option<Mode> {
        Some(match name {
            "default" => Mode::Default,
            "no-store" => Mode::NoStore,
            "reload" => Mode::Reload,
            "no-cache" => Mode::NoCache,
            "force-cache" => Mode::ForceCache,
            "only-if-cached" => Mode::OnlyIfCached,
            _ => return None,
        })
    }

    /// What `fetch` adds to the request for the caches on the way (when the
    /// request has no such field).
    pub fn headers(self) -> &'static [(&'static str, &'static str)] {
        match self {
            Mode::NoStore | Mode::Reload => &[("pragma", "no-cache"), ("cache-control", "no-cache")],
            Mode::NoCache => &[("cache-control", "max-age=0")],
            _ => &[],
        }
    }
}

/// The mode a request in the `default` mode takes from its own fields: one
/// with a conditional or a range of its own passes through (as `fetch`
/// has it); `Cache-Control: no-store` stores nothing; `no-cache`,
/// `max-age=0` or `Pragma: no-cache` revalidate (RFC 9111, 5.2.1 and 5.4).
pub fn effective_mode(mode: Mode, request: &[(String, String)]) -> Mode {
    if mode != Mode::Default {
        return mode;
    }
    fn named<'a>(request: &'a [(String, String)], name: &'a str) -> impl Iterator<Item = &'a (String, String)> {
        request.iter().filter(move |(field, _)| field.eq_ignore_ascii_case(name))
    }
    let named = |name: &'static str| named(request, name);
    if OWN_QUESTION.iter().any(|&name| named(name).next().is_some()) {
        return Mode::NoStore;
    }
    let control = Directives::of(named("cache-control").map(|(_, value)| value.as_bytes()));
    let pragma = named("cache-control").next().is_none()
        && named("pragma").any(|(_, value)| value.split(',').any(|part| part.trim().eq_ignore_ascii_case("no-cache")));
    if control.no_store {
        Mode::NoStore
    } else if control.no_cache || control.max_age == Some(0) || pragma {
        Mode::NoCache
    } else {
        Mode::Default
    }
}

/// The `Cache-Control` directives this cache acts on.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Directives {
    pub no_store: bool,
    pub no_cache: bool,
    pub max_age: Option<u64>,
    pub s_maxage: bool,
    pub public: bool,
}

impl Directives {
    /// From every value of the field. A `max-age` that is not a number makes
    /// the response stale; given twice, the smaller counts.
    pub fn of<'a>(values: impl Iterator<Item = &'a [u8]>) -> Directives {
        let mut directives = Directives::default();
        for value in values {
            for part in list(value) {
                let (name, argument) = match part.split_once('=') {
                    Some((name, argument)) => (name.trim(), Some(argument.trim().trim_matches('"'))),
                    None => (part, None),
                };
                match name.to_ascii_lowercase().as_str() {
                    "no-store" => directives.no_store = true,
                    // `no-cache="field"` is taken as plain `no-cache`.
                    "no-cache" => directives.no_cache = true,
                    "public" => directives.public = true,
                    "s-maxage" => directives.s_maxage = true,
                    "max-age" => {
                        let seconds = argument.and_then(delta_seconds).unwrap_or(0);
                        directives.max_age = Some(directives.max_age.map_or(seconds, |given| given.min(seconds)));
                    }
                    _ => {}
                }
            }
        }
        directives
    }
}

/// The items of a comma-separated field value, trimmed; commas in quoted
/// strings do not separate.
fn list(value: &[u8]) -> Vec<&str> {
    let Ok(text) = std::str::from_utf8(value) else { return Vec::new() };
    let mut items = Vec::new();
    let (mut start, mut quoted, mut escaped) = (0, false, false);
    for (at, character) in text.char_indices() {
        match character {
            _ if escaped => escaped = false,
            '\\' if quoted => escaped = true,
            '"' => quoted = !quoted,
            ',' if !quoted => {
                items.push(text[start..at].trim());
                start = at + 1;
            }
            _ => {}
        }
    }
    items.push(text[start..].trim());
    items.retain(|item| !item.is_empty());
    items
}

/// A delta-seconds value; past `u64` it is the largest.
fn delta_seconds(text: &str) -> Option<u64> {
    if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some(text.parse().unwrap_or(u64::MAX))
}

/// An HTTP-date (RFC 9110, 5.6.7) in seconds since 1970, before which it
/// counts as 0: the IMF-fixdate `Sun, 06 Nov 1994 08:49:37 GMT`, and the
/// obsolete `Sunday, 06-Nov-94 08:49:37 GMT` and `Sun Nov  6 08:49:37 1994`.
pub fn parse_date(value: &[u8]) -> Option<u64> {
    let text = std::str::from_utf8(value).ok()?.trim();
    let (day, month, year, time) = match text.split_once(',') {
        Some((_, rest)) => {
            let parts: Vec<&str> = rest.split_whitespace().collect();
            match parts.as_slice() {
                [day, month, year, time, "GMT"] => (*day, *month, year.parse::<i64>().ok()?, *time),
                [date, time, "GMT"] => {
                    let mut pieces = date.split('-');
                    let (day, month, year) = (pieces.next()?, pieces.next()?, pieces.next()?);
                    let year: i64 = year.parse().ok()?;
                    // Two digits: 1970 to 2069.
                    let year = if year >= 100 {
                        year
                    } else if year < 70 {
                        2000 + year
                    } else {
                        1900 + year
                    };
                    (day, month, year, *time)
                }
                _ => return None,
            }
        }
        None => match text.split_whitespace().collect::<Vec<_>>().as_slice() {
            [_, month, day, time, year] => (*day, *month, year.parse().ok()?, *time),
            _ => return None,
        },
    };
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let month = MONTHS.iter().position(|name| name.eq_ignore_ascii_case(month))? as i64 + 1;
    let day: i64 = day.parse().ok().filter(|day| (1..=31).contains(day))?;
    let mut clock = time.split(':').map(|part| part.parse::<i64>().ok());
    let (hour, minute, second) = (clock.next()??, clock.next()??, clock.next()??);
    if clock.next().is_some() || hour > 23 || minute > 59 || second > 60 || hour < 0 || minute < 0 || second < 0 {
        return None;
    }
    // Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's
    // days_from_civil).
    let shifted = if month <= 2 { year - 1 } else { year };
    let era = shifted.div_euclid(400);
    let year_of_era = shifted - era * 400;
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = era * 146_097 + day_of_era - 719_468;
    Some((days * 86_400 + hour * 3600 + minute * 60 + second.min(59)).max(0) as u64)
}

/// The first value of a field.
pub fn field<'a>(headers: &'a Headers, name: &str) -> Option<&'a [u8]> {
    headers.iter().find(|(field, _)| field.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_slice())
}

fn directives(headers: &Headers) -> Directives {
    Directives::of(
        headers
            .iter()
            .filter(|(name, _)| name.eq_ignore_ascii_case("cache-control"))
            .map(|(_, value)| value.as_slice()),
    )
}

/// How long a response stays fresh, in seconds (RFC 9111, 4.2.1 and 4.2.2).
/// `response_time` stands in for a missing `Date`.
pub fn freshness_lifetime(status: u16, headers: &Headers, response_time: u64) -> u64 {
    if let Some(seconds) = directives(headers).max_age {
        return seconds;
    }
    let date = field(headers, "date").and_then(parse_date).unwrap_or(response_time);
    if let Some(expires) = field(headers, "expires") {
        // An invalid date, such as 0, is in the past.
        return parse_date(expires).map_or(0, |expires| expires.saturating_sub(date));
    }
    match field(headers, "last-modified").and_then(parse_date) {
        Some(modified) if STORABLE.contains(&status) => (date.saturating_sub(modified) / 10).min(MAX_HEURISTIC_SECONDS),
        _ => 0,
    }
}

/// How old a stored response is `now`, in seconds (RFC 9111, 4.2.3).
pub fn current_age(headers: &Headers, request_time: u64, response_time: u64, now: u64) -> u64 {
    let date = field(headers, "date").and_then(parse_date).unwrap_or(response_time);
    let age =
        field(headers, "age").and_then(|value| delta_seconds(std::str::from_utf8(value).ok()?.trim())).unwrap_or(0);
    let apparent = response_time.saturating_sub(date);
    let corrected = age.saturating_add(response_time.saturating_sub(request_time));
    apparent.max(corrected).saturating_add(now.saturating_sub(response_time))
}

/// The request's values of the fields the response varies on, one line per
/// field (`name` alone when the request has none, `name:value` when it has),
/// which a later request must match. `None` for `Vary: *`, which nothing
/// matches.
pub fn variant(response: &Headers, request: &[(String, String)]) -> Option<String> {
    let mut key = String::new();
    for (_, value) in response.iter().filter(|(name, _)| name.eq_ignore_ascii_case("vary")) {
        for name in list(value) {
            let name = name.to_ascii_lowercase();
            if name == "*" {
                return None;
            }
            key.push_str(&name);
            let values: Vec<&str> = request
                .iter()
                .filter(|(field, _)| field.eq_ignore_ascii_case(&name))
                .map(|(_, value)| value.trim())
                .collect();
            if !values.is_empty() {
                key.push(':');
                key.push_str(&values.join(", "));
            }
            key.push('\n');
        }
    }
    Some(key)
}

/// Whether a response to a GET request may be stored and is worth it:
/// fresh for a while, or with a validator to revalidate it by.
pub fn storable(status: u16, response: &Headers, request: &[(String, String)], response_time: u64) -> bool {
    let control = directives(response);
    let authorized = request.iter().any(|(name, _)| name.eq_ignore_ascii_case("authorization"));
    STORABLE.contains(&status)
        && !control.no_store
        && (!authorized || control.public || control.s_maxage)
        && variant(response, request).is_some()
        && ((!control.no_cache && freshness_lifetime(status, response, response_time) > 0)
            || field(response, "etag").is_some()
            || field(response, "last-modified").is_some())
}

/// Seconds since 1970 by the system's clock: stored responses outlive the
/// process, so their times are the wall clock's.
pub fn now_seconds() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs())
}

fn now_nanos() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_nanos() as u64)
}

/// A stored response.
#[derive(Clone)]
pub struct Entry {
    pub url: String,
    /// `variant`'s key for the request it answered.
    pub variant: String,
    pub status: u16,
    pub headers: Headers,
    pub body: Arc<Vec<u8>>,
    /// When it was asked for and when its headers came, seconds since 1970.
    pub request_time: u64,
    pub response_time: u64,
}

impl Entry {
    /// A response to store, without the fields of its connection.
    pub fn new(
        url: &str,
        variant: String,
        status: u16,
        headers: &Headers,
        body: Arc<Vec<u8>>,
        request_time: u64,
        response_time: u64,
    ) -> Entry {
        let headers = headers
            .iter()
            .filter(|(name, _)| !HOP_BY_HOP.contains(&name.to_ascii_lowercase().as_str()))
            .cloned()
            .collect();
        Entry { url: url.to_owned(), variant, status, headers, body, request_time, response_time }
    }

    /// What it costs a tier, roughly: the bytes of its file.
    fn size(&self) -> u64 {
        let fields: usize = self.headers.iter().map(|(name, value)| name.len() + value.len() + 8).sum();
        (64 + self.url.len() + self.variant.len() + fields + self.body.len()) as u64
    }

    /// Whether it may answer a request without asking the server.
    pub fn fresh(&self, now: u64) -> bool {
        !directives(&self.headers).no_cache
            && freshness_lifetime(self.status, &self.headers, self.response_time)
                > current_age(&self.headers, self.request_time, self.response_time, now)
    }

    /// The fields that make a request for it conditional: empty without a
    /// validator.
    pub fn conditions(&self) -> Vec<(String, String)> {
        let text = |value: &[u8]| String::from_utf8_lossy(value).into_owned();
        let mut conditions = Vec::new();
        if let Some(tag) = field(&self.headers, "etag") {
            conditions.push(("if-none-match".to_owned(), text(tag)));
        }
        if let Some(modified) = field(&self.headers, "last-modified") {
            conditions.push(("if-modified-since".to_owned(), text(modified)));
        }
        conditions
    }

    /// This response as a 304 confirmed it: the 304's fields replace its
    /// own (RFC 9111, 3.2), except those of the connection and of the body
    /// it does not carry, and its times are the 304's.
    pub fn refreshed(&self, not_modified: &Headers, request_time: u64, response_time: u64) -> Entry {
        let kept = |name: &str| {
            let name = name.to_ascii_lowercase();
            !HOP_BY_HOP.contains(&name.as_str())
                && !matches!(name.as_str(), "content-length" | "content-encoding" | "content-range")
        };
        let replaced: Vec<&(String, Vec<u8>)> = not_modified.iter().filter(|(name, _)| kept(name)).collect();
        let mut headers: Headers = self
            .headers
            .iter()
            .filter(|(name, _)| !replaced.iter().any(|(new, _)| new.eq_ignore_ascii_case(name)))
            .cloned()
            .collect();
        headers.extend(replaced.into_iter().cloned());
        Entry { headers, request_time, response_time, ..self.clone() }
    }

    /// Its file: a header of lengths and fields, then the body.
    fn encode_head(&self) -> Vec<u8> {
        let mut head = MAGIC.to_vec();
        let mut text = |bytes: &[u8]| {
            head.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
            head.extend_from_slice(bytes);
        };
        text(self.url.as_bytes());
        text(self.variant.as_bytes());
        for (name, value) in &self.headers {
            text(name.as_bytes());
            text(value);
        }
        // An empty name ends the fields.
        text(b"");
        head.extend_from_slice(&self.status.to_le_bytes());
        head.extend_from_slice(&self.request_time.to_le_bytes());
        head.extend_from_slice(&self.response_time.to_le_bytes());
        head.extend_from_slice(&(self.body.len() as u64).to_le_bytes());
        head
    }

    /// A file's response; `None` when it is not one whole.
    fn decode(mut bytes: Vec<u8>) -> Option<Entry> {
        let mut at = MAGIC.len();
        if !bytes.starts_with(MAGIC) {
            return None;
        }
        let take = |at: &mut usize, length: usize| -> Option<std::ops::Range<usize>> {
            let range = *at..at.checked_add(length)?;
            (range.end <= bytes.len()).then(|| {
                *at = range.end;
                range
            })
        };
        let number = |at: &mut usize, length: usize| -> Option<u64> {
            let range = take(at, length)?;
            Some(bytes[range].iter().rev().fold(0u64, |value, &byte| value << 8 | byte as u64))
        };
        let text = |at: &mut usize| -> Option<Vec<u8>> {
            let length = number(at, 4)? as usize;
            Some(bytes[take(at, length)?].to_vec())
        };
        let url = String::from_utf8(text(&mut at)?).ok()?;
        let variant = String::from_utf8(text(&mut at)?).ok()?;
        let mut headers = Vec::new();
        loop {
            let name = String::from_utf8(text(&mut at)?).ok()?;
            if name.is_empty() {
                break;
            }
            headers.push((name, text(&mut at)?));
        }
        let status = number(&mut at, 2)? as u16;
        let request_time = number(&mut at, 8)?;
        let response_time = number(&mut at, 8)?;
        let length = number(&mut at, 8)?;
        if bytes.len() - at != length as usize {
            return None;
        }
        // The body moves to the front of the buffer, which becomes it.
        bytes.drain(..at);
        Some(Entry { url, variant, status, headers, body: Arc::new(bytes), request_time, response_time })
    }
}

const MAGIC: &[u8] = b"solid-http-cache 1\n";

/// A file's name for a URL: its 64-bit FNV-1a hash, which stays the same
/// from one build to the next (std's hasher may not).
fn file_name(url: &str) -> String {
    let hash =
        url.bytes().fold(0xcbf2_9ce4_8422_2325u64, |hash, byte| (hash ^ byte as u64).wrapping_mul(0x100_0000_01b3));
    format!("{hash:016x}")
}

/// The memory tier: entries by URL, and the order they were used in.
#[derive(Default)]
struct Memory {
    entries: HashMap<String, (Entry, u64)>,
    order: BTreeMap<u64, String>,
    bytes: u64,
    clock: u64,
}

impl Memory {
    fn remove(&mut self, url: &str) {
        if let Some((entry, used)) = self.entries.remove(url) {
            self.order.remove(&used);
            self.bytes -= entry.size();
        }
    }

    fn get(&mut self, url: &str) -> Option<Entry> {
        self.clock += 1;
        let (entry, used) = self.entries.get_mut(url)?;
        self.order.remove(used);
        *used = self.clock;
        self.order.insert(self.clock, url.to_owned());
        Some(entry.clone())
    }

    fn put(&mut self, entry: Entry, budget: u64) {
        self.remove(&entry.url);
        let size = entry.size();
        if size > budget / 8 {
            return;
        }
        self.clock += 1;
        self.bytes += size;
        self.order.insert(self.clock, entry.url.clone());
        self.entries.insert(entry.url.clone(), (entry, self.clock));
        while self.bytes > budget {
            let Some((_, oldest)) = self.order.pop_first() else { break };
            if let Some((entry, _)) = self.entries.remove(&oldest) {
                self.bytes -= entry.size();
            }
        }
    }
}

/// The disk tier's files as the first write found them and the writes and
/// reads since: their sizes and when each was last used.
#[derive(Default)]
struct Index {
    built: bool,
    files: HashMap<String, (u64, u64)>,
    total: u64,
}

struct Disk {
    directory: PathBuf,
    budget: u64,
    index: Mutex<Index>,
    /// Advanced by `clear`: a write queued before it is dropped.
    generation: AtomicU64,
    /// Writes queued or under way.
    writing: AtomicUsize,
    /// The index's bytes and files once it is built (`u64::MAX` before), for
    /// `stats` on the JavaScript thread, which must not wait for the index.
    published: (AtomicU64, AtomicU64),
}

impl Disk {
    fn publish(&self, index: &Index) {
        if index.built {
            self.published.0.store(index.total, Ordering::Relaxed);
            self.published.1.store(index.files.len() as u64, Ordering::Relaxed);
        }
    }

    /// The stored response for `url`, read on the caller's thread.
    fn read(&self, url: &str) -> Option<Entry> {
        let name = file_name(url);
        let bytes = std::fs::read(self.directory.join(&name)).ok()?;
        let size = bytes.len() as u64;
        let entry = Entry::decode(bytes).filter(|entry| entry.url == url)?;
        let mut index = self.index.lock().unwrap();
        let built = index.built;
        let file = index.files.entry(name).or_insert((0, 0));
        let added = file.0 == 0;
        *file = (size, now_nanos());
        if built && added {
            index.total += size;
            self.publish(&index);
        }
        Some(entry)
    }

    /// Marks the file of `url` used now, as a hit in memory uses it: else
    /// the responses used most, which memory answers, would look the oldest
    /// on disk and go first. Skipped while a write holds the index, so that
    /// an answer from memory never waits for the disk.
    fn touch(&self, url: &str) {
        if let Ok(mut index) = self.index.try_lock() {
            if let Some(file) = index.files.get_mut(&file_name(url)) {
                file.1 = now_nanos();
            }
        }
    }

    /// Reads the directory into the index: the sizes of the files, and their
    /// modification times as when they were last used, unless read since.
    /// Temporary files a crash left are deleted.
    fn build(&self, index: &mut Index) {
        let touched = std::mem::take(&mut index.files);
        *index = Index { built: true, ..Index::default() };
        let Ok(listing) = std::fs::read_dir(&self.directory) else { return };
        for item in listing.flatten() {
            let name = item.file_name().to_string_lossy().into_owned();
            if name.ends_with(".tmp") {
                let _ = std::fs::remove_file(item.path());
                continue;
            }
            let Ok(metadata) = item.metadata() else { continue };
            if name.len() != 16 || !metadata.is_file() {
                continue;
            }
            let modified = metadata.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok());
            let used =
                touched.get(&name).map_or(0, |file| file.1).max(modified.map_or(0, |since| since.as_nanos() as u64));
            index.total += metadata.len();
            index.files.insert(name, (metadata.len(), used));
        }
    }

    /// Writes `entry` (on the file pool), then deletes the least recently
    /// used files until the tier is within its budget.
    fn write(&self, entry: &Entry, generation: u64) {
        let mut index = self.index.lock().unwrap();
        if generation != self.generation.load(Ordering::Relaxed) {
            return;
        }
        if !index.built {
            self.build(&mut index);
        }
        let name = file_name(&entry.url);
        let path = self.directory.join(&name);
        let temporary = self.directory.join(format!("{name}.{}.tmp", std::process::id()));
        let head = entry.encode_head();
        let written = std::fs::create_dir_all(&self.directory)
            .and_then(|()| std::fs::File::create(&temporary))
            .and_then(|mut file| {
                file.write_all(&head)?;
                file.write_all(&entry.body)
            })
            .and_then(|()| std::fs::rename(&temporary, &path));
        if written.is_err() {
            let _ = std::fs::remove_file(&temporary);
            return self.publish(&index);
        }
        let size = (head.len() + entry.body.len()) as u64;
        if let Some((before, _)) = index.files.insert(name.clone(), (size, now_nanos())) {
            index.total -= before;
        }
        index.total += size;
        while index.total > self.budget {
            let oldest = index.files.iter().filter(|(file, _)| **file != name).min_by_key(|(_, (_, used))| *used);
            let Some((oldest, &(size, _))) = oldest else { break };
            let oldest = oldest.clone();
            let _ = std::fs::remove_file(self.directory.join(&oldest));
            index.files.remove(&oldest);
            index.total -= size;
        }
        self.publish(&index);
    }

    fn remove(&self, url: &str) {
        let name = file_name(url);
        let mut index = self.index.lock().unwrap();
        let _ = std::fs::remove_file(self.directory.join(&name));
        if let Some((size, _)) = index.files.remove(&name) {
            if index.built {
                index.total -= size;
            }
        }
        self.publish(&index);
    }

    /// Deletes every file of the tier.
    fn clear(&self) -> Result<(), String> {
        let mut index = self.index.lock().unwrap();
        *index = Index { built: true, ..Index::default() };
        self.publish(&index);
        let listing = match std::fs::read_dir(&self.directory) {
            Ok(listing) => listing,
            Err(reason) if reason.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(reason) => return Err(format!("Cannot clear {}: {reason}", self.directory.display())),
        };
        for item in listing.flatten() {
            if item.file_type().is_ok_and(|kind| kind.is_file()) {
                std::fs::remove_file(item.path())
                    .map_err(|reason| format!("Cannot clear {}: {reason}", self.directory.display()))?;
            }
        }
        Ok(())
    }
}

/// One app's cache: both tiers.
pub struct Cache {
    memory_budget: u64,
    memory: Mutex<Memory>,
    disk: Option<Arc<Disk>>,
}

impl Cache {
    fn new(directory: Option<PathBuf>, memory_budget: u64, disk_budget: u64) -> Cache {
        let disk = directory.filter(|_| disk_budget > 0).map(|directory| {
            Arc::new(Disk {
                directory,
                budget: disk_budget,
                index: Mutex::new(Index::default()),
                generation: AtomicU64::new(0),
                writing: AtomicUsize::new(0),
                published: (AtomicU64::new(u64::MAX), AtomicU64::new(u64::MAX)),
            })
        });
        Cache { memory_budget, memory: Mutex::new(Memory::default()), disk }
    }

    /// The stored response for `url` that matches the request's fields, from
    /// memory or else from disk (which then keeps it in memory too).
    pub fn lookup(&self, url: &str, request: &[(String, String)]) -> Option<Entry> {
        let matches = |entry: &Entry| variant(&entry.headers, request).as_deref() == Some(entry.variant.as_str());
        let hit = self.memory.lock().unwrap().get(url);
        if let Some(entry) = hit {
            if let Some(disk) = &self.disk {
                disk.touch(url);
            }
            return matches(&entry).then_some(entry);
        }
        let entry = self.disk.as_ref()?.read(url).filter(matches)?;
        self.memory.lock().unwrap().put(entry.clone(), self.memory_budget);
        Some(entry)
    }

    /// Keeps `entry` in memory now and on disk soon, on the file pool.
    pub fn store(&self, entry: Entry) {
        self.memory.lock().unwrap().put(entry.clone(), self.memory_budget);
        let Some(disk) = &self.disk else { return };
        if entry.size() > disk.budget / 8 {
            // Too large to keep; what was kept for the URL is out of date.
            return self.remove_from_disk(&entry.url);
        }
        let generation = disk.generation.load(Ordering::Relaxed);
        disk.writing.fetch_add(1, Ordering::Relaxed);
        let disk = disk.clone();
        worker::submit_waiting_optional(move || {
            disk.write(&entry, generation);
            disk.writing.fetch_sub(1, Ordering::Relaxed);
            None
        });
    }

    /// Forgets what is stored for `url`.
    pub fn remove(&self, url: &str) {
        self.memory.lock().unwrap().remove(url);
        self.remove_from_disk(url);
    }

    fn remove_from_disk(&self, url: &str) {
        let Some(disk) = self.disk.clone() else { return };
        let url = url.to_owned();
        disk.writing.fetch_add(1, Ordering::Relaxed);
        worker::submit_waiting_optional(move || {
            disk.remove(&url);
            disk.writing.fetch_sub(1, Ordering::Relaxed);
            None
        });
    }
}

/// The cache `configure` made, if it was called.
static ACTIVE: Mutex<Option<Arc<Cache>>> = Mutex::new(None);

pub fn active() -> Option<Arc<Cache>> {
    ACTIVE.lock().unwrap().clone()
}

/// A budget in bytes from a JavaScript number: `fallback` when absent.
unsafe fn budget(env: napi_env, options: napi_value, name: &std::ffi::CStr, fallback: u64) -> Result<u64, String> {
    const NAPI_OBJECT: i32 = 6;
    let mut kind = NAPI_UNDEFINED;
    napi_typeof(env, options, &mut kind);
    if kind == NAPI_UNDEFINED || kind == NAPI_NULL {
        return Ok(fallback);
    }
    if kind != NAPI_OBJECT {
        return Err("http.cache.configure: the options must be an object".to_owned());
    }
    let mut value = ptr::null_mut();
    napi_get_named_property(env, options, name.as_ptr(), &mut value);
    napi_typeof(env, value, &mut kind);
    if kind == NAPI_UNDEFINED {
        return Ok(fallback);
    }
    let bytes = number_or(env, value, f64::NAN);
    if kind != NAPI_NUMBER || !(bytes >= 0.0) || !bytes.is_finite() {
        return Err(format!("http.cache.configure: {} must be a number of bytes, 0 or more", name.to_string_lossy()));
    }
    Ok(bytes as u64)
}

/// `cache.configure(id, { memoryBytes, diskBytes })`.
unsafe extern "C" fn configure(env: napi_env, info: napi_callback_info) -> napi_value {
    let [id, options] = arguments::<2>(env, info);
    let Some(id) = string_argument(env, id).filter(|id| storage::valid_id(id)) else {
        return throw(
            env,
            "http.cache.configure: the id must be an application id: letters, digits, \".\", \"_\" and \"-\"",
        );
    };
    let budgets = budget(env, options, c"memoryBytes", DEFAULT_MEMORY_BYTES)
        .and_then(|memory| Ok((memory, budget(env, options, c"diskBytes", DEFAULT_DISK_BYTES)?)));
    let (memory, disk) = match budgets {
        Ok(budgets) => budgets,
        Err(message) => return throw(env, &message),
    };
    let directory = storage::cache_home().map(|home| home.join(&id).join("http"));
    *ACTIVE.lock().unwrap() = Some(Arc::new(Cache::new(directory, memory, disk)));
    undefined(env)
}

/// `cache.clear(done)`: `done(error)` once both tiers are empty.
unsafe extern "C" fn clear(env: napi_env, info: napi_callback_info) -> napi_value {
    let [done] = arguments::<1>(env, info);
    let mut kind = NAPI_UNDEFINED;
    napi_typeof(env, done, &mut kind);
    if kind != NAPI_FUNCTION {
        return throw(env, "http.cache.clear: the argument must be a callback");
    }
    let tiers = active().map(|cache| {
        let memory = std::mem::take(&mut *cache.memory.lock().unwrap());
        if let Some(disk) = &cache.disk {
            disk.generation.fetch_add(1, Ordering::Relaxed);
        }
        (memory, cache.disk.clone())
    });
    let done = Callback(reference(env, done));
    worker::submit_waiting(move || {
        // The memory tier's bytes are freed here, not on the JavaScript thread.
        let result = match tiers {
            Some((memory, disk)) => {
                drop(memory);
                disk.map_or(Ok(()), |disk| disk.clear())
            }
            None => Ok(()),
        };
        Box::new(move |env| {
            let done = done;
            let function = dereference(env, done.0);
            match result {
                Ok(()) => invoke(env, function, &[null(env)]),
                Err(message) => invoke(env, function, &[error(env, &message)]),
            }
            napi_delete_reference(env, done.0);
        })
    });
    undefined(env)
}

/// `cache.stats()`: `{ memory: { bytes, entries }, disk: { bytes, entries } | null, writing }`.
unsafe extern "C" fn stats(env: napi_env, _info: napi_callback_info) -> napi_value {
    let object = |pairs: &[(&std::ffi::CStr, f64)]| {
        let mut object = ptr::null_mut();
        napi_create_object(env, &mut object);
        for (name, value) in pairs {
            napi_set_named_property(env, object, name.as_ptr(), number(env, *value));
        }
        object
    };
    let cache = active();
    let (bytes, entries) = cache.as_ref().map_or((0, 0), |cache| {
        let memory = cache.memory.lock().unwrap();
        (memory.bytes, memory.entries.len())
    });
    let result = object(&[(c"writing", 0.0)]);
    napi_set_named_property(
        env,
        result,
        c"memory".as_ptr(),
        object(&[(c"bytes", bytes as f64), (c"entries", entries as f64)]),
    );
    let mut disk = null(env);
    if let Some(tier) = cache.as_ref().and_then(|cache| cache.disk.as_ref()) {
        napi_set_named_property(
            env,
            result,
            c"writing".as_ptr(),
            number(env, tier.writing.load(Ordering::Relaxed) as f64),
        );
        let (bytes, entries) = (tier.published.0.load(Ordering::Relaxed), tier.published.1.load(Ordering::Relaxed));
        if bytes != u64::MAX {
            disk = object(&[(c"bytes", bytes as f64), (c"entries", entries as f64)]);
        }
    }
    napi_set_named_property(env, result, c"disk".as_ptr(), disk);
    result
}

pub unsafe fn install(env: napi_env, http: napi_value) {
    let object = define_object(env, http, c"cache");
    define_function(env, object, c"configure", configure);
    define_function(env, object, c"clear", clear);
    define_function(env, object, c"stats", stats);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&str, &str)]) -> Headers {
        pairs.iter().map(|(name, value)| (name.to_string(), value.as_bytes().to_vec())).collect()
    }

    fn request(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect()
    }

    const DATE: &str = "Sun, 06 Nov 1994 08:49:37 GMT";
    const AT: u64 = 784_111_777;

    #[test]
    fn reads_the_three_date_formats() {
        assert_eq!(parse_date(DATE.as_bytes()), Some(AT));
        assert_eq!(parse_date(b"Sunday, 06-Nov-94 08:49:37 GMT"), Some(AT));
        assert_eq!(parse_date(b"Sun Nov  6 08:49:37 1994"), Some(AT));
        assert_eq!(parse_date(b"Thu, 01 Jan 1970 00:00:00 GMT"), Some(0));
        assert_eq!(parse_date(b"Tue, 29 Feb 2028 23:59:59 GMT"), Some(1_835_481_599));
        for invalid in [
            "0",
            "-1",
            "",
            "Sun, 06 Nov 1994 08:49:37 PST",
            "Sun, 06 Foo 1994 08:49:37 GMT",
            "Sun, 06 Nov 1994 25:00:00 GMT",
        ] {
            assert_eq!(parse_date(invalid.as_bytes()), None, "{invalid}");
        }
    }

    #[test]
    fn reads_directives() {
        let read = |value: &str| Directives::of(std::iter::once(value.as_bytes()));
        assert_eq!(read("max-age=60, public"), Directives { max_age: Some(60), public: true, ..Directives::default() });
        assert_eq!(read("No-Store"), Directives { no_store: true, ..Directives::default() });
        assert_eq!(read("no-cache=\"set-cookie, x\", max-age=\"5\"").no_cache, true);
        assert_eq!(read("no-cache=\"set-cookie, x\", max-age=\"5\"").max_age, Some(5));
        // A value that is not a number is stale; the smaller of two counts.
        assert_eq!(read("max-age=soon").max_age, Some(0));
        assert_eq!(read("max-age=600, max-age=60").max_age, Some(60));
        assert_eq!(read("s-maxage=10").s_maxage, true);
    }

    #[test]
    fn freshness_comes_from_max_age_then_expires_then_last_modified() {
        let lifetime = |pairs: &[(&str, &str)]| freshness_lifetime(200, &headers(pairs), AT);
        assert_eq!(lifetime(&[("cache-control", "max-age=60"), ("expires", "Sun, 06 Nov 1994 09:49:37 GMT")]), 60);
        assert_eq!(lifetime(&[("date", DATE), ("expires", "Sun, 06 Nov 1994 09:49:37 GMT")]), 3600);
        // Without a Date, the time the response came.
        assert_eq!(lifetime(&[("expires", "Sun, 06 Nov 1994 08:50:37 GMT")]), 60);
        assert_eq!(lifetime(&[("date", DATE), ("expires", "0")]), 0);
        // A tenth of the time since the change, at most a day.
        assert_eq!(lifetime(&[("date", DATE), ("last-modified", "Sun, 06 Nov 1994 07:49:37 GMT")]), 360);
        assert_eq!(
            lifetime(&[("date", DATE), ("last-modified", "Sun, 06 Nov 1980 07:49:37 GMT")]),
            MAX_HEURISTIC_SECONDS
        );
        assert_eq!(lifetime(&[("date", DATE)]), 0);
        assert_eq!(freshness_lifetime(500, &headers(&[("date", DATE), ("last-modified", DATE)]), AT), 0);
    }

    #[test]
    fn age_counts_the_age_field_the_trip_and_the_time_stored() {
        let stored = headers(&[("date", DATE), ("age", "30")]);
        // Asked 2 s before it came, 100 s ago.
        assert_eq!(current_age(&stored, AT - 2, AT, AT + 100), 132);
        // A Date behind the time it came makes it older.
        assert_eq!(current_age(&headers(&[("date", DATE)]), AT + 50, AT + 50, AT + 60), 60);
        let entry = Entry::new(
            "http://a/",
            String::new(),
            200,
            &headers(&[("date", DATE), ("cache-control", "max-age=60")]),
            Arc::new(Vec::new()),
            AT,
            AT,
        );
        assert!(entry.fresh(AT + 59));
        assert!(!entry.fresh(AT + 60));
    }

    #[test]
    fn decides_what_is_stored() {
        let store = |status, response: &[(&str, &str)], asked: &[(&str, &str)]| {
            storable(status, &headers(response), &request(asked), AT)
        };
        assert!(store(200, &[("cache-control", "max-age=60")], &[]));
        assert!(store(404, &[("cache-control", "max-age=60")], &[]));
        assert!(!store(500, &[("cache-control", "max-age=60")], &[]));
        assert!(!store(206, &[("cache-control", "max-age=60")], &[]));
        assert!(!store(200, &[("cache-control", "max-age=60, no-store")], &[]));
        assert!(!store(200, &[("cache-control", "max-age=60"), ("vary", "accept, *")], &[]));
        // Nothing to go by: neither fresh nor revalidatable.
        assert!(!store(200, &[], &[]));
        assert!(!store(200, &[("cache-control", "no-cache")], &[]));
        assert!(store(200, &[("cache-control", "no-cache"), ("etag", "\"1\"")], &[]));
        assert!(store(200, &[("last-modified", DATE)], &[]));
        // A request with credentials: only what is meant for anyone.
        assert!(!store(200, &[("cache-control", "max-age=60")], &[("Authorization", "Bearer x")]));
        assert!(store(200, &[("cache-control", "max-age=60, public")], &[("authorization", "Bearer x")]));
        assert!(store(200, &[("cache-control", "s-maxage=60, max-age=60")], &[("authorization", "Bearer x")]));
        // s-maxage is for shared caches: it makes nothing fresh here.
        assert!(!store(200, &[("cache-control", "s-maxage=60")], &[]));
    }

    #[test]
    fn vary_puts_the_request_fields_in_the_key() {
        let response = headers(&[("vary", "Accept-Language, x-tv"), ("vary", "accept")]);
        let key = |asked: &[(&str, &str)]| variant(&response, &request(asked));
        assert_eq!(key(&[]).unwrap(), "accept-language\nx-tv\naccept\n");
        assert_eq!(
            key(&[("Accept-Language", " fr "), ("accept", "a"), ("accept", "b")]).unwrap(),
            "accept-language:fr\nx-tv\naccept:a, b\n"
        );
        // Absent and empty differ.
        assert_ne!(key(&[("x-tv", "")]), key(&[]));
        assert_eq!(variant(&headers(&[("vary", "*")]), &[]), None);
        assert_eq!(variant(&headers(&[]), &request(&[("accept", "x")])).unwrap(), "");
    }

    #[test]
    fn request_fields_choose_the_mode() {
        let mode = |asked: &[(&str, &str)]| effective_mode(Mode::Default, &request(asked));
        assert_eq!(mode(&[]), Mode::Default);
        assert_eq!(mode(&[("If-None-Match", "\"1\"")]), Mode::NoStore);
        assert_eq!(mode(&[("range", "bytes=0-1")]), Mode::NoStore);
        assert_eq!(mode(&[("cache-control", "no-store")]), Mode::NoStore);
        assert_eq!(mode(&[("cache-control", "no-cache")]), Mode::NoCache);
        assert_eq!(mode(&[("cache-control", "max-age=0")]), Mode::NoCache);
        assert_eq!(mode(&[("pragma", "no-cache")]), Mode::NoCache);
        // Pragma counts only without Cache-Control.
        assert_eq!(mode(&[("pragma", "no-cache"), ("cache-control", "max-age=5")]), Mode::Default);
        // A mode the app chose is kept.
        assert_eq!(effective_mode(Mode::ForceCache, &request(&[("if-none-match", "x")])), Mode::ForceCache);
        assert_eq!(Mode::parse("only-if-cached"), Some(Mode::OnlyIfCached));
        assert_eq!(Mode::parse("bogus"), None);
    }

    #[test]
    fn a_304_refreshes_the_stored_fields() {
        let entry = Entry::new(
            "http://a/",
            String::new(),
            200,
            &headers(&[("etag", "\"1\""), ("content-length", "3"), ("x-a", "old"), ("transfer-encoding", "chunked")]),
            Arc::new(b"abc".to_vec()),
            1,
            2,
        );
        // Connection fields are not stored.
        assert_eq!(field(&entry.headers, "transfer-encoding"), None);
        assert_eq!(entry.conditions(), vec![("if-none-match".to_owned(), "\"1\"".to_owned())]);
        let fresh = entry.refreshed(
            &headers(&[("X-A", "new"), ("content-length", "0"), ("cache-control", "max-age=9")]),
            10,
            11,
        );
        assert_eq!(field(&fresh.headers, "x-a"), Some(&b"new"[..]));
        assert_eq!(field(&fresh.headers, "content-length"), Some(&b"3"[..]));
        assert_eq!(field(&fresh.headers, "cache-control"), Some(&b"max-age=9"[..]));
        assert_eq!(
            (fresh.status, fresh.body.as_slice(), fresh.request_time, fresh.response_time),
            (200, &b"abc"[..], 10, 11)
        );
    }

    #[test]
    fn files_hold_a_response_whole() {
        let entry = Entry::new(
            "http://a/é?x=1",
            "accept:x\n".into(),
            404,
            &headers(&[("a", "1"), ("b", "")]),
            Arc::new(vec![0, 1, 2, 255]),
            7,
            8,
        );
        let mut file = entry.encode_head();
        file.extend_from_slice(&entry.body);
        let read = Entry::decode(file.clone()).unwrap();
        assert_eq!(
            (read.url.as_str(), read.variant.as_str(), read.status, read.headers.clone(), read.body.as_slice()),
            ("http://a/é?x=1", "accept:x\n", 404, entry.headers.clone(), &[0u8, 1, 2, 255][..])
        );
        assert_eq!((read.request_time, read.response_time), (7, 8));
        // Cut short or grown: not a response.
        assert!(Entry::decode(file[..file.len() - 1].to_vec()).is_none());
        assert!(Entry::decode([file.as_slice(), b"x"].concat()).is_none());
        assert!(Entry::decode(file[..20].to_vec()).is_none());
        assert_eq!(file_name("http://a/"), file_name("http://a/"));
        assert_ne!(file_name("http://a/"), file_name("http://b/"));
        assert_eq!(file_name("").len(), 16);
    }

    fn disk(directory: &std::path::Path, budget: u64) -> Disk {
        Disk {
            directory: directory.to_owned(),
            budget,
            index: Mutex::new(Index::default()),
            generation: AtomicU64::new(0),
            writing: AtomicUsize::new(0),
            published: (AtomicU64::new(u64::MAX), AtomicU64::new(u64::MAX)),
        }
    }

    #[test]
    fn disk_keeps_the_most_recently_used_within_its_budget() {
        let directory = std::env::temp_dir().join(format!("solid-http-cache-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        let entry = |url: &str| Entry::new(url, String::new(), 200, &Vec::new(), Arc::new(vec![7; 1000]), 1, 2);
        let size = {
            let one = entry("http://a/0");
            (one.encode_head().len() + one.body.len()) as u64
        };
        let tier = disk(&directory, size * 4);
        // Nothing is read before the first write.
        assert_eq!(tier.published.0.load(Ordering::Relaxed), u64::MAX);
        for i in 0..4 {
            tier.write(&entry(&format!("http://a/{i}")), 0);
            // Apart by more than the file system's clock tick.
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        // Read: now the most recently used.
        assert_eq!(tier.read("http://a/0").unwrap().body.len(), 1000);
        tier.write(&entry("http://a/4"), 0);
        let kept = |tier: &Disk| (0..7).filter(|i| tier.read(&format!("http://a/{i}")).is_some()).collect::<Vec<_>>();
        assert_eq!(kept(&tier), [0, 2, 3, 4]);
        assert_eq!((tier.published.0.load(Ordering::Relaxed), tier.published.1.load(Ordering::Relaxed)), (size * 4, 4));
        // A write queued before a clear is dropped.
        tier.write(&entry("http://a/5"), 1);
        assert!(tier.read("http://a/5").is_none());

        // Another process: the index is built from the directory by its first
        // write, which deletes what a crash left; a file cut short is a miss.
        std::fs::write(directory.join(format!("{}.1.tmp", file_name("http://a/9"))), b"partial").unwrap();
        let path = directory.join(file_name("http://a/2"));
        let whole = std::fs::read(&path).unwrap();
        std::fs::write(&path, &whole[..whole.len() - 1]).unwrap();
        let again = disk(&directory, size * 4);
        assert!(again.read("http://a/2").is_none());
        // The oldest file, read before the index is built.
        assert!(again.read("http://a/0").is_some());
        again.write(&entry("http://a/6"), 0);
        let names: Vec<String> = std::fs::read_dir(&directory)
            .unwrap()
            .map(|item| item.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert!(names.iter().all(|name| name.len() == 16), "{names:?}");
        // Over the budget: the least recently used went, 3, and not 0, which
        // this process read (2, cut short, is there and not used).
        assert_eq!(kept(&again), [0, 4, 6]);

        again.clear().unwrap();
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 0);
        assert_eq!(again.published.0.load(Ordering::Relaxed), 0);
        std::fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn a_hit_in_memory_keeps_the_file_on_disk() {
        let directory = std::env::temp_dir().join(format!("solid-http-cache-touch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        let entry = |i: usize| {
            Entry::new(
                &format!("http://a/{i}"),
                String::new(),
                200,
                &headers(&[("cache-control", "max-age=600")]),
                Arc::new(vec![7; 1000]),
                1,
                2,
            )
        };
        let size = {
            let one = entry(0);
            (one.encode_head().len() + one.body.len()) as u64
        };
        // Nine files (a response may take an eighth at most).
        let cache = Cache::new(Some(directory.clone()), 1 << 20, size * 9);
        let disk = cache.disk.clone().unwrap();
        let settle = || {
            while disk.writing.load(Ordering::Relaxed) > 0 {
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
        };
        for i in 0..9 {
            cache.store(entry(i));
            settle();
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        // From memory, the most recently used: the disk must know it.
        assert!(cache.lookup("http://a/0", &[]).is_some());
        cache.store(entry(9));
        settle();
        let kept = (0..10).filter(|i| disk.read(&format!("http://a/{i}")).is_some()).collect::<Vec<_>>();
        assert_eq!(kept, [0, 2, 3, 4, 5, 6, 7, 8, 9]);
        std::fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn memory_keeps_the_most_recently_used_within_its_budget() {
        let entry =
            |url: &str, bytes: usize| Entry::new(url, String::new(), 200, &Vec::new(), Arc::new(vec![0; bytes]), 0, 0);
        let mut memory = Memory::default();
        let budget = 8 * 1100;
        for url in ["a", "b", "c", "d", "e", "f", "g", "h", "i"] {
            memory.put(entry(url, 1000), budget);
            if url == "c" {
                // Used again: now the most recent.
                assert!(memory.get("a").is_some());
            }
        }
        assert!(memory.bytes <= budget);
        assert!(memory.get("a").is_some() && memory.get("i").is_some());
        assert!(memory.get("b").is_none());
        // Larger than an eighth of the budget: not kept, and the old one goes.
        memory.put(entry("i", 2000), budget);
        assert!(memory.get("i").is_none());
        let total: u64 = memory.entries.values().map(|(entry, _)| entry.size()).sum();
        assert_eq!(memory.bytes, total);
    }
}
