// What the device motion test draws and where, shared by the app
// (motion-app.tsx) and the runner that probes its screenshots
// (run-motion.mjs). Positions are in the 1920x1080 scene.
export const SCREEN = { w: 1920, h: 1080 };
export const BG = 0x101820ff;

/** The red block slides along this span and is probed at its left edge. */
export const MOVE = {
  x0: 100,
  x1: 900,
  y: 400,
  w: 200,
  h: 200,
  color: 0xe03030ff,
  duration: 2000,
};

/** The green block fades; its centre colour carries the opacity. */
export const FADE = {
  x: 1200,
  y: 400,
  w: 200,
  h: 200,
  color: 0x30e070ff,
  a0: 1,
  a1: 0.35,
  duration: 2000,
};

/** Colours as the probes compare them (RGB only). */
export const rgb = (c) => [(c >>> 24) & 255, (c >>> 16) & 255, (c >>> 8) & 255];

/**
 * roku-u02: where native x, y and alpha start, mount and RTL device space,
 * a write after stop(), and a Row reversed inside its scroll. Durations are
 * long so a screenshot (about 1.6 s each) still sees the start.
 */
export const U02 = {
  /** A ScreenTransition fading in, linear over 20 s: early on it is nearly clear. */
  fade: { x: 1500, y: 80, w: 300, h: 200, color: 0xf0f0f0ff, duration: 20000 },
  /** A node made at its hidden pose and sent up in the same turn. */
  slide: {
    x: 100,
    shown: 700,
    hidden: 960,
    w: 100,
    h: 100,
    color: 0xf0e040ff,
    duration: 20000,
  },
  /** Mounted at its centre; paused half way, then landed. */
  mount: {
    x0: 300,
    x1: 1500,
    y: 650,
    w: 200,
    h: 80,
    color: 0x30c0e0ff,
    duration: 4000,
  },
  /** In a right-to-left parent as wide as the screen. */
  rtl: {
    x0: 300,
    x1: 1500,
    y: 750,
    w: 200,
    h: 80,
    color: 0xe08030ff,
    duration: 4000,
  },
  /** Stopped at `stopAt` ms and written to `write` in the same turn. */
  stop: {
    x0: 300,
    x1: 1500,
    write: 1000,
    y: 850,
    w: 200,
    h: 80,
    color: 0xd040d0ff,
    duration: 4000,
    stopAt: 1500,
  },
  /** Right then Left within the Row's 180 ms: item 0 (its own colour) ends in view at x 0. */
  row: {
    y: 290,
    w: 200,
    h: 100,
    gap: 20,
    count: 15,
    color: 0x385f92ff,
    first: 0xe0e0e0ff,
  },
};

/**
 * roku-u03: curves SceneGraph has no name for, baked into keys and played on
 * the render thread. Two runs of `duration` from x0 to x1 are paused at `at`
 * (half way: Row's Left curve is at 0.776 of the way there, ease-in-cubic at
 * 0.128, a linear run at 0.5). A loop back and forth, waiting `delay` before
 * each way, is stopped then too: 2000 ms in, it waits at x1 before its second
 * way back (from 1800 to 2200 ms), where a loop without the delays, without
 * the way back or without the laps would not be. Each is probed against what
 * JS reads; the runs are slow, so the time a pause or a stop takes to reach
 * the device (a frame or a few) moves them a few pixels.
 */
export const U03 = {
  curves: [
    { easing: 'cubic-bezier(0.4, 0, 0.2, 1)', y: 960, color: 0x9050f0ff },
    { easing: 'ease-in-cubic', y: 1020, color: 0xf0a040ff },
  ],
  x0: 100,
  x1: 1500,
  w: 100,
  h: 50,
  duration: 6000,
  at: 3000,
  loop: {
    x0: 100,
    x1: 700,
    y: 180,
    w: 100,
    h: 60,
    color: 0xf06090ff,
    duration: 200,
    delay: 400,
    stopAt: 2000,
  },
};

/**
 * roku-u04: one driver plays x and y of a node in one op. `merge`: an eased x
 * run, and a linear y run started `yAt` ms into it, which must leave x on its
 * curve and end on its own; x is paused at `at`, where a linear x would be
 * 130 px ahead. `mount`: a linear x run whose node gets mountX
 * 0.5 at `mountAt`, which moves it left by half its width at once, paused at
 * `at`. `burst`: runs of `duration` that take each other over a turn apart,
 * `count` of them, `rounds` times: a pair started again in the pass that
 * stopped it, or never seen to stop, ends as ROKU_MOTION_LOST.
 */
export const U04 = {
  merge: {
    x0: 100,
    x1: 1300,
    y0: 10,
    y1: 80,
    w: 100,
    h: 30,
    color: 0x40e0c0ff,
    duration: 6000,
    at: 1800,
    yAt: 500,
    yDuration: 600,
  },
  mount: {
    x0: 200,
    x1: 1400,
    y: 130,
    w: 200,
    h: 30,
    color: 0xb0b030ff,
    duration: 6000,
    mountAt: 900,
    at: 1800,
  },
  burst: { count: 20, rounds: 3, duration: 100 },
};
