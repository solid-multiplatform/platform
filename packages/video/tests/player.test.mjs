import test from 'node:test';
import assert from 'node:assert/strict';
import { PlayerError } from '../contract.mjs';
import { createFakePlayer } from '../fake.mjs';
import { createPlayer, sourceFormat } from '../player.mjs';

// A driver that records what it is given and reports only when told to.
function recorder(capabilities = {}) {
  const driver = {
    capabilities: {
      engine: 'recorder',
      headers: true,
      drm: ['clearkey'],
      ...capabilities,
    },
    requests: [],
    reports: [],
    calls: [],
    load(request, signal, report) {
      driver.requests.push(request);
      driver.reports.push(report);
      report({
        position: request.startAt,
        duration: 10,
        seekableRange: { start: 0, end: 10 },
      });
    },
    play: () => driver.calls.push('play'),
    pause: () => driver.calls.push('pause'),
    seek: (seconds) => driver.calls.push(['seek', seconds]),
    stop: () => driver.calls.push('stop'),
    dispose: () => driver.calls.push('dispose'),
  };
  return driver;
}

test('Source.type decides the format, in any case; without it the path does', async () => {
  const cases = [
    ['https://cdn.test/live', 'application/x-mpegURL', 'hls'],
    ['https://cdn.test/live', 'APPLICATION/VND.APPLE.MPEGURL', 'hls'],
    ['https://cdn.test/radio', 'audio/mpegurl', 'hls'],
    ['https://cdn.test/get.php?output=ts', 'application/dash+xml', 'dash'],
    ['https://cdn.test/channel', 'video/mp2t', 'progressive'],
    ['https://cdn.test/a.m3u8', 'video/mp4', 'progressive'],
    ['https://cdn.test/song', 'audio/ogg; codecs="opus"', 'progressive'],
    ['https://cdn.test/a.m3u8?token=x', undefined, 'hls'],
    ['https://cdn.test/A.M3U8#t=4', undefined, 'hls'],
    ['https://cdn.test/a.mpd?token=x', undefined, 'dash'],
    ['https://cdn.test/a.mp4', undefined, 'progressive'],
    ['https://cdn.test/m3u8/file', undefined, 'progressive'],
    ['https://cdn.test/a.m3u8', 'application/octet-stream', 'hls'],
  ];
  for (const [src, type, format] of cases)
    assert.equal(sourceFormat(src, type), format, `${src} ${type}`);
  // And the driver is handed the same.
  const driver = recorder();
  const player = createPlayer(driver);
  for (const [src, type, format] of cases) {
    await player.load({ src, type });
    assert.equal(driver.requests.at(-1).format, format, `${src} ${type}`);
  }
  assert.equal(driver.requests[0].mime, 'application/x-mpegurl');
  assert.equal(driver.requests[6].mime, 'audio/ogg; codecs="opus"');
  assert.equal(driver.requests[7].mime, null);
});

test('load hands the driver one normalized request', async () => {
  const driver = recorder();
  const player = createPlayer(driver);
  const license = { licenseUrl: 'https://licence.test/' };
  await player.load({
    src: 'https://cdn.test/a.m3u8',
    headers: { authorization: 'Bearer x' },
    drm: { widevine: { licenseUrl: 'https://other.test/' }, clearkey: license },
    startAt: 4,
    live: true,
    metadata: { title: 'A' },
  });
  await player.load({
    src: 'https://cdn.test/b.mp4',
    headers: {},
    startAt: -2,
  });
  assert.deepEqual(driver.requests, [
    {
      src: 'https://cdn.test/a.m3u8',
      format: 'hls',
      mime: null,
      headers: { authorization: 'Bearer x' },
      drm: { system: 'clearkey', license },
      startAt: 4,
      live: true,
      metadata: { title: 'A' },
      play: false,
    },
    {
      src: 'https://cdn.test/b.mp4',
      format: 'progressive',
      mime: null,
      headers: null,
      drm: null,
      startAt: 0,
      live: false,
      metadata: null,
      play: false,
    },
  ]);
  assert.ok(driver.requests.every(Object.isFrozen));
});

test('capabilities are read once, frozen, and the same before and after a load', async () => {
  let reads = 0;
  const driver = recorder();
  const declared = driver.capabilities;
  Object.defineProperty(driver, 'capabilities', {
    get() {
      reads++;
      // An engine that would answer differently per source is not asked again.
      return reads === 1
        ? declared
        : { ...declared, audioTracks: !declared.audioTracks };
    },
  });
  const player = createPlayer(driver);
  const before = player.capabilities;
  assert.ok(Object.isFrozen(before));
  assert.ok(Object.isFrozen(before.drm));
  assert.deepEqual(before, {
    engine: 'recorder',
    rate: false,
    volume: false,
    mute: false,
    audioTracks: false,
    textTracks: false,
    quality: false,
    headers: true,
    drm: ['clearkey'],
    pip: false,
    autoPip: false,
    backgroundAudio: false,
  });
  await player.load({ src: 'https://cdn.test/a.m3u8' });
  await player.stop();
  await player.load({ src: 'https://cdn.test/b.m3u8' });
  assert.equal(player.capabilities, before);
  assert.equal(reads, 1);
});

test('a report from an overtaken load changes nothing', async () => {
  const driver = recorder();
  let release;
  driver.load = (request, signal, report) => {
    driver.reports.push(report);
    driver.requests.push({ request, signal });
    if (driver.requests.length === 1)
      return new Promise((resolve) => (release = resolve));
    report({ position: 1, duration: 10, seekableRange: { start: 0, end: 10 } });
  };
  const player = createPlayer(driver);
  const first = player.load({ src: 'https://cdn.test/a.m3u8' });
  const second = player.load({ src: 'https://cdn.test/b.m3u8' });
  await second;
  assert.equal(driver.requests[0].signal.aborted, true);
  assert.equal(driver.requests[1].signal.aborted, false);
  const settled = player.snapshot;
  driver.reports[0]({
    state: 'playing',
    position: 9,
    audioTracks: [{ id: 'x', label: 'X' }],
  });
  release();
  await assert.rejects(first, { name: 'PlayerError', code: 'aborted' });
  assert.equal(player.snapshot, settled);
  assert.equal(player.snapshot.position, 1);
  // After a stop, the report of the source that was in place is dropped too.
  await player.stop();
  const stopped = player.snapshot;
  driver.reports[1]({ state: 'playing', position: 5 });
  assert.equal(player.snapshot, stopped);
  assert.equal(stopped.state, 'idle');
});

test('lists keep their identity until an item changes', async () => {
  const driver = recorder({ audioTracks: true });
  const player = createPlayer(driver);
  await player.load({ src: 'https://cdn.test/a.m3u8' });
  const report = driver.reports[0];
  report({ audioTracks: [{ id: 'en', label: 'English', language: 'en' }] });
  const listed = player.snapshot.audioTracks;
  const snapshot = player.snapshot;
  report({ audioTracks: [{ id: 'en', label: 'English', language: 'en' }] });
  assert.equal(player.snapshot, snapshot, 'an equal report publishes nothing');
  report({
    position: 2,
    audioTracks: [{ id: 'en', label: 'English', language: 'en', extra: 1 }],
  });
  assert.equal(player.snapshot.audioTracks, listed);
  assert.ok(Object.isFrozen(listed[0]));
  report({ audioTracks: [{ id: 'en', label: 'Anglais', language: 'en' }] });
  assert.notEqual(player.snapshot.audioTracks, listed);
  assert.deepEqual(player.snapshot.audioTracks, [
    { id: 'en', label: 'Anglais', language: 'en' },
  ]);
});

test('a load the driver refuses leaves error; one that fails later is reported', async () => {
  const driver = recorder();
  driver.load = (request, signal, report) => {
    driver.reports.push(report);
    if (request.src.endsWith('refused.mp4'))
      throw new Error('No decoder for this');
  };
  const player = createPlayer(driver);
  await assert.rejects(player.load({ src: 'https://cdn.test/refused.mp4' }), {
    name: 'PlayerError',
    code: 'load-failed',
    message: 'No decoder for this',
  });
  assert.equal(player.snapshot.state, 'error');
  assert.deepEqual(player.snapshot.error, {
    code: 'load-failed',
    message: 'No decoder for this',
  });
  await player.load({ src: 'https://cdn.test/a.mp4' });
  assert.equal(player.snapshot.state, 'paused');
  assert.equal(player.snapshot.error, null);
  driver.reports[1]({
    state: 'error',
    error: { code: 'network', message: 'Gone' },
  });
  assert.deepEqual(player.snapshot.error, { code: 'network', message: 'Gone' });
  await assert.rejects(player.play(), { code: 'invalid-state' });
});

test('settings reach the driver with or without a source, and stay across sources', async () => {
  const driver = recorder({ rate: true, volume: true, mute: true });
  const calls = [];
  driver.setRate = (rate) => void calls.push(['rate', rate]);
  driver.setVolume = (level) => void calls.push(['volume', level]);
  driver.setMuted = (muted) => void calls.push(['muted', muted]);
  const player = createPlayer(driver);
  await player.setVolume(3);
  await player.setMuted(1);
  await player.setRate(1.5);
  await player.load({ src: 'https://cdn.test/a.mp4' });
  await player.load({ src: 'https://cdn.test/b.mp4' });
  assert.deepEqual(calls, [
    ['volume', 1],
    ['muted', true],
    ['rate', 1.5],
  ]);
  assert.equal(player.snapshot.volume, 1);
  assert.equal(player.snapshot.muted, true);
  assert.equal(player.snapshot.rate, 1.5);
});

test('the driver lives as long as the player', async () => {
  const driver = recorder();
  let made = 0;
  const player = createPlayer({
    ...driver,
    capabilities: driver.capabilities,
    load: (...args) => (made++, driver.load(...args)),
  });
  await player.load({ src: 'https://cdn.test/a.mp4' });
  await player.play();
  await player.stop();
  await player.load({ src: 'https://cdn.test/b.mp4' });
  await player.dispose();
  await player.dispose();
  assert.equal(made, 2);
  assert.deepEqual(driver.calls, ['play', 'stop', 'dispose']);
  await assert.rejects(player.load({ src: 'https://cdn.test/c.mp4' }), {
    code: 'invalid-state',
  });
});

test('the system closing picture-in-picture reaches the snapshot', async () => {
  const driver = recorder({ pip: true });
  let report;
  driver.connect = (listener) => (report = listener);
  driver.enterPip = () => report({ pip: true });
  driver.exitPip = () => {};
  const player = createPlayer(driver);
  await player.load({ src: 'https://cdn.test/a.mp4' });
  await player.enterPip();
  assert.equal(player.snapshot.pip, true);
  // The window's own close button: no call of the player's.
  report({ pip: false });
  assert.equal(player.snapshot.pip, false);
  await player.dispose();
  report({ pip: true });
  assert.equal(player.snapshot.pip, false);
});

// A clock the test moves: `performance.now()` for the core's stamps.
function clock(t) {
  const real = performance.now;
  let at = 1000;
  performance.now = () => at;
  t.after(() => {
    performance.now = real;
  });
  return {
    set: (ms) => {
      at = ms;
    },
  };
}

test('positionAt is the time of the latest position, or of a new state', async (t) => {
  const time = clock(t);
  const driver = recorder();
  const player = createPlayer(driver);
  time.set(1000);
  await player.load({ src: 'https://cdn.test/a.mp4' });
  assert.equal(player.snapshot.positionAt, 1000);
  const report = driver.reports[0];
  time.set(1250);
  report({ state: 'playing' });
  assert.equal(player.snapshot.positionAt, 1250, 'a new state');
  time.set(1500);
  report({ position: 0.25 });
  assert.equal(player.snapshot.positionAt, 1500);
  // The same position again is true later: while playing, a stalled engine
  // says so by repeating it.
  time.set(1750);
  report({ position: 0.25 });
  assert.equal(player.snapshot.positionAt, 1750);
  // Other fields leave it.
  time.set(2000);
  report({ buffered: 4 });
  assert.equal(player.snapshot.positionAt, 1750);
  // Where the position is now, from the snapshot alone.
  const s = player.snapshot;
  assert.equal(s.position + (s.rate * (2000 - s.positionAt)) / 1000, 0.5);
});

test('seekable follows the reported range, which keeps its identity', async () => {
  const driver = recorder();
  const player = createPlayer(driver);
  await player.load({ src: 'https://cdn.test/a.mp4' });
  const range = player.snapshot.seekableRange;
  assert.deepEqual(range, { start: 0, end: 10 });
  assert.ok(Object.isFrozen(range));
  assert.equal(player.snapshot.seekable, true);
  const report = driver.reports[0];
  report({ position: 1, seekableRange: { start: 0, end: 10 } });
  assert.equal(player.snapshot.seekableRange, range);
  for (const empty of [{ start: 5, end: 5 }, { start: 0, end: NaN }, null]) {
    report({ seekableRange: empty });
    assert.equal(player.snapshot.seekableRange, null);
    assert.equal(player.snapshot.seekable, false);
    await assert.rejects(player.seek(1), { code: 'unsupported' });
  }
});

test('a seek is held in a moving window, and at the live edge', async () => {
  const player = createFakePlayer({ live: { 'https://cdn.test/live': 30 } });
  const seeks = [];
  player.subscribe((s) => seeks.push(s.position));
  await player.load({ src: 'https://cdn.test/live' });
  assert.equal(player.snapshot.live, true);
  assert.equal(player.snapshot.duration, null);
  assert.deepEqual(player.snapshot.seekableRange, { start: 0, end: 30 });
  assert.equal(player.snapshot.liveEdge, 30);
  await player.play();
  player.advance(20);
  assert.deepEqual(player.snapshot.seekableRange, { start: 20, end: 50 });
  assert.equal(player.snapshot.position, 50);
  await player.seek(5);
  assert.equal(player.snapshot.position, 20, 'held at the start');
  await player.seek(35);
  assert.equal(player.snapshot.position, 35);
  await player.seek(1e6);
  assert.equal(player.snapshot.position, 50, 'held at the live edge');
  await player.seek(30);
  await player.pause();
  // Paused, the window moves on past the position; playing goes on from it.
  player.advance(45);
  assert.deepEqual(player.snapshot.seekableRange, { start: 65, end: 95 });
  assert.equal(player.snapshot.position, 30);
  await player.play();
  assert.equal(player.snapshot.position, 65);
  await player.seekToLive();
  assert.equal(player.snapshot.position, 95);
});

test('seekToLive rejects as unsupported on a source that is not live', async () => {
  const player = createFakePlayer();
  await assert.rejects(player.seekToLive(), { code: 'invalid-state' });
  await player.load({ src: 'https://cdn.test/a.mp4', live: false });
  await assert.rejects(player.seekToLive(), {
    name: 'PlayerError',
    code: 'unsupported',
  });
  // A live source the engine gives no window still goes live.
  await player.load({ src: 'https://cdn.test/b.m3u8', live: true });
  assert.equal(player.snapshot.seekable, false);
  await assert.rejects(player.seek(1), { code: 'unsupported' });
  await player.seekToLive();
});

test('the core seeks into the range, and to the live edge with seekToLive', async () => {
  const driver = recorder();
  const player = createPlayer(driver);
  await player.load({ src: 'https://cdn.test/live.m3u8' });
  driver.reports[0]({
    live: true,
    duration: null,
    seekableRange: { start: 100, end: 104 },
    liveEdge: 101,
  });
  await player.seek(0);
  await player.seek(102.5);
  await player.seek(1e9);
  await player.seekToLive();
  assert.deepEqual(driver.calls, [
    ['seek', 100],
    ['seek', 101],
    ['seek', 101],
    ['seek', 101],
  ]);
});

test('a rate change goes on from the position the clock had reached', async (t) => {
  const time = clock(t);
  const driver = recorder({ rate: true });
  driver.setRate = (rate) => driver.calls.push(['rate', rate]);
  const player = createPlayer(driver);
  time.set(1000);
  await player.load({ src: 'https://cdn.test/a.mp4' });
  const report = driver.reports[0];
  report({ state: 'playing', position: 2 });
  // 400 ms at 1x since the last report, then 2x from here.
  time.set(1400);
  await player.setRate(2);
  let s = player.snapshot;
  assert.equal(s.rate, 2);
  assert.equal(s.positionAt, 1400);
  assert.ok(Math.abs(s.position - 2.4) < 1e-9, 'position ' + s.position);
  time.set(1900);
  assert.ok(
    Math.abs(s.position + (s.rate * (1900 - s.positionAt)) / 1000 - 3.4) < 1e-9,
  );
  // Paused, the position does not move: the rate alone changes.
  report({ state: 'paused', position: 3.4 });
  time.set(5000);
  await player.setRate(1);
  s = player.snapshot;
  assert.deepEqual([s.rate, s.position, s.positionAt], [1, 3.4, 1900]);
});

test('seekToLive asks a driver that knows the live edge now', async () => {
  const driver = recorder();
  driver.seekToLive = () => driver.calls.push('live');
  const player = createPlayer(driver);
  await player.load({ src: 'https://cdn.test/live.m3u8' });
  // The snapshot's edge is as old as the latest report.
  driver.reports[0]({
    live: true,
    duration: null,
    seekableRange: { start: 100, end: 104 },
    liveEdge: 101,
  });
  await player.seekToLive();
  assert.deepEqual(driver.calls, ['live']);
  driver.reports[0]({ live: false });
  await assert.rejects(player.seekToLive(), { code: 'unsupported' });
  assert.deepEqual(driver.calls, ['live']);
});

test('load with play resolves playing, in one command to the driver', async () => {
  const player = createFakePlayer();
  const states = [];
  player.subscribe((s) => states.push(s.state));
  await player.load({ src: 'https://cdn.test/a.mp4' }, { play: true });
  assert.equal(player.snapshot.state, 'playing');
  assert.deepEqual(states, ['loading', 'playing']);
  // The driver is asked to play by the load itself.
  const driver = recorder();
  driver.load = (request, signal, report) => {
    driver.requests.push(request);
    report({ state: request.play ? 'playing' : 'paused' });
  };
  const recorded = createPlayer(driver);
  await recorded.load({ src: 'https://cdn.test/a.mp4' }, { play: true });
  assert.equal(driver.requests[0].play, true);
  assert.deepEqual(driver.calls, []);
});

test('a load with play the system blocks leaves the source loaded and paused', async () => {
  const driver = recorder();
  driver.load = (request, signal, report) => {
    report({ state: 'paused', duration: 10 });
    throw new PlayerError('autoplay-blocked', 'Needs a gesture');
  };
  const player = createPlayer(driver);
  await assert.rejects(
    player.load({ src: 'https://cdn.test/a.mp4' }, { play: true }),
    { code: 'autoplay-blocked' },
  );
  assert.equal(player.snapshot.state, 'paused');
  assert.equal(player.snapshot.error, null);
  await player.play();
  assert.deepEqual(driver.calls, ['play']);
});

test('an error keeps its HTTP status, in the rejection and in the snapshot', async () => {
  const driver = recorder();
  driver.load = () => {
    throw new PlayerError('not-found', 'HTTP 404', undefined, 404);
  };
  const player = createPlayer(driver);
  const error = await player
    .load({ src: 'https://cdn.test/gone.m3u8' })
    .catch((caught) => caught);
  assert.equal(error.code, 'not-found');
  assert.equal(error.status, 404);
  assert.deepEqual(player.snapshot.error, {
    code: 'not-found',
    message: 'HTTP 404',
    status: 404,
  });
  // A failure the driver reports after the load keeps it too.
  driver.load = (request, signal, report) => {
    driver.reports.push(report);
    report({ duration: 10, seekableRange: { start: 0, end: 10 } });
  };
  await player.load({ src: 'https://cdn.test/a.m3u8' });
  driver.reports.at(-1)({
    state: 'error',
    error: { code: 'unauthorized', message: 'HTTP 403', status: 403 },
  });
  assert.deepEqual(player.snapshot.error, {
    code: 'unauthorized',
    message: 'HTTP 403',
    status: 403,
  });
  assert.equal(new PlayerError('drm', 'No licence').status, undefined);
});

const tracks = {
  audioTracks: [
    { id: 'en', label: 'English', language: 'en' },
    { id: 'fr', label: 'Français', language: 'fr' },
  ],
  textTracks: [{ id: 'cc', label: 'English' }],
};

test('after a failure, retry goes on where it failed, with its tracks, playing', async () => {
  const player = createFakePlayer({ duration: 60, ...tracks });
  await player.load({ src: 'https://cdn.test/a.m3u8', startAt: 3 });
  await player.selectAudioTrack('fr');
  await player.selectTextTrack('cc');
  await player.play();
  player.advance(7.25);
  player.outage(true);
  player.advance(0.5);
  const failed = player.snapshot;
  assert.equal(failed.state, 'error');
  assert.equal(failed.error.code, 'network');
  assert.equal(failed.position, 10.25);
  // Still down: the load fails, and the place it failed is not lost.
  await assert.rejects(player.retry(), { code: 'network' });
  player.outage(false);
  await player.retry();
  const s = player.snapshot;
  assert.equal(s.state, 'playing');
  assert.ok(Math.abs(s.position - 10.25) <= 0.1, 'position ' + s.position);
  assert.equal(s.audioTrack, 'fr');
  assert.equal(s.textTrack, 'cc');
});

test('retry keeps a paused source paused, and a live one goes to its edge', async () => {
  const player = createFakePlayer({
    duration: 60,
    ...tracks,
    live: { 'https://cdn.test/live': 10 },
  });
  await assert.rejects(player.retry(), { code: 'invalid-state' });
  await player.load({ src: 'https://cdn.test/a.m3u8' });
  await player.seek(20);
  await player.selectTextTrack('cc');
  await player.retry();
  assert.equal(player.snapshot.state, 'paused');
  assert.equal(player.snapshot.position, 20);
  assert.equal(player.snapshot.textTrack, 'cc');
  await player.selectTextTrack(null);
  await player.retry();
  assert.equal(player.snapshot.textTrack, null);
  await player.load({ src: 'https://cdn.test/live' });
  await player.play();
  player.advance(5);
  await player.seek(8);
  await player.retry();
  assert.equal(player.snapshot.state, 'playing');
  assert.equal(player.snapshot.position, player.snapshot.liveEdge);
  await player.stop();
  await assert.rejects(player.retry(), { code: 'invalid-state' });
});

test('retry after a load that failed loads it again from its start', async () => {
  const failures = { 'https://cdn.test/a.m3u8': 'network' };
  const player = createFakePlayer({ duration: 60, failures });
  await assert.rejects(
    player.load(
      { src: 'https://cdn.test/a.m3u8', startAt: 12 },
      { play: true },
    ),
    { code: 'network' },
  );
  delete failures['https://cdn.test/a.m3u8'];
  await player.retry();
  assert.equal(player.snapshot.state, 'playing');
  assert.equal(player.snapshot.position, 12);
});
