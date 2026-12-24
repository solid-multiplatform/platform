/**
 * The web engine's hls.js policy over a stand-in for hls.js: how a fatal
 * error becomes a recovery or the source's error, and the tables that type
 * a failure. That real hls.js recovers and plays on is tested in Chromium
 * (packages/platform/tests/webgl/video-stream.test.tsx).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import Hls from 'hls.js';
import { createHls, hlsFailure, httpFailure } from '../web-hls.mjs';

// hls.js's own names, and none of its work.
class FakeHls {
  static Events = Hls.Events;
  static ErrorTypes = Hls.ErrorTypes;
  static ErrorDetails = Hls.ErrorDetails;
  static DefaultConfig = {
    gapController: class {
      setInterval() {}
      clearInterval() {}
    },
    abrController: class {
      clearTimer() {}
    },
  };
  static made = [];
  constructor(config) {
    this.config = config;
    this.handlers = new Map();
    this.calls = [];
    this.audioTracks = [];
    this.subtitleTracks = [];
    this.levels = [];
    new config.gapController(this);
    new config.abrController(this);
    FakeHls.made.push(this);
  }
  on(event, handler) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
  }
  once(event, handler) {
    this.on(event, handler);
  }
  emit(event, data) {
    for (const handler of this.handlers.get(event) ?? []) handler(event, data);
  }
  recoverMediaError() {
    this.calls.push('recoverMediaError');
  }
  swapAudioCodec() {
    this.calls.push('swapAudioCodec');
  }
}

const video = {
  paused: false,
  seeking: false,
  addEventListener() {},
  removeEventListener() {},
};

function setUp(t) {
  const errors = [];
  createHls(
    FakeHls,
    video,
    { src: 'https://cdn.test/a.m3u8', startAt: 0 },
    {
      tracks() {},
      live() {},
      error: (error) => errors.push(error),
    },
  );
  const hls = FakeHls.made.at(-1);
  // The clock of the recovery window.
  const real = performance.now;
  let at = 1000;
  performance.now = () => at;
  t.after(() => {
    performance.now = real;
  });
  const fail = (type, details, response) =>
    hls.emit('hlsError', { type, details, fatal: true, response });
  return {
    hls,
    errors,
    media: () => fail('mediaError', 'bufferAppendError'),
    fail,
    pass: (ms) => {
      at += ms;
    },
  };
}

test('a fatal media error is recovered, then with the codec swapped, then fails', (t) => {
  const { hls, errors, media, pass } = setUp(t);
  media();
  assert.deepEqual(hls.calls, ['recoverMediaError']);
  pass(3000);
  media();
  assert.deepEqual(hls.calls, [
    'recoverMediaError',
    'swapAudioCodec',
    'recoverMediaError',
  ]);
  pass(3000);
  media();
  assert.equal(hls.calls.length, 3, 'no third recovery of the same failure');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].name, 'PlayerError');
  assert.equal(errors[0].code, 'load-failed');
});

test('a media error long after the last recovery is a new failure, recovered again', (t) => {
  const { hls, errors, media, pass } = setUp(t);
  // A stream that plays for hours meets a media error now and then.
  for (let hour = 0; hour < 5; hour++) {
    media();
    pass(3600 * 1000);
  }
  assert.deepEqual(hls.calls, Array(5).fill('recoverMediaError'));
  assert.deepEqual(errors, []);
  // Two in a row, then one again later than the window after the second.
  media();
  pass(1000);
  media();
  pass(10001);
  media();
  assert.deepEqual(errors, []);
  assert.deepEqual(hls.calls.slice(5), [
    'recoverMediaError',
    'swapAudioCodec',
    'recoverMediaError',
    'recoverMediaError',
  ]);
});

test('a fatal network error fails the source at once, typed by its status', (t) => {
  const { hls, errors, fail } = setUp(t);
  fail('networkError', 'fragLoadError', { code: 503 });
  fail('networkError', 'manifestLoadError', { code: 404 });
  fail('networkError', 'levelLoadTimeOut', undefined);
  fail('keySystemError', 'keySystemNoKeys', undefined);
  fail('keySystemError', 'keySystemServerCertificateRequestFailed', {
    code: 403,
  });
  fail('networkError', 'manifestParsingError', { code: 200 });
  assert.deepEqual(hls.calls, []);
  assert.deepEqual(
    errors.map(({ code, status }) => [code, status]),
    [
      ['network', 503],
      ['not-found', 404],
      ['network', undefined],
      ['drm', undefined],
      ['unauthorized', 403],
      ['unsupported-format', undefined],
    ],
  );
});

test('an HTTP status types a failure by its table', () => {
  assert.deepEqual(
    [200, 206, 400, 401, 403, 404, 410, 429, 500, 503].map(httpFailure),
    [
      undefined,
      undefined,
      'network',
      'unauthorized',
      'unauthorized',
      'not-found',
      'not-found',
      'network',
      'network',
      'network',
    ],
  );
  const error = hlsFailure(FakeHls, {
    type: 'mediaError',
    details: 'bufferIncompatibleCodecsError',
  });
  assert.equal(error.code, 'unsupported-format');
  assert.equal(error.status, undefined);
});
