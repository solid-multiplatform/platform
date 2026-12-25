// The Android scene's surface and frame-rate vote: the shared canvas factory
// (hosts/android-tv/surface.mjs), the vote the presentation casts while the
// scene draws (hosts/android-tv/refresh-rate.mjs), and the display service's
// window request, which only an app's preferDisplayRefreshRate makes
// (hosts/nativescript/providers/android/display.ts).
//
// NativeScript and the canvas plugin resolve to stand-ins; `android` is a
// fake with the few classes the modules touch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const stubs = {
  '@nativescript/core':
    'export const Application = { get android() { return globalThis.refreshRateApp; } };',
  '@nativescript/canvas': 'export const Canvas = { useSurface: false };',
};
registerHooks({
  resolve(specifier, context, next) {
    const source = stubs[specifier];
    if (source !== undefined)
      return {
        url: 'data:text/javascript,' + encodeURIComponent(source),
        shortCircuit: true,
      };
    // The providers are TypeScript that import each other as `.js`.
    if (specifier.endsWith('.js') && context.parentURL?.endsWith('.ts')) {
      const ts = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL);
      if (existsSync(fileURLToPath(ts))) return next(ts.href, context);
    }
    return next(specifier, context);
  },
});

const logs = [];
let sdk = 36;
globalThis.android = {
  os: {
    Build: {
      VERSION: {
        get SDK_INT() {
          return sdk;
        },
      },
    },
  },
  util: { Log: { d: (tag, line) => logs.push(`${tag}: ${line}`) } },
  view: { Display: { DEFAULT_DISPLAY: 0 } },
  content: { Context: { DISPLAY_SERVICE: 'display' } },
};

const { Canvas } = await import('@nativescript/canvas');
const { sceneCanvasFactory, sceneSurfaceView } =
  await import('../../hosts/android-tv/surface.mjs');
const {
  CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS,
  bindFrameRateVote,
  createFrameRateVote,
} = await import('../../hosts/android-tv/refresh-rate.mjs');
const { createPresentation } =
  await import('../../hosts/android-tv/presentation.mjs');
const { display } =
  await import('../../hosts/nativescript/providers/android/display.ts');

/** A Surface that records its votes. */
function fakeSurface() {
  return {
    valid: true,
    votes: [],
    isValid() {
      return this.valid;
    },
    setFrameRate(...args) {
      this.votes.push(args);
    },
  };
}

/** A vote over a fake Surface; `current` is what `surface()` answers. */
function fakeVote({ level = 36, current = fakeSurface(), rate = 120 } = {}) {
  const lines = [];
  const state = { current, reads: 0 };
  const voter = createFrameRateVote({
    sdk: level,
    surface: () => state.current,
    rate: () => {
      state.reads++;
      return rate;
    },
    log: (line) => lines.push(line),
  });
  return { voter, state, lines, surface: current };
}

test('the canvas factory makes a SurfaceView above media surfaces by default', () => {
  const made = [];
  class CanvasView {
    constructor() {
      const order = [];
      this.order = order;
      this.useSurface = Canvas.useSurface;
      this.android = {
        getSurfaceView: () => ({
          setZOrderMediaOverlay: (on) => order.push(['mediaOverlay', on]),
        }),
      };
      made.push(this);
    }
  }
  Canvas.useSurface = 'before';
  const canvas = sceneCanvasFactory()(CanvasView);
  assert.equal(canvas, made[0]);
  assert.equal(canvas.useSurface, true, 'the plugin read useSurface = true');
  assert.deepEqual(canvas.order, [['mediaOverlay', true]]);
  assert.equal(Canvas.useSurface, 'before', 'the static is restored');

  const texture = sceneCanvasFactory('texture-view')(CanvasView);
  assert.equal(texture.useSurface, false);
  assert.deepEqual(texture.order, [], 'no z-order for a TextureView');
  assert.equal(Canvas.useSurface, 'before');

  assert.throws(() => sceneCanvasFactory('gl-view'), TypeError);
});

test('the scene SurfaceView is the one the canvas attached', () => {
  const attached = { getParent: () => ({}) };
  const detached = { getParent: () => null };
  assert.equal(
    sceneSurfaceView({ android: { getSurfaceView: () => attached } }),
    attached,
  );
  assert.equal(
    sceneSurfaceView({ android: { getSurfaceView: () => detached } }),
    undefined,
    'a TextureView canvas leaves its SurfaceView unattached',
  );
  assert.equal(sceneSurfaceView({}), undefined);
});

test('one seamless-only vote on arm, and setFrameRate(0) on disarm', () => {
  const { voter, surface, lines } = fakeVote();
  assert.equal(CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS, 0);
  voter.vote(true);
  assert.deepEqual(surface.votes, [[120, 2, 0]]);
  voter.vote(false);
  assert.deepEqual(surface.votes, [
    [120, 2, 0],
    [0, 2, 0],
  ]);
  // Each line is logged once, however often the scene starts and stops.
  voter.vote(true);
  voter.vote(false);
  assert.equal(surface.votes.length, 4);
  assert.deepEqual(lines, [
    'vote 120 Hz on the scene surface (ONLY_IF_SEAMLESS, compatibility AT_LEAST)',
    'clear the scene surface vote (setFrameRate 0)',
  ]);
});

test('the presentation votes when the chain starts and clears when it stops, never per frame', () => {
  const { voter, surface } = fakeVote();
  const queued = [];
  const presentation = createPresentation({
    setContinuous: () => {},
    postVsync: (tick) => queued.push(tick),
    vote: voter.vote,
  });
  assert.deepEqual(surface.votes, [], 'no vote at creation');
  for (let frame = 0; frame < 100; frame++) presentation.frameRequested();
  assert.deepEqual(surface.votes, [[120, 2, 0]]);
  presentation.idle();
  queued.shift()();
  assert.equal(surface.votes.length, 1, 'held through the stop countdown');
  queued.shift()();
  assert.deepEqual(surface.votes.at(-1), [0, 2, 0]);
  // A suspend while drawing withdraws it too.
  presentation.frameRequested();
  presentation.suspend();
  assert.deepEqual(surface.votes.slice(2), [
    [120, 2, 0],
    [0, 2, 0],
  ]);
});

test('a new Surface gets the vote again while the scene draws, and not when idle', () => {
  const { voter, state } = fakeVote();
  voter.vote(true);
  // The SurfaceView was hidden and shown again: a Surface with no vote.
  state.current.valid = false;
  state.current = fakeSurface();
  voter.surfaceCreated();
  assert.deepEqual(state.current.votes, [[120, 2, 0]]);
  voter.vote(false);
  const idle = fakeSurface();
  state.current = idle;
  voter.surfaceCreated();
  assert.deepEqual(idle.votes, [], 'nothing to ask for while idle');
  // The display is read again for a new Surface only.
  assert.equal(state.reads, 2);
});

test('a Surface that is gone is not cleared, and one not created yet is voted when it is', () => {
  const { voter, state } = fakeVote({ current: undefined });
  voter.vote(true);
  const created = fakeSurface();
  state.current = created;
  voter.surfaceCreated();
  assert.deepEqual(created.votes, [[120, 2, 0]]);
  state.current = undefined;
  voter.vote(false);
  assert.deepEqual(created.votes, [[120, 2, 0]], 'no call on a dead Surface');
});

test('older systems: DEFAULT compatibility, the two-argument call on API 30, nothing before', () => {
  const at35 = fakeVote({ level: 35 });
  at35.voter.vote(true);
  assert.deepEqual(at35.surface.votes, [[120, 0, 0]]);
  const at30 = fakeVote({ level: 30 });
  at30.voter.vote(true);
  at30.voter.vote(false);
  assert.deepEqual(at30.surface.votes, [
    [120, 0],
    [0, 0],
  ]);
  const at29 = fakeVote({ level: 29 });
  at29.voter.vote(true);
  assert.deepEqual(at29.surface.votes, []);
  assert.match(at29.lines[0], /before API 30/);
});

test('a TextureView scene casts no vote and says so once', () => {
  const { voter, lines } = fakeVote({ current: null });
  voter.vote(true);
  voter.vote(false);
  voter.vote(true);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /TextureView.*only the window request/);
});

test('a vote the system refuses is logged, not thrown', () => {
  const surface = fakeSurface();
  surface.setFrameRate = () => {
    throw new Error('Invalid argument');
  };
  const { voter, lines } = fakeVote({ current: surface });
  voter.vote(true);
  voter.vote(false);
  assert.deepEqual(lines, ['setFrameRate(120) failed: Invalid argument']);
});

/** An Android app whose display has 60 and 120 Hz modes at 1080x2400. */
function fakeApp() {
  const mode = (id, hz, width = 1080, height = 2400) => ({
    getModeId: () => id,
    getRefreshRate: () => hz + 0.000004,
    getPhysicalWidth: () => width,
    getPhysicalHeight: () => height,
  });
  const modes = [mode(1, 60), mode(2, 120), mode(3, 144, 720, 1600)];
  const writes = [];
  const attributes = { preferredRefreshRate: 0, preferredDisplayModeId: 0 };
  const window = {
    getAttributes: () => attributes,
    setAttributes: (value) =>
      writes.push({
        preferredRefreshRate: value.preferredRefreshRate,
        preferredDisplayModeId: value.preferredDisplayModeId,
      }),
  };
  const app = {
    context: {
      getSystemService: () => ({
        getDisplay: () => ({
          getMode: () => modes[0],
          getSupportedModes: () => modes,
        }),
      }),
    },
    foregroundActivity: { getWindow: () => window },
  };
  return { app, writes };
}

test('the host never pins the display mode; preferDisplayRefreshRate does', () => {
  sdk = 36;
  logs.length = 0;
  const { app, writes } = fakeApp();
  globalThis.refreshRateApp = app;
  const surface = fakeSurface();
  const view = {
    getParent: () => ({}),
    getHolder: () => ({ getSurface: () => surface }),
  };
  const listeners = new Map();
  const canvas = {
    android: { getSurfaceView: () => view },
    on: (name, listener) => listeners.set(name, listener),
    off: (name, listener) => {
      if (listeners.get(name) === listener) listeners.delete(name);
    },
  };
  const bound = bindFrameRateVote(canvas);
  assert.deepEqual([...listeners.keys()], ['surfaceCreated']);
  bound.vote(true);
  // The fastest mode at the resolution shown: 144 Hz is at another one.
  assert.deepEqual(surface.votes, [[120, 2, 0]]);
  listeners.get('surfaceCreated')();
  assert.deepEqual(surface.votes.at(-1), [120, 2, 0]);
  bound.dispose();
  assert.deepEqual(surface.votes.at(-1), [0, 2, 0]);
  assert.equal(listeners.size, 0);
  assert.deepEqual(writes, [], 'no preferredDisplayModeId write');
  assert.ok(
    logs.some((line) => /^SolidRefresh: .*ONLY_IF_SEAMLESS/.test(line)),
  );

  // The app asks: the window is pinned to the mode at the current size.
  const port = display(app);
  port.prefer('highest');
  assert.deepEqual(writes.at(-1), {
    preferredRefreshRate: 120.000004,
    preferredDisplayModeId: 2,
  });
  port.prefer(60);
  assert.deepEqual(writes.at(-1), {
    preferredRefreshRate: 60,
    preferredDisplayModeId: 1,
  });
  globalThis.refreshRateApp = undefined;
});
