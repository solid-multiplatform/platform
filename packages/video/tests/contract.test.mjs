import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptPlayer } from '../adapt.mjs';
import { playerConformance } from '../conformance.mjs';
import { CapabilityError, PlayerError } from '../contract.mjs';
import { createFakePlayer } from '../fake.mjs';
import { PlayerOperationError } from '../native.mjs';
import { nativeSim } from './native-sim.mjs';

const source = { src: 'https://media.test/title.mp4' };
const missing = { src: 'https://media.test/missing.mp4' };
const live = { src: 'https://media.test/live.m3u8' };

// Pending timers, counted by wrapping the globals for the life of this file.
const pending = new Set();
for (const kind of ['Timeout', 'Interval']) {
  const set = globalThis['set' + kind];
  const clear = globalThis['clear' + kind];
  globalThis['set' + kind] = (callback, ...rest) => {
    const handle = set(
      (...args) => {
        if (kind === 'Timeout') pending.delete(handle);
        callback(...args);
      },
      ...rest,
    );
    pending.add(handle);
    return handle;
  };
  globalThis['clear' + kind] = (handle) => {
    pending.delete(handle);
    clear(handle);
  };
}

test('the fake player passes the conformance suite', async (t) => {
  let player;
  const harness = {
    create: () =>
      (player = createFakePlayer({
        audioTracks: [
          { id: 'en', label: 'English', language: 'en' },
          { id: 'fr', label: 'Français', language: 'fr' },
        ],
        textTracks: [{ id: 'cc', label: 'English' }],
        qualities: [
          { id: '720', label: '720p', width: 1280, height: 720, bitrate: 3e6 },
        ],
        failures: { [missing.src]: 'not-found' },
        live: { [live.src]: 4 },
      })),
    source,
    missing,
    missingCode: 'not-found',
    live,
    outage: {
      begin: () => player.outage(true),
      end: () => player.outage(false),
    },
    async elapse(seconds) {
      player.advance(seconds);
    },
    tolerance: 0,
    scheduled: () => pending.size,
  };
  for (const c of playerConformance(harness)) await t.test(c.name, c.run);
});

test('the fake player without capabilities passes it too', async (t) => {
  let player;
  const harness = {
    create: () =>
      (player = createFakePlayer({
        failures: { [missing.src]: 'network' },
        capabilities: {
          rate: false,
          volume: false,
          mute: false,
          audioTracks: false,
          textTracks: false,
          quality: false,
          headers: false,
          drm: [],
          pip: false,
          autoPip: false,
          backgroundAudio: false,
        },
      })),
    source,
    missing,
    async elapse(seconds) {
      player.advance(seconds);
    },
  };
  for (const c of playerConformance(harness)) await t.test(c.name, c.run);
});

test('NativePlayer behind adaptPlayer passes the conformance suite', async (t) => {
  let sim;
  const harness = {
    create() {
      sim = nativeSim({ failures: { [missing.src]: 'expired-source' } });
      return adaptPlayer(sim.player);
    },
    source,
    missing,
    elapse: (seconds) => sim.elapse(seconds),
    tolerance: 0,
    scheduled: () => pending.size,
  };
  for (const c of playerConformance(harness)) await t.test(c.name, c.run);
});

test("NativePlayer with a target's features passes the conformance suite", async (t) => {
  let sim;
  const harness = {
    create() {
      sim = nativeSim({ failures: { [missing.src]: 'connection-failed' } });
      const watchers = new Set();
      const mode = (active) => {
        for (const watcher of watchers) watcher(active);
      };
      return adaptPlayer(sim.player, {
        rate: { set() {} },
        pip: {
          enter: async () => mode(true),
          exit: async () => mode(false),
          subscribe(watcher) {
            watchers.add(watcher);
            return () => watchers.delete(watcher);
          },
        },
        autoPip: { set() {} },
        backgroundAudio: { set() {} },
      });
    },
    source,
    missing,
    elapse: (seconds) => sim.elapse(seconds),
    tolerance: 0,
    scheduled: () => pending.size,
  };
  for (const c of playerConformance(harness)) await t.test(c.name, c.run);
});

test('a feature is asked first, and its refusal changes nothing', async () => {
  const calls = [];
  const player = adaptPlayer(nativeSim().player, {
    rate: {
      set(rate) {
        calls.push(rate);
        if (rate > 4) throw new PlayerError('not-allowed', 'Too fast');
      },
    },
    pip: {
      enter() {
        throw new PlayerError('not-allowed', 'Needs a gesture');
      },
      exit() {},
      subscribe: () => () => {},
    },
  });
  // A setting is taken with no source loaded, and kept.
  await player.setRate(2);
  assert.equal(player.snapshot.rate, 2);
  await assert.rejects(player.setRate(8), { code: 'not-allowed' });
  assert.equal(player.snapshot.rate, 2);
  assert.deepEqual(calls, [2, 8]);
  await player.load(source);
  assert.equal(player.snapshot.rate, 2);
  await assert.rejects(player.enterPip(), { code: 'not-allowed' });
  assert.equal(player.snapshot.pip, false);
  // Absent features stay capability errors.
  await assert.rejects(player.setAutoPip(true), { capability: 'autoPip' });
  await player.dispose();
});

test('the system ending picture-in-picture reaches the snapshot', async () => {
  let report;
  let watching = 0;
  const player = adaptPlayer(nativeSim().player, {
    pip: {
      enter() {},
      exit() {},
      subscribe(watcher) {
        report = watcher;
        watching++;
        return () => watching--;
      },
    },
  });
  await player.load(source);
  const seen = [];
  player.subscribe((snapshot) => seen.push(snapshot.pip));
  report(true);
  report(false);
  assert.deepEqual(seen, [true, false]);
  await player.dispose();
  assert.equal(watching, 0, 'the feature is not watched after dispose');
  report(true);
  assert.equal(player.snapshot.pip, false);
});

test('capabilities come from what the engine declares', () => {
  const plain = adaptPlayer(nativeSim().player).capabilities;
  assert.deepEqual(plain, {
    engine: 'sim',
    rate: false,
    volume: true,
    mute: true,
    audioTracks: true,
    textTracks: true,
    quality: false,
    headers: false,
    drm: [],
    pip: false,
    autoPip: false,
    backgroundAudio: false,
  });
  // Roku's declaration: mute only, and request headers.
  const roku = adaptPlayer(
    nativeSim({
      features: { canSetVolume: false, canUseRequestHeaders: true },
    }).player,
  ).capabilities;
  assert.equal(roku.volume, false);
  assert.equal(roku.mute, true);
  assert.equal(roku.headers, true);
});

test('load hands the engine the media itself', async () => {
  const sim = nativeSim({ features: { canUseRequestHeaders: true } });
  const player = adaptPlayer(sim.player);
  await player.load({
    src: 'https://media.test/live',
    type: 'application/vnd.apple.mpegurl',
    headers: { authorization: 'Bearer test' },
    live: true,
  });
  const request = sim.opened[0];
  assert.equal(request.url, 'https://media.test/live');
  assert.equal(request.kind, 'live');
  assert.equal(request.paused, true);
  assert.equal(request.deliveryFormat, 'hls');
  assert.equal(request.adoptEngineDuration, true);
  assert.deepEqual(request.authorization, {
    headers: { authorization: 'Bearer test' },
  });
  assert.equal(player.snapshot.live, true);
  await player.dispose();
});

test('a legacy engine reports no window and no live edge, and stamps its positions', async () => {
  const sim = nativeSim();
  const player = adaptPlayer(sim.player);
  await player.load(source);
  assert.deepEqual(player.snapshot.seekableRange, { start: 0, end: 10 });
  assert.equal(player.snapshot.liveEdge, null);
  await assert.rejects(player.seekToLive(), { code: 'unsupported' });
  await player.play();
  const before = performance.now();
  await sim.elapse(1);
  const s = player.snapshot;
  assert.equal(s.position, 1);
  assert.ok(s.positionAt >= before && s.positionAt <= performance.now());
  // A live source: no duration, no window, no seek.
  await player.load({ ...source, live: true });
  assert.equal(player.snapshot.live, true);
  assert.equal(player.snapshot.duration, null);
  assert.equal(player.snapshot.seekableRange, null);
  await assert.rejects(player.seek(1), { code: 'unsupported' });
  await assert.rejects(player.seekToLive(), { code: 'unsupported' });
  await player.dispose();
});

test('a legacy engine opens a load with play playing, after the sound is set', async () => {
  const sim = nativeSim();
  const player = adaptPlayer(sim.player);
  await player.load(source, { play: true });
  assert.equal(sim.opened[0].paused, false);
  assert.equal(player.snapshot.state, 'playing');
  await player.setMuted(true);
  await player.load(source, { play: true });
  assert.equal(sim.opened[1].paused, true);
  assert.deepEqual(sim.calls.at(-1), ['muted', true]);
  assert.equal(player.snapshot.state, 'playing');
  await player.dispose();
});

test('load gives the engine the first supported DRM license with its certificate and headers', async () => {
  const sim = nativeSim();
  const player = adaptPlayer(sim.player, { drm: ['fairplay'] });
  const license = {
    licenseUrl: 'https://media.test/license',
    certificateUrl: 'https://media.test/certificate',
    headers: { authorization: 'Bearer fixture' },
  };
  try {
    await player.load({
      ...source,
      drm: {
        widevine: { licenseUrl: 'https://media.test/other' },
        fairplay: license,
      },
    });
    assert.deepEqual(player.capabilities.drm, ['fairplay']);
    assert.deepEqual(sim.opened[0].drm, { system: 'fairplay', license });
    await assert.rejects(
      player.load({
        ...source,
        drm: { widevine: { licenseUrl: 'https://media.test/other' } },
      }),
      { name: 'CapabilityError', capability: 'drm' },
    );
    assert.equal(sim.opened.length, 1);
  } finally {
    await player.dispose();
  }
});

test('an engine error becomes a PlayerError with the engine error as its cause', async () => {
  const codes = {
    'connection-failed': 'network',
    'authorization-failed': 'unauthorized',
    'expired-source': 'not-found',
    'unsupported-format': 'unsupported-format',
    'engine-unavailable': 'engine-unavailable',
    'prepare-failed': 'load-failed',
    'performance-limited': 'unknown',
  };
  for (const [from, to] of Object.entries(codes)) {
    const player = adaptPlayer(
      nativeSim({ failures: { [source.src]: from } }).player,
    );
    const error = await player.load(source).catch((caught) => caught);
    assert.ok(error instanceof PlayerError, from);
    assert.equal(error.code, to, from);
    assert.ok(error.cause instanceof PlayerOperationError, from);
    assert.equal(player.snapshot.error.code, to, from);
    await player.dispose();
  }
});

test('volume and mute set before a source reach the driver of each source', async () => {
  const sim = nativeSim();
  const player = adaptPlayer(sim.player);
  await player.setVolume(0.25);
  await player.setMuted(true);
  assert.deepEqual(sim.calls, []);
  await player.load(source);
  await player.load(source);
  assert.deepEqual(sim.calls, [
    ['volume', 0.25],
    ['muted', true],
    ['volume', 0.25],
    ['muted', true],
  ]);
  await player.dispose();
});

test('tracks the device cannot play are not listed', async () => {
  const player = adaptPlayer(nativeSim().player);
  await player.load(source);
  assert.deepEqual(player.snapshot.audioTracks, [
    { id: 'audio:en', label: 'English', language: 'en' },
    { id: 'audio:fr', label: 'Français', language: 'fr' },
  ]);
  const listed = player.snapshot.audioTracks;
  await player.selectTextTrack('text:en');
  assert.equal(player.snapshot.audioTracks, listed);
  await assert.rejects(player.selectAudioTrack('audio:dts'), {
    code: 'unsupported',
  });
  await player.dispose();
});

test('an engine that selects quality but reports none lists none', async () => {
  // An engine may have `selectQuality`, leave `qualities` out of its
  // snapshot for a plain file, and refuse any selection on one.
  const sim = nativeSim();
  sim.player.selectQuality = async () => {
    throw new PlayerOperationError(
      'unsupported-operation',
      'Quality selection is unavailable.',
    );
  };
  const player = adaptPlayer(sim.player);
  assert.equal(player.capabilities.quality, true);
  await player.load(source);
  assert.deepEqual(player.snapshot.qualities, []);
  assert.equal(player.snapshot.quality, null);
  await assert.rejects(player.selectQuality('1080'), { code: 'unsupported' });
  await player.selectQuality(null);
  await player.dispose();
});

// The vendored shape's snapshot with nothing loaded.
const VENDORED_IDLE = {
  sessionId: 0,
  state: 'idle',
  kind: null,
  time: { positionSeconds: 0, durationSeconds: null },
  tracks: { audio: [], text: [], selectedAudioId: null, selectedTextId: null },
  error: null,
};

// An engine of the vendored shape that the test drives by hand.
function manualEngine(open) {
  const listeners = new Set();
  const engine = {
    capabilities: { engine: 'manual' },
    snapshot: VENDORED_IDLE,
    publish(patch) {
      engine.snapshot = { ...engine.snapshot, ...patch };
      for (const listener of listeners) listener(engine.snapshot);
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(engine.snapshot);
      return () => listeners.delete(listener);
    },
    open,
    stopped: 0,
    async stop() {
      engine.stopped++;
      engine.publish({ state: 'stopped' });
    },
    async dispose() {},
  };
  return engine;
}

test('a source the engine refuses before it changes state still ends in error', async () => {
  // An engine may reject a URL it will not fetch before it starts a
  // session, and keep the one before.
  const engine = manualEngine(async (request) => {
    if (!request.url.startsWith('https:'))
      throw new PlayerOperationError(
        'authorization-unsupported',
        'This media delivery requires a secure gateway.',
      );
    engine.publish({ state: 'paused', kind: 'vod' });
  });
  const player = adaptPlayer(engine);
  await player.load(source);
  for (const stopped of [1, 2]) {
    await assert.rejects(player.load({ src: 'blob:test' }), {
      name: 'PlayerError',
      code: 'unsupported',
    });
    assert.equal(engine.stopped, stopped, 'the source before is released');
    assert.equal(player.snapshot.state, 'error');
    assert.equal(player.snapshot.error.code, 'unsupported');
  }
  await player.load(source);
  assert.equal(player.snapshot.state, 'paused');
  assert.equal(player.snapshot.error, null);
});

test('an overtaken load rejects even when the engine resolves it', async () => {
  // An engine may resolve the open a later one replaced.
  const engine = manualEngine(async () => {
    engine.publish({ state: 'paused', kind: 'vod' });
  });
  const player = adaptPlayer(engine);
  const first = player.load(source);
  const second = player.load(source);
  await assert.rejects(first, { name: 'PlayerError', code: 'aborted' });
  await second;
});

test("a capability error is one thing to an app, whichever package's it is", () => {
  // What the platform's class makes (src/sdk/registry.ts), which this
  // package cannot import: an Error with that name and a string capability.
  const fromPlatform = Object.assign(
    new Error('Unavailable capability: videoSurface'),
    { name: 'CapabilityError', capability: 'videoSurface' },
  );
  assert.ok(fromPlatform instanceof CapabilityError);
  assert.ok(new CapabilityError('pip') instanceof CapabilityError);
  // The shape is what counts, and only the shape.
  assert.equal(
    new PlayerError('aborted', 'x') instanceof CapabilityError,
    false,
  );
  assert.equal(new Error('CapabilityError') instanceof CapabilityError, false);
  assert.equal(
    Object.assign(new Error('x'), { name: 'CapabilityError' }) instanceof
      CapabilityError,
    false,
  );
  assert.equal(null instanceof CapabilityError, false);
  assert.equal('CapabilityError' instanceof CapabilityError, false);
});

test('a capability error names the capability', () => {
  const error = new CapabilityError('pip');
  assert.equal(error.name, 'CapabilityError');
  assert.equal(error.capability, 'pip');
  assert.equal(error.message, 'Unavailable capability: pip');
});
