// The uncapped WebGL frame loop's arming and disarming: one animation frame
// while a frame is needed, none once the scene is idle, the display's frame
// period as the wake frame's nominal step, and one timer, no frames, through
// an animation's delay.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FrameLoop } from '../dist/webgl/src/core/loop.js';
import { Animation } from '../dist/webgl/src/core/animation/Animation.js';
import { AnimationManager } from '../dist/webgl/src/core/animation/AnimationManager.js';
import { NodeStore } from '../dist/webgl/src/core/nodes/NodeStore.js';
import { F_STRIDE, F_X } from '../dist/webgl/src/core/nodes/NodeLayout.js';

const NOMINAL_60 = 100 / 6;

/** A platform with a controllable animation-frame queue and timers. */
class FakePlatform {
  raf = [];
  timers = [];
  nextId = 1;
  clock = 0;
  requestAnimationFrame(callback) {
    const id = this.nextId++;
    this.raf.push({ id, callback });
    return id;
  }
  cancelAnimationFrame(id) {
    this.raf = this.raf.filter((entry) => entry.id !== id);
  }
  setTimeout(callback, ms) {
    const id = this.nextId++;
    this.timers.push({ id, callback, ms, at: this.clock + ms });
    return id;
  }
  clearTimeout(id) {
    this.timers = this.timers.filter((entry) => entry.id !== id);
  }
  now() {
    return this.clock;
  }
  hidden() {
    return false;
  }
  runNext(time) {
    const entry = this.raf.shift();
    assert.ok(entry, 'an animation frame was requested');
    if (time > this.clock) this.clock = time;
    entry.callback(time);
  }
  runTimers() {
    const timers = this.timers;
    this.timers = [];
    for (const timer of timers) timer.callback();
  }
  /** The clock moves to `time`, and the timers due by then run in order. */
  advance(time) {
    for (;;) {
      const due = this.timers
        .filter((entry) => entry.at <= time)
        .sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      this.timers = this.timers.filter((entry) => entry !== due);
      if (due.at > this.clock) this.clock = due.at;
      due.callback();
    }
    this.clock = time;
  }
}

function scene({ needs = true, stayNeeds = false } = {}) {
  const frames = [];
  const state = { needs, idle: 0, paused: 0, maintenance: 0 };
  const host = {
    needsFrame: () => state.needs,
    wakeAt: () => Infinity,
    animating: () => false,
    frame(time, dt, nominal) {
      frames.push({ time, dt, nominal });
      // The scene drew everything it had: nothing else asks for a frame.
      state.needs = stayNeeds;
    },
    idle: () => state.idle++,
    paused: () => state.paused++,
    maintain: () => state.maintenance++,
    error: (error) => {
      throw error;
    },
  };
  const platform = new FakePlatform();
  const loop = new FrameLoop(platform, host);
  loop.wakeFallbackDelay = 0;
  return { platform, loop, host, frames, state };
}

test('a frame request arms one animation frame', () => {
  const { platform, loop } = scene();
  loop.schedule();
  assert.equal(platform.raf.length, 1);
  loop.schedule();
  assert.equal(platform.raf.length, 1, 'a pending frame is not requested twice');
});

test('an idle scene schedules nothing: no frame, no timer', () => {
  const { platform, loop, frames, state } = scene();
  loop.schedule();
  platform.runNext(0);
  assert.equal(frames.length, 1);
  assert.equal(state.idle, 1);
  assert.equal(platform.raf.length, 0, 'no animation frame while idle');
  // One maintenance timer runs once after the idle transition, then nothing.
  assert.equal(platform.timers.length, 1);
  assert.equal(platform.timers[0].ms, 0);
  platform.runTimers();
  assert.equal(state.maintenance, 1);
  assert.equal(platform.raf.length, 0, 'still no animation frame');
  assert.equal(platform.timers.length, 0, 'still no timer');
});

test('a wake after idle arms exactly one frame and one fallback timer', () => {
  const { platform, loop, state } = scene();
  loop.wakeFallbackDelay = 50;
  loop.schedule();
  platform.runNext(0);
  assert.equal(state.idle, 1);
  platform.timers = [];
  state.needs = true;
  loop.schedule();
  assert.equal(platform.raf.length, 1);
  assert.equal(platform.timers.length, 1);
  assert.equal(platform.timers[0].ms, 50);
});

test('the wake frame steps by the display frame period, not 60 fps', () => {
  const { platform, loop, frames } = scene();
  loop.nominalFrameTime = 1000 / 120;
  loop.schedule();
  platform.runNext(0);
  assert.equal(frames[0].nominal, 1000 / 120);
  assert.equal(frames[0].dt, 1000 / 120);
});

test('the default nominal step is one 60 fps frame', () => {
  const { platform, loop, frames } = scene();
  loop.schedule();
  platform.runNext(0);
  assert.equal(frames[0].nominal, NOMINAL_60);
  assert.equal(frames[0].dt, NOMINAL_60);
});

test('a later frame steps by the measured delta', () => {
  const { platform, loop, frames } = scene({ stayNeeds: true });
  loop.schedule();
  platform.runNext(100);
  platform.runNext(108.33);
  assert.equal(Math.round(frames[1].dt * 100) / 100, 8.33);
});

test('a capped loop waits for the cap instead of drawing on the next vsync', () => {
  const { platform, loop, frames } = scene();
  loop.targetFrameTime = 1000 / 30;
  loop.schedule();
  platform.runNext(0);
  assert.equal(frames.length, 0, 'too early for the cap');
  assert.equal(platform.timers.length, 1, 'a timer asks again near the deadline');
  assert.equal(platform.raf.length, 0);
});

test('stop() cancels the pending frame and schedules nothing more', () => {
  const { platform, loop } = scene();
  loop.schedule();
  loop.stop();
  assert.equal(platform.raf.length, 0);
  loop.schedule();
  assert.equal(platform.raf.length, 0);
});

/**
 * A loop over a real animation manager, wired as the Renderer wires them:
 * a frame steps the animations at its time, and a frame is needed while
 * one runs or its delay ends within a frame.
 */
function animated() {
  const platform = new FakePlatform();
  platform.clock = 1000;
  const nodes = new NodeStore(8);
  const manager = new AnimationManager();
  manager.clock = () => platform.now();
  const node = { id: nodes.alloc(), renderer: { nodes }, shader: null };
  const other = { id: nodes.alloc(), renderer: { nodes }, shader: null };
  const state = { requested: false, frames: 0, idle: 0 };
  const loop = new FrameLoop(platform, {
    needsFrame: (until) => state.requested || manager.dueBy(until),
    wakeAt: () => manager.wakeAt(),
    animating: () => manager.hasActive,
    frame(time, dt, nominal) {
      state.frames++;
      state.requested = false;
      manager.now = time;
      manager.maxFirstStep = nominal;
      manager.step(dt);
    },
    idle: () => state.idle++,
    paused() {},
    maintain() {},
    error: (error) => {
      throw error;
    },
  });
  loop.wakeFallbackDelay = 0;
  // As requestRender: the registering frame draws.
  manager.onActive = () => {
    state.requested = true;
    loop.schedule();
  };
  manager.onInactive = () => loop.rearm();
  const x = (of = node) => nodes.f64[of.id * F_STRIDE + F_X];
  const animate = (settings, of = node) =>
    new Animation(manager, of, { x: 100 }, { duration: 100, ...settings });
  /** The timers other than idle maintenance's (0 ms). */
  const wakes = () => platform.timers.filter((entry) => entry.ms > 0);
  return { platform, loop, manager, state, x, animate, wakes, other };
}

test('a delay of 1000 ms arms one timer and no frame until it fires', () => {
  const { platform, state, x, animate, wakes } = animated();
  const animation = animate({ delay: 1000 }).start();
  assert.equal(platform.raf.length, 1, 'the start asks for one frame');
  // The delay counts from the start as the run does: from one step before
  // its first frame, which is the vsync after the start. It ends at 2000.
  const first = 1000 + NOMINAL_60;
  platform.runNext(first);
  assert.equal(state.idle, 1, 'the loop sleeps inside the delay');
  assert.equal(platform.raf.length, 0, 'no frame inside the delay');
  assert.equal(wakes().length, 1, 'one wake timer');
  const ms = wakes()[0].ms;
  assert.ok(ms >= 1000 - 2 * NOMINAL_60 - 1e-9 && ms <= 1000, 'timer ms ' + ms);
  // A nominal frame before the end.
  assert.ok(Math.abs(first + ms - (2000 - NOMINAL_60)) < 1e-9);
  // Time passes inside the delay: nothing is asked for.
  platform.advance(1900);
  assert.equal(platform.raf.length, 0, 'no frame before the timer');
  assert.equal(x(), 0);
  // The timer asks for one frame; the step after the end moves x by the
  // time since the delay ended, not by the time slept.
  platform.advance(2000 - NOMINAL_60 + 0.5);
  assert.equal(platform.raf.length, 1, 'the timer asks for a frame');
  assert.equal(wakes().length, 0, 'the timer is gone');
  platform.runNext(2000 - NOMINAL_60 + 1);
  assert.equal(x(), 0, 'still inside the delay');
  assert.equal(platform.raf.length, 1, 'a frame for the end of the delay');
  platform.runNext(2010);
  assert.ok(Math.abs(x() - 10) < 1e-9, 'x 10 ms after the delay: ' + x());
  for (let time = 2026; animation.state !== 'stopped'; time += 16) {
    platform.runNext(time);
  }
  assert.equal(x(), 100);
  assert.equal(platform.raf.length, 0, 'no frame after the end');
  assert.equal(wakes().length, 0, 'no timer after the end');
});

test('stop(), pause() or restore() inside the delay leave no timer and no frame', () => {
  for (const leave of ['stop', 'pause', 'restore']) {
    const { platform, loop, animate, wakes } = animated();
    const animation = animate({ delay: 1000 }).start();
    platform.runNext(1010);
    assert.equal(wakes().length, 1, leave + ': one wake timer');
    animation[leave]();
    assert.equal(wakes().length, 0, leave + ': the wake timer is cancelled');
    assert.equal(platform.raf.length, 0, leave + ': no frame');
    platform.advance(5000);
    assert.equal(platform.raf.length, 0, leave + ': nothing woke the loop');
    loop.stop();
  }
});

test('a run paused inside its delay waits out the rest of it when started again', () => {
  const { platform, x, animate, wakes } = animated();
  const animation = animate({ delay: 1000 }).start();
  platform.runNext(1000 + NOMINAL_60);
  platform.advance(1400);
  animation.pause();
  platform.advance(9000);
  animation.start();
  // 600 ms of the delay were left: it ends at 9600.
  platform.runNext(9000 + NOMINAL_60);
  assert.equal(wakes().length, 1, 'one wake timer');
  assert.ok(
    Math.abs(9000 + NOMINAL_60 + wakes()[0].ms - (9600 - NOMINAL_60)) < 1e-9,
    'the timer wakes the loop a frame before 9600',
  );
  platform.advance(9600 - NOMINAL_60 + 0.5);
  platform.runNext(9590);
  platform.runNext(9606);
  assert.ok(Math.abs(x() - 6) < 1e-9, 'x 6 ms after the delay: ' + x());
});

test('a loop sleeps through the delay of every lap', () => {
  const { platform, loop, state, animate, wakes } = animated();
  const animation = animate({ delay: 300, duration: 50, loop: true }).start();
  let time = 1000;
  platform.runNext(time);
  for (let lap = 0; lap < 3; lap++) {
    assert.equal(platform.raf.length, 0, 'no frame inside the delay');
    assert.equal(wakes().length, 1, 'one wake timer for the delay');
    const idle = state.idle;
    // The timer, a frame before the end, then frames through the lap.
    platform.advance(platform.timers.find((entry) => entry.ms > 0).at);
    time = platform.clock;
    while (platform.raf.length > 0) {
      time += NOMINAL_60;
      platform.runNext(time);
    }
    assert.equal(state.idle, idle + 1, 'the loop slept again after the lap');
  }
  animation.stop();
  assert.equal(wakes().length, 0);
  loop.stop();
});

test('a delayed animation started beside a running one does not end the burst', () => {
  const { platform, animate, wakes, other } = animated();
  // On another node: a prop has one run, so a run of the same prop would
  // take it over and stop this one.
  animate({}, other).start();
  const delayed = animate({ delay: 50 }).start();
  let time = 1000;
  for (; delayed.state !== 'running'; time += NOMINAL_60) {
    assert.equal(platform.raf.length, 1, 'a frame for the running animation');
    platform.runNext(time);
  }
  assert.equal(wakes().length, 0, 'no wake timer while frames come');
});

test('stop() of the loop cancels the wake timer', () => {
  const { platform, loop, animate, wakes } = animated();
  animate({ delay: 1000 }).start();
  platform.runNext(1010);
  assert.equal(wakes().length, 1);
  loop.stop();
  assert.equal(wakes().length, 0);
  assert.equal(platform.raf.length, 0);
});

test('delays started between the same two frames end in the same frame', () => {
  const { platform, x, animate, other } = animated();
  const first = animate({ delay: 300 }).start();
  // Started 9 ms later, in another task before the next frame.
  platform.clock = 1009;
  const second = animate({ delay: 300 }, other).start();
  let time = 1000 + NOMINAL_60;
  for (; first.state !== 'running'; time += NOMINAL_60) {
    platform.advance(time);
    if (platform.raf.length > 0) platform.runNext(time);
  }
  assert.equal(second.state, 'running');
  assert.equal(x(other), x(), 'the two run as one');
});

/** The longest delay a browser's setTimeout keeps; a longer one runs at once. */
const MAX_TIMER = 2 ** 31 - 1;

test('a delay longer than a timer can hold arms the longest timer, and wakes once when it comes early', () => {
  const { platform, state, x, animate, wakes } = animated();
  // 30 days: past the timer range, where a browser runs the timer at once.
  const delay = 30 * 24 * 3600 * 1000;
  const animation = animate({ delay }).start();
  platform.runNext(1000 + NOMINAL_60);
  assert.equal(platform.raf.length, 0, 'no frame inside the delay');
  assert.equal(wakes().length, 1, 'one wake timer');
  assert.ok(wakes()[0].ms <= MAX_TIMER, 'timer ms ' + wakes()[0].ms);
  // The capped timer comes long before the end: one frame finds nothing to
  // do, and the loop sleeps again on one timer for the rest.
  platform.advance(wakes()[0].at);
  assert.equal(platform.raf.length, 1, 'the early timer asks for one frame');
  const frames = state.frames;
  platform.runNext(platform.clock);
  assert.equal(state.frames, frames, 'nothing is drawn for it');
  assert.equal(platform.raf.length, 0, 'no frame after it');
  assert.equal(wakes().length, 1, 'one timer for the rest');
  assert.ok(wakes()[0].ms <= MAX_TIMER);
  assert.equal(x(), 0);
  animation.stop();
  assert.equal(wakes().length, 0);
});

test('stopping the earliest of two delays moves the wake to the other, and the last stop takes it back', () => {
  const { platform, loop, animate, wakes, other } = animated();
  const soon = animate({ delay: 300 }).start();
  const later = animate({ delay: 1000 }, other).start();
  const first = 1000 + NOMINAL_60;
  platform.runNext(first);
  assert.equal(platform.raf.length, 0, 'asleep inside both delays');
  assert.equal(wakes().length, 1, 'one wake timer for both');
  // Both delays count from one step before the first frame (1000).
  assert.ok(Math.abs(wakes()[0].at - (1300 - NOMINAL_60)) < 1e-9);
  platform.advance(1100);
  soon.stop();
  assert.equal(platform.raf.length, 0, 'no frame for the stop');
  assert.equal(wakes().length, 1, 'still one wake timer');
  assert.ok(
    Math.abs(wakes()[0].at - (2000 - NOMINAL_60)) < 1e-9,
    'the wake moved to the later delay: ' + wakes()[0].at,
  );
  later.stop();
  assert.equal(wakes().length, 0, 'no wake timer without a delay');
  assert.equal(platform.raf.length, 0);
  loop.stop();
});
