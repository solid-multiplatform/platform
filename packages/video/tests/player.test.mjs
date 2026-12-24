import test from 'node:test';
import assert from 'node:assert/strict';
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
      report({ position: request.startAt, duration: 10, seekable: true });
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
    report({ position: 1, duration: 10, seekable: true });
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
