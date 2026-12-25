//! Work that must not run on the JavaScript thread: decoding images, reading
//! and writing files, network requests. A job runs on a pool thread and
//! returns a completion, which the event loop runs on the JavaScript thread.
//!
//! Nothing here polls. Pool threads block on the job queue, and a finished
//! job wakes the event loop: with an SDL user event when there is a window,
//! through a condition variable when there is none.

use crate::napi::*;
use sdl3_sys::everything::*;
use std::cell::Cell;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::Duration;

/// Runs on the JavaScript thread with the result of a job.
pub type Completion = Box<dyn FnOnce(napi_env) + Send>;
/// A job, and what it hands the JavaScript thread: nothing for work nobody
/// waits for, which then does not wake the event loop.
type Job = Box<dyn FnOnce() -> Option<Completion> + Send>;

/// Decodes are CPU-bound and a scene loads many images at once, but a pool
/// as wide as the machine would starve the frame of cores: one core is left
/// to the JavaScript thread, and no more than this many are taken.
const MAX_THREADS: usize = 4;
/// File operations wait on the disk, so they get threads of their own and do
/// not hold up decodes.
const MAX_WAITING_THREADS: usize = 8;
/// Requests at once, as many as a browser makes to one host; the rest queue.
/// Apart from the file threads, so that a server that never answers cannot
/// hold up a file.
const MAX_REQUESTING_THREADS: usize = 6;
/// Of those, the most the asset loader's requests (images, font atlases)
/// take at once: a wall of posters leaves two to the app's own requests,
/// which are also served first.
const MAX_ASSET_REQUESTS: usize = MAX_REQUESTING_THREADS - 2;

/// Which of a pool's two queues a job waits in.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Lane {
    /// Served first, on any of the pool's threads.
    First,
    /// Served when `First` is empty, on at most the pool's `lane_limit`
    /// threads at once.
    Limited,
}

struct Queue {
    jobs: VecDeque<Job>,
    limited: VecDeque<Job>,
    /// Jobs of the limited lane running now.
    limited_running: usize,
    threads: usize,
    idle: usize,
}

impl Queue {
    /// The queued jobs a thread may take now.
    fn runnable(&self, lane_limit: usize) -> usize {
        self.jobs.len() + self.limited.len().min(lane_limit.saturating_sub(self.limited_running))
    }
}

struct Pool {
    queue: Mutex<Queue>,
    has_job: Condvar,
    name: &'static str,
    /// The most jobs of the limited lane that run at once.
    lane_limit: usize,
}

impl Pool {
    const fn new(name: &'static str, lane_limit: usize) -> Pool {
        Pool {
            queue: Mutex::new(Queue {
                jobs: VecDeque::new(),
                limited: VecDeque::new(),
                limited_running: 0,
                threads: 0,
                idle: 0,
            }),
            has_job: Condvar::new(),
            name,
            lane_limit,
        }
    }

    /// Queues `job` in `lane`. Threads start on demand, up to `limit`, and
    /// then live for the process, blocked while nothing can run.
    fn submit(&'static self, job: Job, limit: usize, lane: Lane) {
        let mut queue = self.queue.lock().unwrap();
        match lane {
            Lane::First => queue.jobs.push_back(job),
            Lane::Limited => queue.limited.push_back(job),
        }
        let runnable = queue.runnable(self.lane_limit);
        let start = runnable > queue.idle && queue.threads < limit;
        if start {
            queue.threads += 1;
        }
        drop(queue);
        if start {
            // A thread starts with the priority of the thread that started
            // it: one a pool thread starts (a cache lookup on a file thread
            // hands its request to a request thread) is low already.
            let lowered = LOWERED.with(Cell::get);
            std::thread::Builder::new()
                .name(self.name.into())
                .spawn(move || self.work(lowered))
                .expect("cannot start a worker thread");
        } else if runnable > 0 {
            self.has_job.notify_one();
        }
    }

    fn work(&self, lowered: bool) {
        if !lowered {
            lower_priority();
        }
        LOWERED.with(|flag| flag.set(true));
        loop {
            let (job, lane) = {
                let mut queue = self.queue.lock().unwrap();
                loop {
                    if let Some(job) = queue.jobs.pop_front() {
                        break (job, Lane::First);
                    }
                    if queue.limited_running < self.lane_limit {
                        if let Some(job) = queue.limited.pop_front() {
                            queue.limited_running += 1;
                            break (job, Lane::Limited);
                        }
                    }
                    queue.idle += 1;
                    queue = self.has_job.wait(queue).unwrap();
                    queue.idle -= 1;
                }
            };
            if let Some(completion) = job() {
                complete(completion);
            }
            // This thread takes the next limited job itself, if one waits.
            if lane == Lane::Limited {
                self.queue.lock().unwrap().limited_running -= 1;
            }
        }
    }
}

thread_local! {
    /// Whether this thread runs at a pool's lower priority.
    static LOWERED: Cell<bool> = const { Cell::new(false) };
}

static COMPUTING: Pool = Pool::new("solid-worker", 0);
static WAITING: Pool = Pool::new("solid-io", 0);
static REQUESTING: Pool = Pool::new("solid-http", MAX_ASSET_REQUESTS);
static DONE: Mutex<Vec<Completion>> = Mutex::new(Vec::new());
static HAS_DONE: Condvar = Condvar::new();
/// The SDL event type that wakes a windowed loop; 0 without a window.
static WAKE_EVENT: AtomicU32 = AtomicU32::new(0);

/// A JavaScript reference a job carries to its completion. Only the
/// JavaScript thread may use it; the pool thread just holds the pointer.
pub struct Callback(pub napi_ref);
unsafe impl Send for Callback {}

/// Makes completions wake the loop through SDL. Call once SDL's event system
/// is up; without it the loop waits in `wait_for_completion`.
pub unsafe fn wake_through_sdl() {
    WAKE_EVENT.store(SDL_RegisterEvents(1), Ordering::Relaxed);
}

/// Pool threads yield to the JavaScript thread, which makes the frames, and
/// to the rest of the system's foreground work. On Linux their nice value is
/// ten more than the JavaScript thread's (once, also for a thread another
/// pool's thread starts), as Android's and Chromium's background threads
/// have: SDL's
/// "low" there is nice 19, which on a busy machine leaves a decode a sliver
/// of a core.
fn lower_priority() {
    #[cfg(target_os = "linux")]
    unsafe {
        // Per thread on Linux; capped at 19.
        libc::nice(10);
    }
    #[cfg(not(target_os = "linux"))]
    unsafe {
        SDL_SetCurrentThreadPriority(SDL_THREAD_PRIORITY_LOW);
    }
}

/// How many threads decode at once on a machine with `cores`.
fn compute_width(cores: usize) -> usize {
    cores.saturating_sub(1).clamp(1, MAX_THREADS)
}

/// Queues work that computes (a decode) for a pool thread. It may have
/// nothing for JavaScript (a decode cancelled before it began): then it
/// wakes nothing when it ends.
pub fn submit(job: impl FnOnce() -> Option<Completion> + Send + 'static) {
    static WIDTH: OnceLock<usize> = OnceLock::new();
    let width =
        *WIDTH.get_or_init(|| compute_width(std::thread::available_parallelism().map_or(1, |n| n.get())));
    COMPUTING.submit(Box::new(job), width, Lane::First);
}

/// Queues work that waits on the disk for a thread of the file pool.
pub fn submit_waiting(job: impl FnOnce() -> Completion + Send + 'static) {
    WAITING.submit(Box::new(move || Some(job())), MAX_WAITING_THREADS, Lane::First);
}

/// Queues disk work for a thread of the file pool that may have nothing for
/// JavaScript (the HTTP cache's writes, a lookup that leaves the request to
/// the network): then it wakes nothing when it ends.
pub fn submit_waiting_optional(job: impl FnOnce() -> Option<Completion> + Send + 'static) {
    WAITING.submit(Box::new(job), MAX_WAITING_THREADS, Lane::First);
}

/// Queues a network request for a thread of its pool. An asset's (`asset`:
/// an image or a font atlas the renderer loads) waits behind every other
/// request, and at most `MAX_ASSET_REQUESTS` of them run at once.
pub fn submit_request(job: impl FnOnce() -> Completion + Send + 'static, asset: bool) {
    let lane = if asset { Lane::Limited } else { Lane::First };
    REQUESTING.submit(Box::new(move || Some(job())), MAX_REQUESTING_THREADS, lane);
}

/// Hands a completion to the event loop and wakes it. For any thread: the
/// pools use it, and so do callbacks the system makes on threads of its own.
pub fn complete(completion: Completion) {
    let mut done = DONE.lock().unwrap();
    // One wake announces every completion queued before the loop gets to
    // them, so a burst of decodes wakes the loop once.
    let announce = done.is_empty();
    done.push(completion);
    drop(done);
    if !announce {
        return;
    }
    let event_type = WAKE_EVENT.load(Ordering::Relaxed);
    if event_type == 0 {
        HAS_DONE.notify_one();
    } else {
        unsafe {
            let mut event: SDL_Event = std::mem::zeroed();
            event.r#type = event_type;
            SDL_PushEvent(&mut event);
        }
    }
}

/// Blocks a loop without a window until a job completes or `timeout` passes
/// (forever without one).
pub fn wait_for_completion(timeout: Option<Duration>) {
    let done = DONE.lock().unwrap();
    if !done.is_empty() {
        return;
    }
    match timeout {
        Some(timeout) => drop(HAS_DONE.wait_timeout(done, timeout).unwrap()),
        None => drop(HAS_DONE.wait(done).unwrap()),
    }
}

/// The completions queued so far. The event loop calls this every time it
/// wakes.
pub fn take_completions() -> Vec<Completion> {
    std::mem::take(&mut *DONE.lock().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_leave_a_core_to_the_frame() {
        let widths: Vec<usize> = [1, 2, 4, 8, 64].into_iter().map(compute_width).collect();
        assert_eq!(widths, [1, 1, 3, 4, 4]);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn pool_threads_run_below_normal_priority() {
        let (sender, received) = std::sync::mpsc::channel();
        let job = |sender: std::sync::mpsc::Sender<i32>| {
            move || -> Completion {
                // The nice value of this thread alone.
                let nice = unsafe { libc::getpriority(libc::PRIO_PROCESS, libc::gettid() as libc::id_t) };
                sender.send(nice).unwrap();
                Box::new(|_| {})
            }
        };
        let decode = job(sender.clone());
        submit(move || Some(decode()));
        submit_waiting(job(sender.clone()));
        submit_request(job(sender), false);
        let nice: Vec<i32> = received.iter().take(3).collect();
        take_completions();
        // Ten below the thread that started them, this one.
        let own = unsafe { libc::getpriority(libc::PRIO_PROCESS, libc::gettid() as libc::id_t) };
        assert!(nice.iter().all(|&nice| nice > 0 && nice == (own + 10).min(19)), "{nice:?}, this thread {own}");
    }

    #[test]
    fn the_limited_lane_leaves_threads_to_the_other() {
        use std::sync::mpsc;
        use std::sync::Arc;
        static POOL: Pool = Pool::new("solid-test-lane", 2);
        let (started, starts) = mpsc::channel::<String>();
        let gate = Arc::new((Mutex::new(false), Condvar::new()));
        let wait = |gate: &(Mutex<bool>, Condvar)| {
            let mut open = gate.0.lock().unwrap();
            while !*open {
                open = gate.1.wait(open).unwrap();
            }
        };
        // Four assets for a pool of four threads: two of them run.
        for i in 0..4 {
            let (started, gate) = (started.clone(), gate.clone());
            let job = move || {
                started.send(format!("asset {i}")).unwrap();
                wait(&gate);
                None
            };
            POOL.submit(Box::new(job), 4, Lane::Limited);
        }
        let second = Duration::from_secs(5);
        let mut running = vec![starts.recv_timeout(second).unwrap(), starts.recv_timeout(second).unwrap()];
        running.sort();
        assert_eq!(running, ["asset 0", "asset 1"]);
        assert!(starts.recv_timeout(Duration::from_millis(200)).is_err(), "a third asset ran");
        // Another request runs at once, on a thread the assets leave.
        let other = started.clone();
        POOL.submit(
            Box::new(move || {
                other.send("other".to_owned()).unwrap();
                None
            }),
            4,
            Lane::First,
        );
        assert_eq!(starts.recv_timeout(second).unwrap(), "other");
        // The assets that waited run once the first two end.
        *gate.0.lock().unwrap() = true;
        gate.1.notify_all();
        let mut rest = vec![starts.recv_timeout(second).unwrap(), starts.recv_timeout(second).unwrap()];
        rest.sort();
        assert_eq!(rest, ["asset 2", "asset 3"]);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_pool_thread_another_pool_starts_is_lowered_once() {
        // Pools of the test's own, so that their first threads start here.
        static FIRST: Pool = Pool::new("solid-test-a", 0);
        static SECOND: Pool = Pool::new("solid-test-b", 0);
        let nice = || unsafe { libc::getpriority(libc::PRIO_PROCESS, libc::gettid() as libc::id_t) };
        let (sender, received) = std::sync::mpsc::channel();
        FIRST.submit(
            Box::new(move || {
                sender.send(nice()).unwrap();
                // As a cache lookup on a file thread hands a request to a
                // request thread.
                SECOND.submit(
                    Box::new(move || {
                        sender.send(nice()).unwrap();
                        None
                    }),
                    1,
                    Lane::First,
                );
                None
            }),
            1,
            Lane::First,
        );
        let nice: Vec<i32> = received.iter().take(2).collect();
        let own = unsafe { libc::getpriority(libc::PRIO_PROCESS, libc::gettid() as libc::id_t) };
        assert_eq!(nice, [(own + 10).min(19); 2], "this thread {own}");
    }
}
