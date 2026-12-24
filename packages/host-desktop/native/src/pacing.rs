//! When an animation frame may start: at most once per display refresh, on
//! an ideal timeline, and not at all while the window cannot be seen. The
//! loop (`runtime.rs`) reads the clock and SDL and tells this what happened;
//! nothing here calls SDL, so the rules are tested below on a simulated
//! clock.
//!
//! A frame that reached the screen is paced by the buffer swap when the swap
//! waits for the display (vertical sync): the next may start at once. Every
//! other frame (it drew nothing, the swap does not wait, there is no window)
//! is paced by the clock, on a timeline of whole periods: a frame is due one
//! period after the previous one was due, not after it started, so the time
//! the loop takes to wake up does not add up. A frame more than a period
//! late starts the timeline again from itself rather than catching up in a
//! burst.
//!
//! Whether the swap waits starts as what the swap interval reports and is
//! then watched: four presented frames in a row under half a period apart
//! mean it does not (a software rasterizer, a driver with sync forced off),
//! and the clock takes over. That is decided afresh, from the swap interval
//! again, whenever the window moves to another display or comes back into
//! sight, and not on every expose of a window that never left. Frames of a
//! window out of sight never run, so a swap that returns at once for a
//! minimized window cannot decide it.
//!
//! Out of sight means minimized, hidden or occluded, as the window's events
//! said. Requested frames are held, not dropped: they run once the window is
//! back. Timers go on.

/// How much before its time a frame may start. Every wait is rounded up to
/// whole milliseconds, SDL's unit; waking for a frame half a millisecond
/// early rounds its time to the nearest millisecond instead, which on an
/// ideal timeline errs both ways and does not drift. Timers are never early.
pub const SLACK: u64 = 500_000;

/// 60 Hz, for a display that does not say and for a loop without a window.
const DEFAULT_PERIOD: u64 = 1_000_000_000 / 60;

/// What the window did, as far as frames are concerned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Window {
    Minimized,
    /// No longer minimized (restored or maximized).
    Restored,
    Hidden,
    Shown,
    Occluded,
    Exposed,
    /// The window moved to another display or the display's mode changed:
    /// its refresh period in nanoseconds, if the display says.
    Display(Option<u64>),
}

pub struct Pacing {
    /// One display refresh, in nanoseconds.
    period: u64,
    /// The swap interval asks the swap to wait for the display.
    synced: bool,
    /// The swap is taken to wait: `synced` until frames show otherwise.
    vsync: bool,
    /// When the next frame paced by the clock is due.
    next: u64,
    last_start: u64,
    last_presented: bool,
    /// Presented frames in a row that started under half a period apart.
    short: u8,
    minimized: bool,
    hidden: bool,
    occluded: bool,
}

impl Pacing {
    pub const fn new() -> Pacing {
        Pacing {
            period: DEFAULT_PERIOD,
            synced: false,
            vsync: false,
            next: 0,
            last_start: 0,
            last_presented: false,
            short: 0,
            minimized: false,
            hidden: false,
            occluded: false,
        }
    }

    /// A window's swap was set to wait for the display (`synced`), on a
    /// display whose period is `period` if it says.
    pub fn install(&mut self, synced: bool, period: Option<u64>) {
        self.synced = synced;
        self.vsync = synced;
        if let Some(period) = period {
            self.period = period;
        }
    }

    pub fn period(&self) -> u64 {
        self.period
    }

    pub fn vsync(&self) -> bool {
        self.vsync
    }

    pub fn visible(&self) -> bool {
        !(self.minimized || self.hidden || self.occluded)
    }

    /// When a requested frame may start; `None` while the window is out of
    /// sight.
    pub fn due(&self) -> Option<u64> {
        if !self.visible() {
            return None;
        }
        if self.vsync && self.last_presented {
            return Some(0);
        }
        Some(self.next)
    }

    /// When the loop should wake for a requested frame (see `SLACK`).
    pub fn wake_at(&self) -> Option<u64> {
        self.due().map(|due| due.saturating_sub(SLACK))
    }

    /// Whether a requested frame may start at `now`.
    pub fn ready(&self, now: u64) -> bool {
        self.due().is_some_and(|due| due <= now + SLACK)
    }

    /// A frame starts at `now`.
    pub fn started(&mut self, now: u64) {
        if self.vsync && self.last_presented {
            // With working sync two presented frames cannot start half a
            // refresh apart, let alone four times running.
            if now.saturating_sub(self.last_start) < self.period / 2 {
                self.short += 1;
                if self.short == 4 {
                    self.vsync = false;
                }
            } else {
                self.short = 0;
            }
        }
        // On the timeline while the frame is no more than a period late;
        // otherwise (and for a frame the swap paced, ahead of the timeline)
        // a new timeline starts from this frame.
        let on_time = now + SLACK >= self.next && now <= self.next + self.period;
        self.next = if on_time { self.next } else { now } + self.period;
        self.last_start = now;
    }

    /// The turn of a frame ended; `drew` is whether it was presented.
    pub fn presented(&mut self, drew: bool) {
        self.last_presented = drew;
    }

    /// The state follows SDL's own flags event for event
    /// (`SDL_SendWindowEvent`), which is what decides which events come at
    /// all: shown is neither hidden nor minimized, so a window that was both
    /// comes back with that one event.
    pub fn window(&mut self, change: Window) {
        let was_visible = self.visible();
        match change {
            Window::Minimized => self.minimized = true,
            Window::Hidden => self.hidden = true,
            Window::Occluded => self.occluded = true,
            Window::Restored => self.minimized = false,
            Window::Shown => (self.hidden, self.minimized) = (false, false),
            Window::Exposed => self.occluded = false,
            Window::Display(period) => {
                if let Some(period) = period {
                    self.period = period;
                }
                self.rearm();
                return;
            }
        }
        // Back in sight. Only then: an exposed window that never left (X11
        // and Windows send one for every repaint, SDL one for every size
        // change) would otherwise get a burst of unpaced frames from a swap
        // that does not wait each time.
        if !was_visible && self.visible() {
            self.rearm();
        }
    }

    /// Takes the swap interval's word again.
    fn rearm(&mut self) {
        self.vsync = self.synced;
        self.short = 0;
    }
}

/// Whole milliseconds to wait for `ns`, rounded up: SDL waits in
/// milliseconds, and waking before a timer is due would only wait again.
pub fn wait_ms(ns: u64) -> u64 {
    ns.div_ceil(1_000_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: u64 = 1_000_000;
    const SECOND: u64 = 1_000_000_000;
    const HZ_60: u64 = SECOND / 60;
    const HZ_144: u64 = SECOND / 144;

    /// The loop as `runtime.rs` runs it, with a frame requested on every
    /// turn: wait for the frame's time in whole milliseconds and a little
    /// more (`latency`), start it if it is time, work, then swap. `swap`
    /// says when a swap that began at a time returns.
    struct Loop {
        pacing: Pacing,
        now: u64,
        latency: u64,
        work: u64,
        starts: Vec<u64>,
    }

    impl Loop {
        fn new(synced: bool, period: u64, latency: u64, work: u64) -> Loop {
            let mut pacing = Pacing::new();
            pacing.install(synced, Some(period));
            Loop { pacing, now: 0, latency, work, starts: Vec::new() }
        }

        /// One turn; returns whether a frame ran.
        fn turn(&mut self, swap: impl Fn(u64) -> u64) -> bool {
            match self.pacing.wake_at() {
                // Out of sight: the loop sleeps until something else, here
                // a timer a second away.
                None => {
                    self.now += SECOND;
                    return false;
                }
                Some(at) if at > self.now => self.now += wait_ms(at - self.now) * MS + self.latency,
                // A frame already due: the wait only polls.
                Some(_) => self.now += self.latency,
            }
            if !self.pacing.ready(self.now) {
                return false;
            }
            self.pacing.started(self.now);
            self.starts.push(self.now);
            self.now = swap(self.now + self.work);
            self.pacing.presented(true);
            true
        }

        fn run_until(&mut self, end: u64, swap: impl Fn(u64) -> u64) -> usize {
            let before = self.starts.len();
            while self.now < end {
                self.turn(&swap);
            }
            self.starts.len() - before
        }
    }

    /// A swap that does not wait.
    fn instant(at: u64) -> u64 {
        at
    }

    /// A swap that waits for the display's next refresh.
    fn vblank(period: u64) -> impl Fn(u64) -> u64 {
        move |at| (at / period + 1) * period
    }

    fn median(values: &mut [u64]) -> u64 {
        values.sort_unstable();
        values[values.len() / 2]
    }

    #[test]
    fn the_clock_path_runs_600_frames_in_10_seconds_at_60_hz() {
        // Whatever the loop takes to wake and the frame to draw, whole
        // milliseconds of wait never add up: the old pacing (a period after
        // the last start, waits rounded up) ran about 57 frames a second.
        for latency in [0, 60_000, 300_000, 450_000] {
            for work in [MS, 4 * MS, 12 * MS] {
                let mut l = Loop::new(false, HZ_60, latency, work);
                let frames = l.run_until(10 * SECOND, instant);
                assert!((599..=601).contains(&frames), "{frames} frames (latency {latency}, work {work})");
                let mut gaps: Vec<u64> = l.starts.windows(2).map(|w| w[1] - w[0]).collect();
                let gap = median(&mut gaps);
                assert!(gap.abs_diff(HZ_60) <= MS, "median gap {gap}");
                // Never more than half a millisecond early.
                for (index, start) in l.starts.iter().enumerate() {
                    assert!(*start + SLACK >= index as u64 * HZ_60, "frame {index} at {start}");
                }
            }
        }
    }

    #[test]
    fn a_frame_more_than_a_period_late_starts_a_new_timeline_without_a_burst() {
        let mut pacing = Pacing::new();
        pacing.install(false, Some(HZ_60));
        pacing.started(0);
        pacing.presented(true);
        // Stalled for 50 ms: the next frame starts when it can, and the one
        // after it a whole period later, not at once to catch up.
        assert!(pacing.ready(50 * MS));
        pacing.started(50 * MS);
        assert_eq!(pacing.due(), Some(50 * MS + HZ_60));
        // Late by less than a period: still on the timeline.
        pacing.started(50 * MS + HZ_60 + 5 * MS);
        assert_eq!(pacing.due(), Some(50 * MS + 2 * HZ_60));
    }

    #[test]
    fn a_frame_may_start_half_a_millisecond_early_and_no_earlier() {
        let mut pacing = Pacing::new();
        pacing.install(false, Some(HZ_60));
        pacing.started(0);
        assert!(!pacing.ready(HZ_60 - SLACK - 1));
        assert!(pacing.ready(HZ_60 - SLACK));
        assert_eq!(pacing.wake_at(), Some(HZ_60 - SLACK));
        // Early, it stays on the timeline.
        pacing.started(HZ_60 - SLACK);
        assert_eq!(pacing.due(), Some(2 * HZ_60));
    }

    #[test]
    fn the_swap_paces_frames_while_it_waits_for_the_display() {
        let mut l = Loop::new(true, HZ_60, 60_000, 3 * MS);
        let frames = l.run_until(SECOND, vblank(HZ_60));
        assert!((59..=61).contains(&frames), "{frames} frames");
        assert!(l.pacing.vsync());
    }

    #[test]
    fn a_swap_that_does_not_wait_hands_pacing_to_the_clock() {
        let mut l = Loop::new(true, HZ_60, 60_000, 2 * MS);
        let frames = l.run_until(SECOND, instant);
        assert!(!l.pacing.vsync());
        // Four frames ran back to back before the clock took over.
        assert!((60..=65).contains(&frames), "{frames} frames");
    }

    #[test]
    fn a_move_from_60_to_144_hz_switches_the_period_and_keeps_vsync() {
        for frames_before_the_event in [0, 3, 6] {
            let mut l = Loop::new(true, HZ_60, 60_000, 2 * MS);
            l.run_until(SECOND, vblank(HZ_60));
            assert!(l.pacing.vsync());
            // On the new display before its event arrives, then after.
            for _ in 0..frames_before_the_event {
                l.turn(vblank(HZ_144));
            }
            l.pacing.window(Window::Display(Some(HZ_144)));
            assert_eq!(l.pacing.period(), HZ_144);
            let start = l.now;
            let frames = l.run_until(start + SECOND, vblank(HZ_144));
            assert!(l.pacing.vsync(), "{frames_before_the_event} frames before the event");
            assert!((143..=145).contains(&frames), "{frames} frames at 144 Hz");
        }
    }

    #[test]
    fn a_minimized_window_runs_no_frames_and_its_instant_swaps_do_not_trip_the_latch() {
        let mut l = Loop::new(true, HZ_60, 60_000, 2 * MS);
        l.run_until(SECOND, vblank(HZ_60));
        // The swap of a window no one can see returns at once: a few such
        // frames may run before the event says so.
        l.turn(instant);
        l.turn(instant);
        l.pacing.window(Window::Minimized);
        assert_eq!(l.pacing.due(), None);
        assert_eq!(l.pacing.wake_at(), None);
        let frames = l.run_until(l.now + 5 * SECOND, instant);
        assert_eq!(frames, 0);
        assert!(l.pacing.vsync());
        // Back: the held frame runs at once, paced by the display again.
        l.pacing.window(Window::Restored);
        assert!(l.pacing.ready(l.now));
        let start = l.now;
        let frames = l.run_until(start + SECOND, vblank(HZ_60));
        assert!(l.pacing.vsync());
        assert!((59..=61).contains(&frames), "{frames} frames");
    }

    #[test]
    fn hidden_and_occluded_hold_frames_until_shown_and_exposed() {
        for (gone, back) in [(Window::Hidden, Window::Shown), (Window::Occluded, Window::Exposed)] {
            let mut pacing = Pacing::new();
            pacing.install(false, Some(HZ_60));
            pacing.window(gone);
            assert!(!pacing.visible());
            assert!(!pacing.ready(u64::MAX / 2));
            pacing.window(back);
            assert!(pacing.visible());
            assert!(pacing.ready(0));
        }
        // Each reason holds on its own.
        let mut pacing = Pacing::new();
        pacing.window(Window::Minimized);
        pacing.window(Window::Hidden);
        pacing.window(Window::Restored);
        assert!(!pacing.visible());
        pacing.window(Window::Shown);
        assert!(pacing.visible());
    }

    #[test]
    fn vsync_is_rearmed_when_the_window_comes_back_or_changes_display() {
        for (gone, back) in [
            (None, Window::Display(None)),
            (Some(Window::Minimized), Window::Restored),
            (Some(Window::Hidden), Window::Shown),
            (Some(Window::Occluded), Window::Exposed),
        ] {
            let mut l = Loop::new(true, HZ_60, 60_000, 2 * MS);
            // A swap that returns at once (as a window going out of sight
            // may, before its event arrives): after the first frame, four
            // presented frames in a row too close, and the clock takes over.
            for _ in 0..5 {
                l.turn(instant);
            }
            assert!(!l.pacing.vsync());
            if let Some(gone) = gone {
                l.pacing.window(gone);
                assert!(!l.pacing.vsync());
            }
            l.pacing.window(back);
            assert!(l.pacing.vsync(), "{back:?}");
            // And it is watched again from the start.
            l.turn(vblank(HZ_60));
            assert!(l.pacing.vsync());
        }
        // A swap interval that never asked for sync stays unsynced.
        let mut pacing = Pacing::new();
        pacing.install(false, Some(HZ_60));
        pacing.window(Window::Minimized);
        pacing.window(Window::Restored);
        assert!(!pacing.vsync());
    }

    #[test]
    fn exposes_of_a_window_that_never_left_keep_the_clock_pacing() {
        // Sync asked for, a swap that returns at once: the clock paces. X11
        // and Windows send an expose for every repaint and SDL one for every
        // size change, dozens a second in a live resize; restored also ends
        // a maximize. None of them brings the window back into sight, so
        // none may hand pacing back to a swap that does not wait: that ran
        // four frames back to back each time.
        let mut l = Loop::new(true, HZ_60, 60_000, 2 * MS);
        l.run_until(SECOND, instant);
        assert!(!l.pacing.vsync());
        let (start, first) = (l.now, l.starts.len());
        for step in 1..=20 {
            l.pacing.window(Window::Exposed);
            l.pacing.window(Window::Restored);
            l.run_until(start + step * SECOND / 20, instant);
        }
        assert!(!l.pacing.vsync());
        let run = &l.starts[first..];
        let shortest = run.windows(2).map(|w| w[1] - w[0]).min().unwrap();
        assert!(shortest >= HZ_60 / 2, "two frames {shortest} ns apart");
        assert!((59..=61).contains(&run.len()), "{} frames in a second", run.len());
    }

    #[test]
    fn shown_brings_back_a_window_that_was_minimized_and_hidden() {
        // SDL's shown clears both flags, after which it drops the restored
        // that would have followed: waiting for that would hold the frames
        // for good.
        let mut pacing = Pacing::new();
        pacing.install(false, Some(HZ_60));
        pacing.window(Window::Minimized);
        pacing.window(Window::Hidden);
        pacing.window(Window::Shown);
        assert!(pacing.visible());
        assert!(pacing.ready(0));
    }

    #[test]
    fn waits_round_up_to_whole_milliseconds() {
        assert_eq!(wait_ms(0), 0);
        assert_eq!(wait_ms(1), 1);
        assert_eq!(wait_ms(MS), 1);
        assert_eq!(wait_ms(MS + 1), 2);
    }
}
