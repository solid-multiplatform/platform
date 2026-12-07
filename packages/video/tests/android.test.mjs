// The Media3 adapter (android.mjs) in Node, against stand-ins for
// NativeScript and Media3 (./fakes). It runs on an emulator through
// packages/platform/tests/cli/android-smoke.sh; this is what CI can check on
// every pull request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { playerConformance } from '../conformance.mjs';
import { installMedia3 } from './fakes/media3.mjs';
import { layout } from './fakes/nativescript-core.mjs';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@nativescript/core')
      return {
        url: new URL('./fakes/nativescript-core.mjs', import.meta.url).href,
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
const { androidVideo } = await import('../android.mjs');

const source = { src: 'asset:///app/film.mp4' };
const missing = { src: 'asset:///app/missing.mp4' };

// The live timers of this file: counted for the idle rule, and the
// intervals run by hand so that the adapter's one-second poll follows the
// simulated clock, not the wall. A zero-delay timeout is not counted: the
// adapter releases an engine that way, one turn after the frame that
// disposed it, and it is gone by itself.
const timers = new Map();
for (const kind of ['Timeout', 'Interval']) {
  const set = globalThis['set' + kind];
  const clear = globalThis['clear' + kind];
  globalThis['set' + kind] = (callback, delay, ...rest) => {
    const handle = set(
      (...args) => {
        if (kind === 'Timeout') timers.delete(handle);
        callback(...args);
      },
      delay,
      ...rest,
    );
    if (kind === 'Interval') timers.set(handle, callback);
    else if (delay > 0) timers.set(handle, undefined);
    return handle;
  };
  globalThis['clear' + kind] = (handle) => {
    timers.delete(handle);
    clear(handle);
  };
}
const intervals = () => Array.from(timers.values()).filter(Boolean);
const turn = () => new Promise((resolve) => setImmediate(resolve));

function harness(device = {}) {
  let media3;
  let surface;
  return {
    get media3() {
      return media3;
    },
    get surface() {
      return surface;
    },
    create() {
      media3 = installMedia3({ failures: [missing.src], ...device });
      surface = {
        container: layout(),
        alone: [],
        fullWindow: (on) => surface.alone.push(on),
      };
      return androidVideo.create(surface);
    },
    source,
    missing,
    async elapse(seconds) {
      media3.current?.advance(seconds);
      for (const tick of intervals()) tick();
      await turn();
    },
    tolerance: 0,
    scheduled: () => timers.size,
  };
}

test('the Media3 engine passes the conformance suite', async (t) => {
  const h = harness();
  for (const c of playerConformance(h)) await t.test(c.name, c.run);
});

test('the position is polled only while it moves', async () => {
  const h = harness();
  const player = await h.create();
  assert.equal(intervals().length, 0, 'a new player');
  await player.load(source);
  assert.equal(intervals().length, 0, 'loaded and paused');
  await player.play();
  assert.equal(intervals().length, 1, 'playing');
  await h.elapse(2);
  assert.equal(player.snapshot.position, 2);
  await player.pause();
  assert.equal(intervals().length, 0, 'paused');
  // A seek while paused is reported at once, without a poll, and leaves
  // the player paused while Media3 buffers.
  await player.seek(7);
  assert.equal(player.snapshot.position, 7);
  assert.equal(player.snapshot.state, 'paused');
  await h.elapse(0);
  assert.equal(player.snapshot.state, 'paused');
  assert.equal(intervals().length, 0, 'after a seek');
  await player.play();
  await h.elapse(5);
  assert.equal(player.snapshot.state, 'ended');
  assert.equal(intervals().length, 0, 'ended');
  await player.dispose();
  assert.equal(intervals().length, 0, 'disposed');
});

test('the rate reaches the engine of each source', async () => {
  const h = harness();
  const player = await h.create();
  assert.equal(player.capabilities.rate, true);
  await player.setRate(2);
  await player.load(source);
  assert.equal(h.media3.current.speed, 2, 'set before the source');
  await player.setRate(1.5);
  assert.equal(h.media3.current.speed, 1.5, 'set on the loaded source');
  await player.load(source);
  assert.equal(h.media3.players.length, 2);
  assert.equal(h.media3.current.speed, 1.5, 'kept for the next source');
  await player.play();
  await h.elapse(2);
  assert.equal(player.snapshot.position, 3);
  await player.dispose();
});

test('Media3 can select an exact video track and restore automatic selection', async () => {
  const h = harness();
  const player = h.create();
  try {
    await player.load(source);
    assert.equal(player.capabilities.quality, true);
    assert.deepEqual(
      player.snapshot.qualities.map((choice) => choice.height),
      [180, 360],
    );
    assert.equal(player.snapshot.quality, null);
    const second = player.snapshot.qualities[1].id;
    await player.selectQuality(second);
    assert.equal(player.snapshot.quality, second);
    assert.equal(h.media3.current.selected[2], 1);
    await player.selectQuality(null);
    assert.equal(player.snapshot.quality, null);
    assert.equal(h.media3.current.selected[2], 0);
  } finally {
    await player.dispose();
  }
});

test('Media3 advertises device DRM and hands the supplied license to the MediaItem', async () => {
  const h = harness({ drm: ['widevine'] });
  const player = h.create();
  try {
    assert.deepEqual(player.capabilities.drm, ['widevine']);
    await player.load({
      ...source,
      type: 'application/dash+xml',
      drm: {
        widevine: {
          licenseUrl: 'https://media.test/license',
          headers: { authorization: 'Bearer fixture' },
        },
      },
    });
    assert.equal(h.media3.current.mediaItem.type, 'application/dash+xml');
    assert.deepEqual(h.media3.current.mediaItem.drm, {
      scheme: 'widevine',
      licenseUri: 'https://media.test/license',
      forceDefaultLicenseUri: true,
      headers: { authorization: 'Bearer fixture' },
    });
  } finally {
    await player.dispose();
  }
});

test("the player's view fills the host's surface, under what is there", async () => {
  const h = harness();
  const container = layout();
  container.children.push('something the host put there');
  installMedia3();
  const player = androidVideo.create({ container });
  await player.load(source);
  assert.equal(container.children.length, 2);
  assert.equal(container.children[1], 'something the host put there');
  assert.ok(container.children[0].android.player, 'a PlayerView with a player');
  await player.dispose();
  assert.deepEqual(container.children, ['something the host put there']);
  void h;
});

test('with picture-in-picture declared, the engine passes the suite with it', async (t) => {
  const h = harness({ pip: true });
  for (const c of playerConformance(h)) await t.test(c.name, c.run);
});

test('picture-in-picture is offered only where the device and the manifest have it', async () => {
  for (const [device, pip, autoPip] of [
    [{ pip: true }, true, true],
    // Android 8 to 11: no auto-enter in the params.
    [{ pip: true, sdk: 30 }, true, false],
    [{ pip: true, sdk: 25 }, false, false],
    // The device has it, the app's manifest does not declare it.
    [{ pip: true, declared: false }, false, false],
    // A TV.
    [{ pip: false, declared: true }, false, false],
  ]) {
    const player = await harness(device).create();
    assert.equal(player.capabilities.pip, pip, JSON.stringify(device));
    assert.equal(player.capabilities.autoPip, autoPip, JSON.stringify(device));
    await player.dispose();
  }
});

test("the window takes the video's shape, and the surface takes the window", async () => {
  const h = harness({ pip: true });
  const player = await h.create();
  const { activity } = h.media3;
  await player.load(source);
  await player.play();
  await player.enterPip();
  assert.equal(player.snapshot.pip, true);
  // 160 by 90: sixteen to nine.
  assert.equal(activity.params.aspectRatio.value, 1.778);
  assert.deepEqual(h.surface.alone, [true]);
  // The window's own close or expand button: the system's doing.
  activity.change(false);
  assert.equal(player.snapshot.pip, false);
  assert.deepEqual(h.surface.alone, [true, false]);
  // Leaving through the player brings the task to the front.
  await player.enterPip();
  await player.exitPip();
  assert.equal(activity.started.length, 1);
  assert.equal(player.snapshot.pip, false);
  await player.dispose();
  assert.equal(activity.listeners.size, 0, 'nothing listens after dispose');
});

test('entering by itself is on only while the video plays', async () => {
  const h = harness({ pip: true });
  const player = await h.create();
  const { activity } = h.media3;
  await player.load(source);
  await player.setAutoPip(true);
  assert.equal(activity.params.autoEnter, false, 'paused');
  await player.play();
  assert.equal(activity.params.autoEnter, true, 'playing');
  await player.pause();
  assert.equal(activity.params.autoEnter, false, 'paused again');
  await player.play();
  await player.setAutoPip(false);
  assert.equal(activity.params.autoEnter, false, 'switched off');
  await player.setAutoPip(true);
  await player.dispose();
  assert.equal(activity.params.autoEnter, false, 'a disposed player');
});

test('stopping the activity pauses playback without a background service', async () => {
  const h = harness({ pip: true });
  const player = h.create();
  try {
    assert.equal(player.capabilities.backgroundAudio, false);
    await player.load(source);
    await player.play();
    await player.enterPip();
    h.media3.lifecycle('activityStopped');
    assert.equal(player.snapshot.state, 'playing');
    await player.exitPip();
    h.media3.lifecycle('activityStopped');
    assert.equal(player.snapshot.state, 'paused');
    await assert.rejects(player.play(), { code: 'not-allowed' });
    h.media3.lifecycle('activityStarted');
    await player.play();
    assert.equal(player.snapshot.state, 'playing');
  } finally {
    await player.dispose();
  }
});

test('background playback attaches each source with its metadata and releases it', async () => {
  const h = harness({ background: true });
  const player = h.create();
  const { playback } = h.media3;
  const artwork = 'https://example.test/cover.jpg';
  try {
    assert.equal(player.capabilities.backgroundAudio, true);
    assert.equal(player.capabilities.systemControls, true);
    await player.setBackgroundAudio(true);
    assert.equal(playback.current, undefined);
    await player.load({
      ...source,
      metadata: {
        title: 'Title',
        artist: 'Artist',
        album: 'Album',
        artwork: [{ src: artwork }],
      },
    });
    assert.equal(playback.current, h.media3.current);
    assert.deepEqual(playback.current.metadata, {
      title: 'Title',
      artist: 'Artist',
      album: 'Album',
      artwork,
    });
    await player.play();
    h.media3.lifecycle('activityStopped');
    assert.equal(player.snapshot.state, 'playing');
    await player.setBackgroundAudio(false);
    assert.equal(player.snapshot.state, 'paused');
    assert.equal(playback.current, undefined);
    h.media3.lifecycle('activityStarted');
    await player.setBackgroundAudio(true);
    const first = playback.current;
    await player.load(source);
    assert.notEqual(playback.current, first);
    assert.equal(playback.current, h.media3.current);
    await player.stop();
    assert.equal(playback.current, undefined);
    await player.load(source);
    assert.equal(playback.current, h.media3.current);
  } finally {
    await player.dispose();
  }
  assert.equal(playback.current, undefined);
});
