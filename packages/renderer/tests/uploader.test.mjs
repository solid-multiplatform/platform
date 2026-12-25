// The WebGL upload budget and the decoded backlog without a GPU: a
// TextureStore, its Uploader with a fake sink and clock, its MemoryManager,
// and a Loader whose images are ImageData functions (no fetch, no probe).
// A busy frame (something moves) uploads by pixels, an idle one by time;
// decoded images waiting for upload count in the memory and hold new loads
// back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NodeStore } from '../dist/webgl/src/core/nodes/NodeStore.js';
import { NULL } from '../dist/webgl/src/core/nodes/NodeFlags.js';
import {
  KIND_IMAGE,
  TX_DECODED,
  TX_LOADING,
  TX_QUEUED,
  TextureStore,
} from '../dist/webgl/src/core/textures/TextureStore.js';
import {
  BUSY_UPLOAD_PIXELS,
  BUSY_WAIT,
  Uploader,
  idleUploadTime,
} from '../dist/webgl/src/core/textures/Uploader.js';
import {
  DECODED_BACKLOG_BYTES,
  MemoryManager,
  decodedBacklogLimit,
} from '../dist/webgl/src/core/textures/MemoryManager.js';
import { Loader } from '../dist/webgl/src/core/textures/Loader.js';
import { FrameEvents } from '../dist/webgl/src/core/FrameEvents.js';
import { RendererCore } from '../dist/webgl/src/core/RendererCore.js';
import {
  I_SOURCE_TEXTURE,
  I_STRIDE,
} from '../dist/webgl/src/core/nodes/NodeLayout.js';
import { EventEmitter } from '../dist/webgl/src/common/EventEmitter.js';

/** A GL sink that records uploads; each one advances the clock by `cost` ms. */
function sink(clock, cost = 0) {
  return {
    maxTextureSize: 0,
    uploads: [],
    uploadTexture(id, _source, w, h) {
      this.uploads.push({ id, pixels: w * h });
      clock.t += cost;
    },
    uploadCompressed() {
      return true;
    },
    deleteTexture() {},
  };
}

function memory(store, settings = {}) {
  return new MemoryManager(store, new FrameEvents(), new EventEmitter(), {
    criticalThreshold: 200e6,
    targetThresholdLevel: 0.8,
    baselineMemoryAllocation: 0,
    cleanupInterval: 5000,
    doNotExceedCriticalThreshold: false,
    debugLogging: false,
    decodedBacklogBytes: 0,
    ...settings,
  });
}

/** A decoded bitmap stand-in: `close()` counts. */
function bitmap(w, h) {
  return { width: w, height: h, closed: false, close() { this.closed = true; } };
}

/** `n` image records of `w` x `h`, wanted, loaded and decoded, in order. */
function decoded(store, n, w, h, prefix = 'img') {
  const recs = [];
  for (let i = 0; i < n; i++) {
    const src = `${prefix}-${i}.png`;
    const rec = store.create(KIND_IMAGE, { src }, src);
    store.want(rec, true);
    assert.equal(store.nextQueued(), rec);
    store.decoded(rec, bitmap(w, h), w, h, false);
    recs.push(rec);
  }
  return recs;
}

function setup(cost = 0) {
  const clock = { t: 0 };
  const store = new TextureStore(new NodeStore());
  store.now = () => clock.t;
  const gl = sink(clock, cost);
  const mem = memory(store);
  const uploader = new Uploader(store, gl, () => clock.t, () => {}, mem);
  return { clock, store, gl, mem, uploader };
}

const IDLE = idleUploadTime(25, 1000 / 60);

test('the idle upload time is the setting, at most three quarters of the frame', () => {
  assert.equal(IDLE, 12.5);
  assert.equal(idleUploadTime(25, 0), 12.5, 'no period known: 60 Hz');
  assert.equal(idleUploadTime(8, 1000 / 60), 8);
  assert.equal(idleUploadTime(25, 1000 / 120), 6.25);
});

test('a busy frame uploads by pixels: two 256 x 384 images within 262144', () => {
  const { store, gl, uploader } = setup();
  decoded(store, 10, 256, 384);
  assert.equal(256 * 384 * 2 <= BUSY_UPLOAD_PIXELS, true);
  assert.equal(256 * 384 * 3 > BUSY_UPLOAD_PIXELS, true);
  assert.equal(uploader.run(true, IDLE, BUSY_UPLOAD_PIXELS), 2);
  assert.equal(uploader.run(true, IDLE, BUSY_UPLOAD_PIXELS), 2);
  assert.equal(gl.uploads.length, 4);
  assert.equal(store.decodedCount, 6);
});

test('the first upload of a busy frame may take twice the budget, nothing after it', () => {
  const { store, gl, uploader } = setup();
  // 600 x 600 = 360000: above the budget, within twice it.
  decoded(store, 2, 600, 600);
  decoded(store, 1, 10, 10, 'small');
  assert.equal(uploader.run(true, IDLE, BUSY_UPLOAD_PIXELS), 1);
  assert.equal(uploader.run(true, IDLE, BUSY_UPLOAD_PIXELS), 1);
  assert.deepEqual(
    gl.uploads.map((u) => u.pixels),
    [360000, 360000],
  );
});

test('an idle frame uploads until its time is up: 4 at 4 ms each in 12.5 ms', () => {
  const { store, uploader } = setup(4);
  decoded(store, 10, 256, 384);
  assert.equal(uploader.run(false, IDLE, BUSY_UPLOAD_PIXELS), 4);
  assert.equal(store.decodedCount, 6);
});

test('a texture too large for a busy frame waits 8 busy frames, then goes alone', () => {
  const { store, gl, uploader } = setup();
  const [big] = decoded(store, 1, 2000, 2000, 'big');
  for (let frame = 1; frame <= BUSY_WAIT; frame++) {
    assert.equal(uploader.run(true, IDLE, BUSY_UPLOAD_PIXELS), 0, `frame ${frame}`);
  }
  assert.equal(uploader.run(true, IDLE, BUSY_UPLOAD_PIXELS), 1);
  assert.deepEqual(gl.uploads, [{ id: big, pixels: 4e6 }]);
});

test('smaller textures pass a large one that waits, and it goes alone once its wait is over', () => {
  const { store, gl, uploader } = setup();
  const [big] = decoded(store, 1, 2000, 2000, 'big');
  const small = decoded(store, 2, 100, 100, 'small');
  // Frame 1: the large one goes to the back; both small ones go up.
  assert.equal(uploader.run(true, IDLE, BUSY_UPLOAD_PIXELS), 2);
  assert.deepEqual(
    gl.uploads.map((u) => u.id),
    small,
  );
  // Small ones keep arriving every frame, behind it.
  let frames = 1;
  let next = 0;
  while (gl.uploads.every((u) => u.id !== big)) {
    decoded(store, 1, 100, 100, `more-${next++}`);
    uploader.run(true, IDLE, BUSY_UPLOAD_PIXELS);
    frames++;
    assert.equal(frames <= BUSY_WAIT + 2, true, `waited ${frames} frames`);
  }
  const last = gl.uploads.length - 1;
  assert.equal(gl.uploads[last].id, big);
  // Alone in its frame: the upload before it came from an earlier run.
  assert.notEqual(gl.uploads[last - 1].id, big);
});

test('decodedBytes counts w * h * 4 per decoded record, falls per upload and is part of memUsed', () => {
  const { store, mem, uploader } = setup();
  decoded(store, 3, 256, 384);
  const each = 256 * 384 * 4;
  assert.equal(store.decodedBytes, 3 * each);
  assert.equal(mem.memUsed, 3 * each);
  assert.equal(mem.info().decodedBytes, 3 * each);
  assert.equal(uploader.run(true, IDLE, 256 * 384), 1);
  assert.equal(store.decodedBytes, 2 * each);
  // The uploaded one counts at its GPU estimate (RGBA + 10 %).
  assert.equal(mem.memUsed, 2 * each + each * 1.1);
  uploader.run(false, IDLE, BUSY_UPLOAD_PIXELS);
  assert.equal(store.decodedBytes, 0);
  assert.equal(mem.info().decodedBytes, 0);
});

test('decodedBytes falls when a decoded record is dropped, released or fails its upload', () => {
  const { clock, store } = setup();
  const [dropped, released, refused] = decoded(store, 3, 10, 20);
  assert.equal(store.decodedBytes, 3 * 800);
  // Nobody wants it by its turn: closed in the queue.
  store.unwant(dropped);
  assert.equal(store.peekDecoded(), released);
  assert.equal(store.decodedBytes, 2 * 800);
  // releaseUnwantedDecoded (a hold, a critical trim).
  store.unwant(released);
  assert.equal(store.releaseUnwantedDecoded(), 1);
  assert.equal(store.decodedBytes, 800);
  // Larger than the device takes: fails for good.
  const tiny = sink(clock);
  tiny.maxTextureSize = 8;
  const uploader = new Uploader(store, tiny, () => clock.t, () => {});
  uploader.run(false, IDLE, BUSY_UPLOAD_PIXELS);
  assert.equal(store.failedForGood(refused), true);
  assert.equal(store.decodedBytes, 0);
});

test('Uploader.destroy closes the backlog and stops counting it', () => {
  const { store, uploader } = setup();
  const recs = decoded(store, 2, 10, 10);
  const data = recs.map((rec) => store.data[rec]);
  uploader.destroy();
  assert.equal(store.decodedBytes, 0);
  assert.deepEqual(
    data.map((d) => d.closed),
    [true, true],
  );
});

test('the decoded backlog limit: the setting, else min(32 MB, a quarter of the threshold)', () => {
  assert.equal(decodedBacklogLimit(200e6, 0), DECODED_BACKLOG_BYTES);
  assert.equal(decodedBacklogLimit(80e6, 0), 20e6);
  assert.equal(decodedBacklogLimit(0, 0), DECODED_BACKLOG_BYTES, 'thresholds off');
  assert.equal(decodedBacklogLimit(80e6, 5e6), 5e6);
  const store = new TextureStore(new NodeStore());
  const mem = memory(store, { criticalThreshold: 60e6 });
  assert.equal(store.decodedBacklogLimit, 15e6);
  mem.updateSettings({
    criticalThreshold: 60e6,
    targetThresholdLevel: 0.8,
    baselineMemoryAllocation: 0,
    cleanupInterval: 5000,
    doNotExceedCriticalThreshold: false,
    debugLogging: false,
    decodedBacklogBytes: 1000,
  });
  assert.equal(store.decodedBacklogLimit, 1000);
});

/** One settled microtask turn per step of the loader's start-up chain. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

test('the loader starts nothing while the decoded backlog is above its limit, and starts again once uploads drain it', async () => {
  const { store, uploader } = setup();
  const loader = new Loader({}, store, {
    numImageWorkers: 0,
    imageDecodeConcurrency: 4,
    createImageBitmapSupport: 'basic',
    premultiplyAlphaHonored: true,
    pixelRatio: 1,
  });
  // The start-up chain (a microtask, no probe in 'basic' mode).
  await settle();
  assert.equal(loader.ready, true);
  // Two decoded records: 2 x 80 bytes over a 100 byte limit.
  store.decodedBacklogLimit = 100;
  decoded(store, 2, 4, 5, 'backlog');
  assert.equal(store.decodedBytes, 160);
  // An image queued meanwhile (an ImageData function: no fetch).
  const pixels = { width: 4, height: 5 };
  const rec = store.create(KIND_IMAGE, { src: () => pixels }, null);
  store.want(rec, true);
  loader.dispatch();
  assert.equal(loader.inFlight, 0);
  assert.equal(loader.backlogged, true);
  assert.equal(store.state[rec], TX_QUEUED);
  // One upload leaves 80 bytes: at the limit or under it, loads go on.
  assert.equal(uploader.run(true, IDLE, 20), 1);
  assert.equal(store.decodedBytes, 80);
  loader.dispatch();
  assert.equal(loader.backlogged, false);
  assert.equal(loader.inFlight, 1);
  assert.equal(store.state[rec], TX_LOADING);
  await settle();
  // Decoded: it joins the backlog.
  assert.equal(loader.inFlight, 0);
  assert.equal(store.decodedBytes, 160);
  assert.equal(store.nextQueued(), NULL);
  loader.destroy();
});

test('decodedBytes stays the sum of the decoded records over any mix of decodes, wants, uploads, drops, holds and trims', () => {
  // A seeded generator: the same run every time.
  let seed = 7;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const clock = { t: 0 };
  const store = new TextureStore(new NodeStore());
  store.now = () => clock.t;
  const gl = sink(clock, 1);
  // Above 512 px a side: the device refuses it (uploadFailed).
  gl.maxTextureSize = 512;
  const mem = memory(store, { criticalThreshold: 4e6 });
  const uploader = new Uploader(store, gl, () => clock.t, () => {}, mem);
  const recs = [];
  for (let i = 0; i < 24; i++) {
    const src = `fuzz-${i}.png`;
    recs.push(store.create(KIND_IMAGE, { src }, src));
  }
  const expected = () => {
    let bytes = 0;
    for (const rec of recs) {
      if (store.state[rec] === TX_DECODED) bytes += store.w[rec] * store.h[rec] * 4;
    }
    return bytes;
  };
  // Mostly sizes the device takes; now and then one it refuses (a failure
  // for good, so rare enough that most records stay in play).
  const sizes = [
    [16, 16],
    [256, 384],
    [600, 600],
    [300, 300],
  ];
  const size = () =>
    random() < 0.03 ? [2000, 10] : sizes[Math.floor(random() * sizes.length)];
  for (let step = 0; step < 4000; step++) {
    const rec = recs[Math.floor(random() * recs.length)];
    const op = Math.floor(random() * 9);
    clock.t += 5;
    if (op === 0) {
      store.want(rec, random() < 0.5);
    } else if (op === 1 && store.wantCount[rec] > 0) {
      store.unwant(rec);
    } else if (op === 2) {
      // The loader takes the next queued record and its decode lands.
      const next = store.nextQueued();
      if (next !== NULL) {
        const [w, h] = size();
        store.decoded(next, bitmap(w, h), w, h, false);
      }
    } else if (op === 3) {
      const from = gl.uploads.length;
      uploader.run(true, IDLE, BUSY_UPLOAD_PIXELS);
      const frame = gl.uploads.slice(from).map((u) => u.pixels);
      const pixels = frame.reduce((a, b) => a + b, 0);
      // A busy frame: one upload alone, or several within the budget.
      assert.equal(
        frame.length <= 1 || pixels <= BUSY_UPLOAD_PIXELS,
        true,
        `busy frame at step ${step}: ${frame.join(' ')}`,
      );
    } else if (op === 4) {
      uploader.run(false, IDLE, BUSY_UPLOAD_PIXELS);
    } else if (op === 5) {
      store.releaseUnwantedDecoded();
    } else if (op === 6) {
      mem.trim(random() < 0.5);
    } else if (op === 7) {
      mem.cleanup(random() < 0.5);
    } else if (op === 8 && random() < 0.1) {
      // A load fails: from LOADING only.
      const next = store.nextQueued();
      if (next !== NULL) store.failed(next, { reason: 'network' });
    }
    assert.equal(store.decodedBytes, expected(), `step ${step}, op ${op}`);
    assert.equal(mem.memUsed, store.loadedBytes + store.decodedBytes);
  }
  uploader.destroy();
  assert.equal(store.decodedBytes, 0);
});

test('an image arriving is no move: a contain or autosize node sized by its texture leaves the frame idle, a write or a moving parent makes it busy', () => {
  const core = new RendererCore({ appWidth: 400, appHeight: 400 });
  const store = core.textures;
  const row = core.createNode({ w: 400, h: 200, parent: core.root });
  const contain = core.createNode({
    w: 100,
    h: 100,
    src: 'contain.png',
    textureOptions: { resizeMode: { type: 'contain' } },
    parent: row,
  });
  const autosize = core.createNode({
    x: 150,
    src: 'autosize.png',
    autosize: true,
    parent: row,
  });
  core.update();
  assert.ok(core.scene.movedThisFrame > 0, 'the first frame composes everything');
  core.update();
  assert.equal(core.scene.movedThisFrame, 0, 'nothing written: nothing moved');
  // Both images decode and upload (wide, so contain changes the transform).
  for (const node of [contain, autosize]) {
    const rec = core.nodes.i32[node.id * I_STRIDE + I_SOURCE_TEXTURE];
    assert.equal(store.nextQueued(), rec);
    store.decoded(rec, bitmap(200, 50), 200, 50, false);
    assert.equal(store.nextDecoded(), rec);
    store.uploaded(rec, 200 * 50 * 4);
  }
  core.update();
  assert.equal(autosize.w, 200, 'autosize took the size');
  assert.equal(
    core.scene.movedThisFrame,
    0,
    'sized by their textures: the frame is not busy',
  );
  core.update();
  assert.equal(core.scene.movedThisFrame, 0);
  // A write moves the node; a moving parent moves its children.
  contain.x = 10;
  core.update();
  assert.equal(core.scene.movedThisFrame, 1);
  row.y = 5;
  core.update();
  assert.equal(core.scene.movedThisFrame, 3, 'the row and both images');
});
