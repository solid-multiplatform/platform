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
