//! Frame statistics for tools outside the process (the device lab), opt-in.
//!
//! With `SOLID_DESKTOP_STATS=1` the loop records how far apart the frames of
//! an animation are and what each frame cost, and one line
//!
//!   SOLID_STATS {"ms":..,"wakeups":..,"frames":..,"presents":..,"missed":..,"periodMs":..,"intervalMs":{..},"workMs":{..}}
//!
//! goes to standard output on SIGUSR1 (Unix) and as the process exits. Each
//! line covers the time since the previous one, which it then starts again.
//! The signal is waited for on a thread of its own, so asking does not wake
//! the loop. Without the variable nothing is recorded, no thread is started
//! and no signal is touched.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

static ENABLED: AtomicBool = AtomicBool::new(false);
static STATS: Mutex<Stats> = Mutex::new(Stats::new());

/// Tenths of a millisecond up to 100 ms; the last bucket holds the rest.
const BUCKETS: usize = 1000;

struct Histogram {
    counts: [u32; BUCKETS],
    count: u32,
    max_ns: u64,
}

impl Histogram {
    const fn new() -> Self {
        Histogram { counts: [0; BUCKETS], count: 0, max_ns: 0 }
    }

    fn add(&mut self, ns: u64) {
        self.counts[((ns / 100_000) as usize).min(BUCKETS - 1)] += 1;
        self.count += 1;
        self.max_ns = self.max_ns.max(ns);
    }

    /// The upper edge of the bucket the `p`-th fraction falls in, in ms.
    /// The last bucket has no upper edge: the largest value stands for it.
    fn percentile(&self, p: f64) -> f64 {
        let max = self.max_ns as f64 / 1e6;
        let rank = ((p * self.count as f64).ceil() as u32).max(1);
        let mut seen = 0;
        for (index, count) in self.counts[..BUCKETS - 1].iter().enumerate() {
            seen += count;
            if seen >= rank {
                return ((index + 1) as f64 / 10.0).min(max);
            }
        }
        max
    }

    fn json(&self) -> String {
        if self.count == 0 {
            return r#"{"count":0}"#.into();
        }
        format!(
            r#"{{"count":{},"p50":{:.2},"p90":{:.2},"p99":{:.2},"max":{:.2}}}"#,
            self.count,
            self.percentile(0.5),
            self.percentile(0.9),
            self.percentile(0.99),
            self.max_ns as f64 / 1e6
        )
    }
}

struct Stats {
    since: u64,
    wakeups: u64,
    frames: u64,
    presents: u64,
    /// Intervals of an animation longer than one and a half display periods.
    missed: u64,
    period: u64,
    /// When the last frame started, if it asked for the next one.
    chained: Option<u64>,
    /// Start to start, between a frame and the one it asked for.
    interval: Histogram,
    /// Start of a frame to the end of its present.
    work: Histogram,
}

impl Stats {
    const fn new() -> Self {
        Stats {
            since: 0,
            wakeups: 0,
            frames: 0,
            presents: 0,
            missed: 0,
            period: 0,
            chained: None,
            interval: Histogram::new(),
            work: Histogram::new(),
        }
    }
}

pub fn enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

/// Reads `SOLID_DESKTOP_STATS`. Called first in `main`, before any other
/// thread exists, so that every later thread inherits SIGUSR1 blocked and
/// only the stats thread receives it.
pub fn install() {
    if std::env::var_os("SOLID_DESKTOP_STATS").is_none_or(|value| value != "1") {
        return;
    }
    ENABLED.store(true, Ordering::Relaxed);
    #[cfg(unix)]
    unsafe {
        let mut set: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut set);
        libc::sigaddset(&mut set, libc::SIGUSR1);
        libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
        let _ = std::thread::Builder::new().name("solid-stats".into()).spawn(move || loop {
            let mut signal = 0;
            if libc::sigwait(&set, &mut signal) == 0 {
                report();
            }
        });
    }
}

pub fn wakeup() {
    STATS.lock().unwrap().wakeups += 1;
}

/// A turn that drew reached the screen, in a frame or not.
pub fn present() {
    STATS.lock().unwrap().presents += 1;
}

/// The window went out of sight and its requested frames are held: the
/// frame that runs when it is back does not end an interval.
pub fn held() {
    STATS.lock().unwrap().chained = None;
}

/// A frame that started at `start` and was presented, if it drew, by `end`;
/// `again` is whether it asked for another frame.
pub fn frame(start: u64, end: u64, again: bool, period: u64) {
    let mut stats = STATS.lock().unwrap();
    stats.frames += 1;
    stats.period = period;
    if let Some(previous) = stats.chained {
        let interval = start - previous;
        stats.interval.add(interval);
        stats.missed += (interval * 2 > period * 3) as u64;
    }
    stats.work.add(end - start);
    stats.chained = again.then_some(start);
}

/// Prints the line for the time since the last one and starts a new period.
pub fn report() {
    let now = crate::runtime::now_ns();
    let line = {
        let mut stats = STATS.lock().unwrap();
        let line = format!(
            r#"SOLID_STATS {{"ms":{:.1},"wakeups":{},"frames":{},"presents":{},"missed":{},"periodMs":{:.2},"intervalMs":{},"workMs":{}}}"#,
            (now - stats.since) as f64 / 1e6,
            stats.wakeups,
            stats.frames,
            stats.presents,
            stats.missed,
            stats.period as f64 / 1e6,
            stats.interval.json(),
            stats.work.json()
        );
        let (chained, period) = (stats.chained, stats.period);
        *stats = Stats::new();
        (stats.since, stats.chained, stats.period) = (now, chained, period);
        line
    };
    println!("{line}");
}

#[cfg(test)]
mod tests {
    use super::Histogram;

    #[test]
    fn percentiles_are_bucket_edges_capped_at_the_maximum() {
        let mut histogram = Histogram::new();
        for ns in [16_600_000, 16_700_000, 16_700_000, 16_850_000, 33_400_000] {
            histogram.add(ns);
        }
        // The median, 16.7 ms, is in the bucket [16.7, 16.8).
        assert_eq!(histogram.percentile(0.5), 16.8);
        // The last bucket's edge, 33.5, is past the largest value.
        assert_eq!(histogram.percentile(0.99), 33.4);
        assert_eq!(histogram.json(), r#"{"count":5,"p50":16.80,"p90":33.40,"p99":33.40,"max":33.40}"#);
        assert_eq!(Histogram::new().json(), r#"{"count":0}"#);
    }

    #[test]
    fn values_past_the_last_edge_report_the_maximum() {
        // A 138 ms frame is past the 100 ms of edges: its percentile is the
        // largest value, not 100.
        let mut histogram = Histogram::new();
        for ns in [16_700_000, 138_400_000, 150_000_000] {
            histogram.add(ns);
        }
        assert_eq!(histogram.percentile(0.5), 150.0);
        assert_eq!(histogram.percentile(0.3), 16.8);
    }
}
