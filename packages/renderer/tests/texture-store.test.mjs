// The WebGL texture records without a GPU or a network (spec 9): the load
// order, final failures, the LRU, the grace period, and what a node's src
// write does to its records. The store runs with no retry timer (schedule
// null, unless a test plays the timers) and no GL sink; a test plays the
// loader and the uploader itself.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NodeStore } from '../dist/webgl/src/core/nodes/NodeStore.js';
import { NULL } from '../dist/webgl/src/core/nodes/NodeFlags.js';
import {
  I_ALT_NEXT,
  I_ALT_TEXTURE,
  I_SOURCE_TEXTURE,
  I_STRIDE,
  I_TEXTURE,
} from '../dist/webgl/src/core/nodes/NodeLayout.js';
import {
  KIND_IMAGE,
  TX_FAILED,
  TX_FREED,
  TX_IDLE,
  TX_QUEUED,
  TX_UPLOADED,
  TextureStore,
  UPGRADE_LOADING,
  UPGRADE_NONE,
  UPGRADE_QUEUED,
} from '../dist/webgl/src/core/textures/TextureStore.js';
import {
  decodeScale,
  rasterSide,
  vectorScale,
} from '../dist/webgl/src/core/textures/sniff.js';
import {
  GRACE_PERIOD,
  MemoryManager,
} from '../dist/webgl/src/core/textures/MemoryManager.js';
import { FrameEvents } from '../dist/webgl/src/core/FrameEvents.js';
import { EventEmitter } from '../dist/webgl/src/common/EventEmitter.js';
import { RendererCore } from '../dist/webgl/src/core/RendererCore.js';
import { imageError } from '../dist/webgl/src/platform/Platform.js';

function image(store, src) {
  return store.create(KIND_IMAGE, { src }, src);
}

/** The loader's and the uploader's part: `rec` decoded and uploaded at `bytes`. */
function upload(store, rec, bytes) {
  assert.equal(store.nextQueued(), rec, 'the record is next to load');
  store.decoded(rec, null, 10, 10, false);
  assert.equal(store.nextDecoded(), rec, 'the record is next to upload');
  store.uploaded(rec, bytes);
}

function memory(store, criticalThreshold) {
  return new MemoryManager(store, new FrameEvents(), new EventEmitter(), {
    criticalThreshold,
    targetThresholdLevel: 0.5,
    baselineMemoryAllocation: 0,
    cleanupInterval: 5000,
    doNotExceedCriticalThreshold: false,
    debugLogging: false,
  });
}

test('a viewport want loads before a margin want', () => {
  const store = new TextureStore(new NodeStore());
  const margin = image(store, 'margin.png');
  const view = image(store, 'view.png');
  store.want(margin, false);
  store.want(view, true);
  assert.equal(store.nextQueued(), view);
  assert.equal(store.nextQueued(), margin);
  assert.equal(store.nextQueued(), NULL);

  // A margin record a node in the viewport wants moves ahead too.
  const later = image(store, 'later.png');
  const promoted = image(store, 'promoted.png');
  store.want(later, false);
  store.want(promoted, false);
  store.promote(promoted);
  assert.equal(store.nextQueued(), promoted);
  assert.equal(store.nextQueued(), later);
});

test('a record nobody wants any more leaves the queue unloaded', () => {
  const store = new TextureStore(new NodeStore());
  const gone = image(store, 'gone.png');
  const kept = image(store, 'kept.png');
  store.want(gone, true);
  store.want(kept, true);
  assert.equal(store.pending, 2);
  store.unwant(gone);
  assert.equal(store.nextQueued(), kept, 'the unwanted record is skipped');
  assert.equal(store.nextQueued(), NULL);
  assert.equal(store.state[gone], TX_IDLE, 'back to idle, never loading');
  assert.equal(store.pending, 1, 'only the loading record is pending');
});

test('a load is failed for good, and told, once its retries have run out (R5)', () => {
  const store = new TextureStore(new NodeStore());
  const timers = [];
  store.schedule = (callback) => timers.push(callback);
  const told = [];
  store.onFailed = (rec) => told.push(rec);
  const rec = image(store, 'flaky.png');
  store.want(rec, true);
  for (let attempt = 1; attempt <= store.maxRetries; attempt++) {
    assert.equal(store.nextQueued(), rec, `attempt ${attempt} starts`);
    store.failed(rec, imageError('network', 'no response'));
    assert.equal(told.length, 0, `nobody told after attempt ${attempt}`);
    assert.equal(store.failedForGood(rec), false);
    timers.shift()();
  }
  assert.equal(store.nextQueued(), rec, 'the last attempt starts');
  const last = imageError('http', 'HTTP 503', 503);
  store.failed(rec, last);
  assert.deepEqual(told, [rec], 'told once, when final');
  assert.equal(store.state[rec], TX_FAILED);
  assert.equal(store.failedForGood(rec), true);
  assert.equal(
    store.errors[rec],
    last,
    'the last error is kept, with its reason',
  );
  assert.equal(timers.length, 0, 'no retry timer left');
  // Wanted again, a final failure stays final: no load, no second report.
  store.unwant(rec);
  store.want(rec, true);
  assert.equal(store.nextQueued(), NULL);
  assert.deepEqual(told, [rec]);
});

test('a cleanup frees the least recently wanted texture first', () => {
  const store = new TextureStore(new NodeStore());
  store.now = () => 10 * GRACE_PERIOD;
  const [a, b, c] = ['a.png', 'b.png', 'c.png'].map((src) => {
    const rec = image(store, src);
    store.ref(rec);
    store.want(rec, true);
    upload(store, rec, 100);
    return rec;
  });
  // Let go of in the order b, c, a: b is the least recently wanted.
  store.unwant(b);
  store.unwant(c);
  store.unwant(a);
  // 300 bytes in use; a target of 250 frees one 100-byte texture.
  memory(store, 500).cleanup(false);
  assert.equal(store.state[b], TX_FREED, 'b freed first');
  assert.equal(store.state[c], TX_UPLOADED);
  assert.equal(store.state[a], TX_UPLOADED);
  assert.equal(store.loadedBytes, 200);
  // Wanted again, a texture leaves the LRU: a full cleanup spares it.
  store.want(a, true);
  memory(store, 500).cleanup(true);
  assert.equal(store.state[c], TX_FREED);
  assert.equal(store.state[a], TX_UPLOADED, 'a wanted texture is never freed');
});

test('a cleanup keeps an unwanted texture within its grace period', () => {
  const store = new TextureStore(new NodeStore());
  let now = 0;
  store.now = () => now;
  store.time = 0;
  const rec = image(store, 'young.png');
  store.ref(rec);
  store.want(rec, true);
  upload(store, rec, 100);
  store.unwant(rec);
  const manager = memory(store, 400);
  now = GRACE_PERIOD - 1;
  manager.cleanup(true);
  assert.equal(store.state[rec], TX_UPLOADED, 'kept within the grace period');
  now = GRACE_PERIOD;
  manager.cleanup(true);
  assert.equal(store.state[rec], TX_FREED, 'freed once it is over');
});

test('trim frees every unwanted texture within its grace period, never a wanted or preventCleanup one', () => {
  const store = new TextureStore(new NodeStore());
  store.now = () => 10;
  store.time = 0;
  const [young, wanted, kept] = ['young.png', 'wanted.png', 'kept.png'].map(
    (src) => {
      const rec = image(store, src);
      store.ref(rec);
      store.want(rec, true);
      upload(store, rec, 100);
      return rec;
    },
  );
  store.unwant(young);
  store.setPreventCleanup(kept, true);
  store.unwant(kept);
  const manager = memory(store, 1000);
  manager.cleanup(true);
  assert.equal(store.state[young], TX_UPLOADED, 'a cleanup keeps it');
  manager.trim(false);
  assert.equal(store.state[young], TX_FREED, 'a trim does not');
  assert.equal(store.state[wanted], TX_UPLOADED);
  assert.equal(store.state[kept], TX_UPLOADED);
  assert.equal(manager.memUsed, 200);
});

test('a critical trim also closes the decoded images nobody wants', () => {
  const store = new TextureStore(new NodeStore());
  const gone = image(store, 'gone.png');
  const shown = image(store, 'shown.png');
  for (const rec of [gone, shown]) {
    store.want(rec, true);
    assert.equal(store.nextQueued(), rec);
    store.decoded(rec, null, 10, 10, false);
  }
  store.unwant(gone);
  const manager = memory(store, 1000);
  manager.trim(false);
  assert.equal(store.decodedBytes, 800, 'moderate leaves the backlog');
  manager.trim(true);
  assert.equal(store.decodedBytes, 400);
  assert.equal(store.state[gone], TX_IDLE);
  assert.equal(store.nextDecoded(), shown);
});

/** A headless scene with one 50 x 50 node in view; the walk resolves its src. */
function scene(props = {}) {
  const core = new RendererCore({ appWidth: 100, appHeight: 100 });
  const node = core.createNode({ w: 50, h: 50, parent: core.root, ...props });
  return { core, node, store: core.textures, s: core.nodes };
}

test('src null drops the node’s references and wants at once (R1)', () => {
  for (const props of [{}, { alpha: 0, textureOptions: { preload: true } }]) {
    const { core, node, store, s } = scene(props);
    node.src = 'poster.png';
    core.update();
    const rec = s.i32[node.id * I_STRIDE + I_SOURCE_TEXTURE];
    assert.notEqual(rec, NULL, 'the src resolved to a record');
    assert.equal(store.state[rec], TX_QUEUED);
    assert.ok(store.refCount[rec] > 0, 'referenced');
    assert.ok(store.wantCount[rec] > 0, 'wanted');
    node.src = null;
    // Before any frame: nothing holds the record.
    assert.equal(store.refCount[rec], 0, 'references after src = null');
    assert.equal(store.wantCount[rec], 0, 'wants after src = null');
    assert.equal(s.i32[node.id * I_STRIDE + I_SOURCE_TEXTURE], NULL);
    assert.equal(s.i32[node.id * I_STRIDE + I_TEXTURE], NULL);
    core.update();
    assert.equal(store.wantCount[rec], 0, 'wants after the next frame');
    // '' clears as null does, and a new src is wanted again.
    node.src = 'poster.png';
    core.update();
    assert.ok(store.wantCount[rec] > 0, 'wanted again');
    node.src = '';
    assert.equal(store.wantCount[rec], 0, "wants after src = ''");
    assert.equal(store.refCount[rec], 0, "references after src = ''");
  }
});

test('src and texture: the last write wins, both ways (R1)', () => {
  const { core, node, s } = scene();
  const source = () => s.i32[node.id * I_STRIDE + I_SOURCE_TEXTURE];
  const texture = core.createTexture('ImageTexture', { src: 'texture.png' });
  node.src = 'poster.png';
  core.update();
  const poster = source();
  node.texture = texture;
  core.update();
  assert.equal(source(), texture.id, 'texture written after src');
  node.src = 'poster.png';
  core.update();
  assert.equal(source(), poster, 'the same src written after the texture');
  node.texture = texture;
  core.update();
  assert.equal(source(), texture.id, 'the same texture written after src');
  node.src = null;
  core.update();
  assert.equal(source(), NULL, 'src = null after the texture clears it');
  assert.equal(node.texture, null);
});

test('a placeholder shared by two nodes loads first, once, and stays for the node still waiting (R3, R6)', () => {
  const core = new RendererCore({ appWidth: 100, appHeight: 100 });
  const tile = (x, src) =>
    core.createNode({
      x,
      w: 50,
      h: 50,
      parent: core.root,
      src,
      placeholderSrc: 'blur.png',
      fallbackSrc: 'broken.png',
    });
  const a = tile(0, 'a.png');
  const b = tile(50, 'b.png');
  core.update();
  const store = core.textures;
  const s = core.nodes;
  const slot = (node, field) => s.i32[node.id * I_STRIDE + field];
  const blur = slot(a, I_ALT_TEXTURE);
  assert.notEqual(blur, NULL, 'the placeholder resolved to a record');
  assert.equal(slot(b, I_ALT_TEXTURE), blur, 'one record for both nodes');
  assert.equal(store.refCount[blur], 2);
  assert.equal(store.wantCount[blur], 2);
  assert.equal(store.nextQueued(), blur, 'the placeholder loads first');
  store.decoded(blur, null, 8, 8, false);
  assert.equal(store.nextDecoded(), blur);
  store.uploaded(blur, 256);
  assert.equal(slot(a, I_TEXTURE), blur, 'a draws the placeholder');
  assert.equal(slot(b, I_TEXTURE), blur, 'b draws the placeholder');
  // Each node references and wants it twice: as its alt and as drawn.
  assert.equal(store.refCount[blur], 4);
  assert.equal(store.wantCount[blur], 4);

  // a's image arrives: a lets the placeholder go, b keeps it.
  const aRec = slot(a, I_SOURCE_TEXTURE);
  assert.equal(store.nextQueued(), aRec);
  store.decoded(aRec, null, 10, 10, false);
  assert.equal(store.nextDecoded(), aRec);
  store.uploaded(aRec, 400);
  assert.equal(slot(a, I_TEXTURE), aRec, 'a draws its image');
  assert.equal(slot(a, I_ALT_TEXTURE), NULL, 'a holds no alt');
  assert.equal(store.refCount[blur], 2, 'b still references the placeholder');
  assert.equal(store.wantCount[blur], 2, 'b still wants it');
  assert.equal(store.state[blur], TX_UPLOADED);
  assert.equal(slot(b, I_TEXTURE), blur);

  // b's image fails for good: its fallback takes the alt, queued; the
  // placeholder is nobody's now, and b keeps owning its source (R5).
  const bRec = slot(b, I_SOURCE_TEXTURE);
  assert.equal(store.nextQueued(), bRec);
  store.failed(bRec, imageError('http', 'HTTP 404', 404));
  assert.equal(store.failedForGood(bRec), true);
  const broken = slot(b, I_ALT_TEXTURE);
  assert.notEqual(broken, NULL, 'the fallback resolved to a record');
  assert.notEqual(broken, blur);
  assert.equal(store.refCount[blur], 0, 'nobody references the placeholder');
  assert.equal(store.wantCount[blur], 0);
  assert.equal(store.state[broken], TX_QUEUED, 'the fallback is wanted');
  assert.equal(slot(b, I_SOURCE_TEXTURE), bRec);
  assert.equal(slot(b, I_TEXTURE), bRec, 'b on its placeholder colour');
  assert.equal(store.nextQueued(), broken);
  store.decoded(broken, null, 4, 4, false);
  assert.equal(store.nextDecoded(), broken);
  store.uploaded(broken, 64);
  assert.equal(slot(b, I_TEXTURE), broken, 'b draws its fallback');
});

test('a node destroyed, cleared or given another placeholder lets go of its alt; a src naming its placeholder owns it once', () => {
  const core = new RendererCore({ appWidth: 100, appHeight: 100 });
  const tile = (x, src) =>
    core.createNode({
      x,
      w: 50,
      h: 50,
      parent: core.root,
      src,
      placeholderSrc: 'blur.png',
    });
  const a = tile(0, 'a.png');
  const b = tile(50, 'b.png');
  const c = tile(0, 'c.png');
  core.update();
  const store = core.textures;
  const s = core.nodes;
  const slot = (node, field) => s.i32[node.id * I_STRIDE + field];
  const blur = slot(a, I_ALT_TEXTURE);
  assert.equal(store.refCount[blur], 3);
  assert.equal(store.wantCount[blur], 3);
  const altOwners = () => {
    const out = [];
    for (let id = store.altHead[blur]; id !== NULL; ) {
      out.push(id);
      id = s.i32[id * I_STRIDE + I_ALT_NEXT];
    }
    return out.sort();
  };
  assert.deepEqual(altOwners(), [a.id, b.id, c.id].sort());

  // Destroyed: out of the alt owner list, its reference and want gone.
  a.destroy();
  core.update();
  assert.deepEqual(altOwners(), [b.id, c.id].sort());
  assert.equal(store.refCount[blur], 2);
  assert.equal(store.wantCount[blur], 2);

  // src cleared (R1): the alt goes with the source.
  b.src = null;
  assert.equal(slot(b, I_ALT_TEXTURE), NULL);
  assert.deepEqual(altOwners(), [c.id]);
  assert.equal(store.refCount[blur], 1);

  // Another placeholder: the old one is let go.
  c.placeholderSrc = 'other.png';
  core.update();
  const other = slot(c, I_ALT_TEXTURE);
  assert.notEqual(other, blur);
  assert.equal(store.refCount[blur], 0, 'nobody holds the old placeholder');
  assert.equal(store.wantCount[blur], 0);
  assert.deepEqual(altOwners(), []);

  // src set to the placeholder's own URL: one record, held as the source
  // only (and drawn), never as the alt too.
  c.src = 'other.png';
  core.update();
  assert.equal(slot(c, I_SOURCE_TEXTURE), other);
  assert.equal(slot(c, I_ALT_TEXTURE), NULL, 'not its own alt');
  assert.equal(slot(c, I_TEXTURE), other);
  assert.equal(store.refCount[other], 2, 'as source and as drawn');
  assert.equal(store.wantCount[other], 2);
});

/** The decoded size of an `iw` x `ih` source for its boxes (design 4.6). */
function bucket(iw, ih, coverW, coverH, containW, containH, max = Infinity) {
  const s = decodeScale(iw, ih, coverW, coverH, containW, containH, max);
  return [s, Math.max(1, Math.round(iw * s)), Math.max(1, Math.round(ih * s))];
}

test('a source decodes at the 1.25 bucket that covers its box, clamped whole to MAX_TEXTURE_SIZE (R10)', () => {
  // Cover 200x300: 0.2 per side, up to 1.25^-7 = 0.2097.
  assert.deepEqual(bucket(1000, 1500, 200, 300, 0, 0), [1.25 ** -7, 210, 315]);
  // Contain 200x200: the longer side fits, 0.1333, up to 1.25^-9 = 0.1342.
  assert.deepEqual(bucket(1000, 1500, 0, 0, 200, 200), [1.25 ** -9, 134, 201]);
  // A box larger than the source decodes it whole, never above.
  assert.deepEqual(bucket(1000, 1500, 2000, 3000, 0, 0), [1, 1000, 1500]);
  assert.deepEqual(bucket(1000, 1500, Infinity, Infinity, 0, 0), [1, 1000, 1500]);
  // A 9000x100 source fits 4096 texels at most, both sides scaled alike.
  const [, w, h] = bucket(9000, 100, Infinity, Infinity, 0, 0, 4096);
  assert.deepEqual([w, h], [4096, 46]);
  // Cover and contain owners together: the larger need wins (contain
  // 400x400 needs 0.267 of it, cover 200x300 0.2), up to 1.25^-5.
  assert.deepEqual(bucket(1000, 1500, 200, 300, 400, 400), [1.25 ** -5, 328, 492]);
});

/** An upgrade's load: `w` x `h` pixels, whose `closed` counts their close(). */
function bitmap(w, h) {
  const loaded = { w, h, premultiply: false, closed: 0 };
  loaded.data = {
    close() {
      loaded.closed++;
    },
  };
  return loaded;
}

/** `rec` loaded at its owners' box, `w` x `h` of a `srcW` x `srcH` source. */
function uploadAt(store, rec, w, h, srcW, srcH) {
  assert.equal(store.nextQueued(), rec);
  store.decoded(rec, null, w, h, false, srcW, srcH);
  assert.equal(store.nextDecoded(), rec);
  store.uploaded(rec, w * h * 4);
}

test('an owner that grows upgrades the record in place, as a side state, and a shrink never downgrades it (R10)', () => {
  const store = new TextureStore(new NodeStore());
  store.decodeToSize = true;
  store.maxTextureSize = 4096;
  const told = [];
  store.onUpgraded = (rec) => told.push(rec);
  const poster = image(store, 'poster.jpg');
  store.want(poster, true);
  store.wantBox(poster, 200, 300, 0, 0, 200, 300);
  uploadAt(store, poster, 210, 315, 1000, 1500);
  assert.equal(store.upgrade[poster], UPGRADE_NONE, 'the box decode suffices');
  assert.equal(store.loadedBytes, 210 * 315 * 4);

  // Smaller, or within the same bucket: nothing.
  store.wantBox(poster, 100, 150, 0, 0, 100, 150);
  store.wantBox(poster, 209, 314, 0, 0, 209, 314);
  assert.equal(store.upgrade[poster], UPGRADE_NONE);

  // Twice the size: an upgrade waits in the margin queue; the record
  // stays uploaded and drawn meanwhile.
  store.wantBox(poster, 400, 600, 0, 0, 400, 600);
  assert.equal(store.upgrade[poster], UPGRADE_QUEUED);
  assert.equal(store.pending, 1, 'an upgrade is a load in progress');
  assert.equal(store.nextQueued(), poster);
  assert.equal(store.upgrade[poster], UPGRADE_LOADING);
  assert.equal(store.state[poster], TX_UPLOADED, 'the texture machine is untouched');
  store.upgraded(poster, store.upgradeToken[poster], bitmap(410, 614));
  assert.equal(store.decodedBytes, 410 * 614 * 4);
  assert.equal(store.nextDecoded(), poster);
  store.upgradeUploaded(poster, 410 * 614 * 4);
  assert.deepEqual(told, [poster], 'its owners repack');
  assert.equal(store.state[poster], TX_UPLOADED);
  assert.deepEqual(
    [store.w[poster], store.h[poster], store.srcW[poster], store.srcH[poster]],
    [410, 614, 1000, 1500],
    'the texture grew, the source size it reports did not',
  );
  assert.equal(store.loadedBytes, 410 * 614 * 4);
  assert.equal(store.wantedBytes, 410 * 614 * 4);
  assert.equal(store.decodedBytes, 0);
  assert.equal(store.pending, 0);
  assert.equal(store.loadedCount, 1, 'counted once');

  // Unwanted mid-upgrade: dropped, the texture kept.
  store.wantBox(poster, 1000, 1500, 0, 0, 1000, 1500);
  assert.equal(store.upgrade[poster], UPGRADE_QUEUED);
  store.unwant(poster);
  assert.equal(store.upgrade[poster], UPGRADE_NONE);
  assert.equal(store.pending, 0);
  assert.equal(store.nextQueued(), NULL, 'nothing left to load');
  assert.equal(store.w[poster], 410);

  // Freed, it decodes for its next owners' boxes.
  store.free(poster);
  store.want(poster, true);
  store.wantBox(poster, 100, 150, 0, 0, 100, 150);
  assert.equal(store.coverW[poster], 100);
});

test('a load cancelled before it started leaves no box: the next owner gets its own size', () => {
  const store = new TextureStore(new NodeStore());
  store.decodeToSize = true;
  const poster = image(store, 'poster.jpg');
  // A hero scrolled away in the queue, then a thumbnail.
  store.want(poster, true);
  store.wantBox(poster, 1000, 1500, 0, 0, 1000, 1500);
  store.unwant(poster);
  assert.equal(store.nextQueued(), NULL);
  store.want(poster, true);
  store.wantBox(poster, 100, 150, 0, 0, 100, 150);
  assert.deepEqual([store.coverW[poster], store.coverH[poster]], [100, 150]);
  store.unwant(poster);
  assert.equal(store.nextQueued(), NULL);
  // Texture.load gives no box: the source, not the thumbnail's.
  store.load(poster);
  assert.deepEqual([store.coverW[poster], store.coverH[poster]], [0, 0]);
});

/** A record uploaded for a 200 x 300 box, its upgrade to 400 x 600 loading. */
function upgrading(store, src) {
  const rec = image(store, src);
  store.want(rec, true);
  store.wantBox(rec, 200, 300, 0, 0, 200, 300);
  uploadAt(store, rec, 210, 315, 1000, 1500);
  store.wantBox(rec, 400, 600, 0, 0, 400, 600);
  assert.equal(store.nextQueued(), rec);
  assert.equal(store.upgrade[rec], UPGRADE_LOADING);
  return rec;
}

test("a dropped upgrade's load never lands on a later one: another image in the slot, or the record's next", () => {
  const store = new TextureStore(new NodeStore());
  store.decodeToSize = true;
  const a = upgrading(store, 'a.jpg');
  const stale = store.upgradeToken[a];
  store.unwant(a);
  store.free(a);
  store.destroy(a);
  const b = upgrading(store, 'b.jpg');
  assert.equal(b, a, 'the slot is used again');
  const pixels = bitmap(410, 614);
  store.upgraded(b, stale, pixels);
  assert.equal(pixels.closed, 1, "the first image's pixels are closed");
  assert.equal(store.nextDecoded(), NULL, 'and never uploaded as the second');
  store.upgradeFailed(b, stale);
  assert.equal(store.upgrade[b], UPGRADE_LOADING, "nor its failure b's");
  store.upgraded(b, store.upgradeToken[b], bitmap(410, 614));
  assert.equal(store.nextDecoded(), b);
  assert.equal(store.pending, 1);
});

test('a failed upgrade keeps the texture; a record decoded at its source never upgrades', () => {
  const store = new TextureStore(new NodeStore());
  store.decodeToSize = true;
  const poster = image(store, 'poster.jpg');
  store.want(poster, true);
  store.wantBox(poster, 200, 300, 0, 0, 200, 300);
  uploadAt(store, poster, 210, 315, 1000, 1500);
  store.wantBox(poster, 400, 600, 0, 0, 400, 600);
  assert.equal(store.nextQueued(), poster);
  store.upgradeFailed(poster, store.upgradeToken[poster]);
  assert.equal(store.upgrade[poster], UPGRADE_NONE);
  assert.equal(store.pending, 0);
  assert.equal(store.w[poster], 210, 'still drawn at its first decode');

  const source = image(store, 'source.jpg');
  store.want(source, true);
  store.wantBox(source, Infinity, Infinity, 0, 0, 100, 150);
  uploadAt(store, source, 1000, 1500, 1000, 1500);
  store.wantBox(source, Infinity, Infinity, 0, 0, 2000, 3000);
  assert.equal(store.upgrade[source], UPGRADE_NONE);
  assert.ok(store.wantsMipmap(source, 1000, 1500), 'drawn at under half its source');
  assert.equal(store.wantsMipmap(poster, 210, 315), false, 'a box decode never');

  // Without a platform that resizes, nothing upgrades: it decodes whole.
  const plain = new TextureStore(new NodeStore());
  const whole = image(plain, 'whole.jpg');
  plain.want(whole, true);
  plain.wantBox(whole, 200, 300, 0, 0, 200, 300);
  uploadAt(plain, whole, 1000, 1500, 1000, 1500);
  plain.wantBox(whole, 4000, 6000, 0, 0, 4000, 6000);
  assert.equal(plain.upgrade[whole], UPGRADE_NONE);
});

test('uploads held for room drop a decoded upgrade: its record draws, and nothing waits on it', () => {
  const store = new TextureStore(new NodeStore());
  store.decodeToSize = true;
  const poster = image(store, 'poster.jpg');
  store.want(poster, true);
  store.wantBox(poster, 200, 300, 0, 0, 200, 300);
  uploadAt(store, poster, 210, 315, 1000, 1500);
  store.wantBox(poster, 400, 600, 0, 0, 400, 600);
  assert.equal(store.nextQueued(), poster);
  store.upgraded(poster, store.upgradeToken[poster], bitmap(410, 614));
  assert.equal(store.decodedBytes, 410 * 614 * 4, 'counted while it waits');
  // doNotExceedCriticalThreshold holds the uploads (Uploader.held).
  assert.equal(store.releaseUnwantedDecoded(), 0, 'nothing left to wait for room');
  assert.equal(store.upgrade[poster], UPGRADE_NONE);
  assert.equal(store.decodedBytes, 0);
  assert.equal(store.pending, 0);
  assert.equal(store.nextDecoded(), NULL);
  assert.deepEqual([store.state[poster], store.w[poster]], [TX_UPLOADED, 210]);
  // The next want or resize asks again.
  store.wantBox(poster, 400, 600, 0, 0, 400, 600);
  assert.equal(store.upgrade[poster], UPGRADE_QUEUED);
});

test('an SVG rasters at its own aspect ratio, exactly as large as its boxes need, and upgrades past a quarter', () => {
  const raster = (iw, ih, ...boxes) => {
    const s = vectorScale(iw, ih, ...boxes);
    return s === 0 ? null : [rasterSide(iw * s), rasterSide(ih * s)];
  };
  assert.deepEqual(raster(48, 48, 100, 100, 0, 0, 4096), [100, 100]);
  // Contain fits the box; cover fills it.
  assert.deepEqual(raster(48, 48, 0, 0, 200, 100, 4096), [100, 100]);
  assert.deepEqual(raster(48, 48, 200, 100, 0, 0, 4096), [200, 200]);
  assert.deepEqual(raster(300, 60, 9000, 1800, 0, 0, 4096), [4096, 820]);
  assert.equal(raster(48, 48, 0, 0, 0, 0, 4096), null, 'no box: its own size');
  assert.equal(raster(48, 48, Infinity, Infinity, 0, 0, 4096), null);

  const store = new TextureStore(new NodeStore());
  const icon = image(store, 'icon.svg');
  store.want(icon, true);
  store.wantBox(icon, 0, 0, 200, 100, 200, 100);
  assert.equal(store.nextQueued(), icon);
  store.decoded(icon, null, 100, 100, false, 48, 48, true);
  assert.equal(store.nextDecoded(), icon);
  store.uploaded(icon, 100 * 100 * 4);
  assert.equal(store.upgrade[icon], UPGRADE_NONE);
  store.wantBox(icon, 0, 0, 250, 125, 250, 125);
  assert.equal(store.upgrade[icon], UPGRADE_NONE, 'a quarter more keeps it');
  // Without a platform that resizes bitmaps too: a raster needs none.
  assert.equal(store.decodeToSize, false);
  store.wantBox(icon, 0, 0, 260, 130, 260, 130);
  assert.equal(store.upgrade[icon], UPGRADE_QUEUED);
});
