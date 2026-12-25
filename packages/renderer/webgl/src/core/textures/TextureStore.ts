import type { SceneImageError } from '../../../../contracts.js';
import { NULL } from '../nodes/NodeFlags.js';
import type { NodeStore } from '../nodes/NodeStore.js';
import {
  I_ALT_NEXT,
  I_ALT_PREV,
  I_OWNER_NEXT,
  I_OWNER_PREV,
  I_STRIDE,
} from '../nodes/NodeLayout.js';
import { asImageError } from './TextureError.js';
import { decodeScale } from './sniff.js';

// Record states (spec 9.1): idle -> queued -> loading -> decoded -> uploaded,
// plus failed and freed; freed -> queued on demand.
export const TX_IDLE = 0;
export const TX_QUEUED = 1;
export const TX_LOADING = 2;
export const TX_DECODED = 3;
export const TX_UPLOADED = 4;
export const TX_FAILED = 5;
export const TX_FREED = 6;

// Record kinds: where the pixels come from.
export const KIND_IMAGE = 0;
export const KIND_COLOR = 1;
export const KIND_NOISE = 2;
/** A SubTexture: no pixels of its own, a region of its `parent` record. */
export const KIND_SUB = 3;
/**
 * A shared atlas page (AtlasPages): one GL texture holding many image
 * records. Never shown by a node; wanted while one of its images is.
 */
export const KIND_PAGE = 4;

// Record flags.
/** Never evicted (textureOptions.preventCleanup, Texture.preventCleanup). */
export const F_PREVENT_CLEANUP = 1;
/** The decoded data is straight alpha: WebGL premultiplies on upload. */
export const F_GL_PREMULTIPLY = 2;
/** In the viewport queue; for a colour or noise record, in the generated queue. */
const F_VIEW_QUEUED = 4;
const F_MARGIN_QUEUED = 8;
/** Counted in `pending`: queued, loading, decoded, or failed with a retry to come. */
const F_PENDING = 16;
/** Its last load came from the viewport queue, so a retry goes back there. */
const F_VIEW_LOAD = 32;
const F_LRU = 64;
const F_ORPHAN = 128;
/** Uploaded with its mipmaps (Uploader): its bytes count a third more. */
export const F_MIPMAP = 256;
/** An SVG raster: sized by its owners' boxes, with no source size to stop at. */
const F_VECTOR = 512;
/**
 * An upgrade came back no larger than the texture it would replace (a
 * platform that resizes short of what it is asked): no other is made until
 * the record is freed, so that the record does not upgrade forever.
 */
const F_UPGRADE_STUCK = 1024;
/** The data waiting in the upload queue is an upgrade's: WebGL premultiplies it. */
const F_UPGRADE_PREMULTIPLY = 2048;

/**
 * The side state of an upgrade (scene contract R10): an uploaded record
 * whose owners need a larger decode keeps drawing its texture while the
 * larger one loads (queued, then loading, then decoded and waiting in the
 * upload queue), and the upload replaces it in place. The record's state
 * stays TX_UPLOADED throughout.
 */
export const UPGRADE_NONE = 0;
export const UPGRADE_QUEUED = 1;
export const UPGRADE_LOADING = 2;
export const UPGRADE_DECODED = 3;

/** What an upgrade's load produced (the Loader's LoadedImage). */
export interface UpgradeData {
  data: unknown;
  w: number;
  h: number;
  premultiply: boolean;
}

/**
 * Backoff for a failed load (spec 9.3): the n-th retry starts 2^(n - 1)
 * frame periods after the n-th failure (17, 33, 67, 133 and 267 ms for the
 * default 5 retries, about half a second in all), at most 2^10 (about 17 s,
 * far below setTimeout's 2^31 ms limit). Timed, not counted in frames: the
 * loop sleeps when nothing changes, so a frame count could stall.
 */
export const retryDelay = (failures: number): number =>
  (1000 / 60) * (1 << Math.min(failures - 1, 10));

/** A queue of record ids: an Int32Array ring that doubles when full. */
class IdQueue {
  private ids = new Int32Array(64);
  private head = 0;
  count = 0;

  push(id: number): void {
    let ids = this.ids;
    if (this.count === ids.length) {
      const grown = new Int32Array(ids.length * 2);
      for (let i = 0; i < this.count; i++) {
        grown[i] = ids[(this.head + i) % ids.length]!;
      }
      this.ids = ids = grown;
      this.head = 0;
    }
    ids[(this.head + this.count) % ids.length] = id;
    this.count++;
  }

  /** The oldest id, left in place; only when count > 0. */
  first(): number {
    return this.ids[this.head]!;
  }

  /** The oldest id, removed; only when count > 0. */
  shift(): number {
    const id = this.ids[this.head]!;
    this.head = (this.head + 1) % this.ids.length;
    this.count--;
    return id;
  }
}

function growU8(a: Uint8Array | undefined, n: number): Uint8Array {
  const b = new Uint8Array(n);
  if (a !== undefined) b.set(a);
  return b;
}
function growU16(a: Uint16Array | undefined, n: number): Uint16Array {
  const b = new Uint16Array(n);
  if (a !== undefined) b.set(a);
  return b;
}
function growF32(a: Float32Array | undefined, n: number): Float32Array {
  const b = new Float32Array(n);
  if (a !== undefined) b.set(a);
  return b;
}
function growI32(a: Int32Array | undefined, n: number): Int32Array {
  const b = new Int32Array(n);
  if (a !== undefined) b.set(a);
  return b;
}
function growF64(a: Float64Array | undefined, n: number): Float64Array {
  const b = new Float64Array(n);
  if (a !== undefined) b.set(a);
  return b;
}
function growSide<T>(a: (T | null)[], n: number): void {
  for (let i = a.length; i < n; i++) {
    a.push(null);
  }
}

/** Release a decoded image's native memory now rather than at some future GC. */
export function closeData(data: unknown): void {
  if (
    data !== null &&
    typeof data === 'object' &&
    typeof (data as { close?: unknown }).close === 'function'
  ) {
    (data as { close(): void }).close();
  }
}

/**
 * Texture records in typed arrays indexed by record id (spec 9.1). Id 0 is
 * GlBackend's white texture and is never handed out, so a record id is also
 * the op texture id the scene pass emits. A record carries its state, size,
 * reference and want counts, the owner list of the nodes that asked for it,
 * and, while it loads, its decoded data. The cache maps a key (an image's
 * src and options) to its record, so one source loads once.
 *
 * Loading and uploading are driven from outside: the loader takes records
 * from `nextQueued()` and reports `decoded()` or `failed()`, the uploader
 * takes them from `nextDecoded()` and reports `uploaded()`. Every per-frame
 * call (want, unwant, promote, the queues) is typed-array work with no
 * allocation and no string lookups.
 */
export class TextureStore {
  capacity = 0;
  state!: Uint8Array;
  kind!: Uint8Array;
  flags!: Uint16Array;
  /** 1 while Texture.load holds a want on the record (released when uploaded or failed for good). */
  loadWant!: Uint8Array;
  /**
   * The texture's pixel size, once decoded: what the GPU holds, smaller
   * than the source for an image decoded at its box. Only GPU bytes,
   * uploads and a page slot's texels read it.
   */
  w!: Float64Array;
  h!: Float64Array;
  /**
   * The source's pixel size after its crop, once decoded: what `loaded`
   * reports and every UV, crop, contain, autosize and SubTexture region is
   * measured in (scene contract R9), whatever size was decoded. An SVG's is
   * its raster's.
   */
  srcW!: Float64Array;
  srcH!: Float64Array;
  /**
   * The largest box, in device pixels (an owner's layout size times the
   * pixel ratio), that an owner drawing the record with cover or no fit
   * (`coverW` x `coverH`) or with contain (`containW` x `containH`) needs:
   * running maxima since the record was created or freed, 0 for none, and
   * Infinity for an owner that needs the source (decodeSize 'source', an
   * autosize node, a SubTexture). A load reads them (decodeScale), and a
   * larger box on an uploaded record upgrades it. A record nobody gave a
   * box (a font atlas, Texture.load) decodes at its source size.
   */
  coverW!: Float32Array;
  coverH!: Float32Array;
  containW!: Float32Array;
  containH!: Float32Array;
  /**
   * The smallest box an owner draws the record in (device pixels; 0 for
   * none), since it was created or freed: a source decode drawn at less
   * than half its size gets mipmaps (Uploader).
   */
  drawW!: Float32Array;
  drawH!: Float32Array;
  /** UPGRADE_NONE, _QUEUED, _LOADING or _DECODED: see UPGRADE_NONE. */
  upgrade!: Uint8Array;
  /** The base UV rect's right and bottom edges: 1, or less for a block-padded compressed texture. */
  u2!: Float64Array;
  v2!: Float64Array;
  /**
   * The op texture id the scene pass emits for the record: itself, or the
   * page it was uploaded onto (AtlasPages).
   */
  drawId!: Int32Array;
  /** On a page: the image's top-left texel there. */
  slotX!: Float64Array;
  slotY!: Float64Array;
  /**
   * References, not nodes: each node holds one on its source and one on
   * what it shows (two when they are this record), and a SubTexture one on
   * its parent.
   */
  refCount!: Int32Array;
  /**
   * Wants, not nodes: the same two from each node in bounds and not hidden,
   * and one from each preloading node (spec 9.2).
   */
  wantCount!: Int32Array;
  retryCount!: Int32Array;
  maxRetryCount!: Int32Array;
  /**
   * Bumped by every scheduled retry, so a stale timer finds it changed;
   * never reset, so a timer outliving its record cannot match the next
   * record in the slot either.
   */
  retryToken!: Int32Array;
  /** GPU bytes while uploaded (1.10's estimate), else 0. */
  bytes!: Float64Array;
  /**
   * `time` at creation, or the clock at a Texture.load upload: the cleanup
   * grace period counts from it.
   */
  createdAt!: Float64Array;
  /**
   * Bumped when the record in the slot is removed (destroy), never reset: a
   * handle bound to an older generation knows its record is gone.
   */
  gen!: Int32Array;
  /**
   * The LRU (spec 9.5): uploaded records nobody wants, least recently
   * wanted first (each joins at the tail when its last want ends).
   */
  lruPrev!: Int32Array;
  lruNext!: Int32Array;
  lruHead = NULL;
  /** Records nothing references (refCount 0), oldest first. */
  orphanPrev!: Int32Array;
  orphanNext!: Int32Array;
  orphanHead = NULL;
  /** A SubTexture's parent record; NULL otherwise. */
  parent!: Int32Array;
  /** First node of the owner list (linked through the nodes' I_OWNER_NEXT / I_OWNER_PREV). */
  ownerHead!: Int32Array;
  /**
   * First node of the alt owner list: the nodes holding the record as their
   * placeholder or fallback (I_ALT_TEXTURE), linked through I_ALT_NEXT /
   * I_ALT_PREV, so that its upload marks them (TextureNodes).
   */
  altHead!: Int32Array;
  /** The source descriptor (ImageTexture or SubTexture props, a color, a size). */
  props: (object | null)[] = [];
  /** Cache key, null for a record that is not cached. */
  keys: (string | null)[] = [];
  /** Decoded data on its way to the GPU. */
  data: unknown[] = [];
  /** The last failure, while failed: why (reason, status) is read from it. */
  errors: (SceneImageError | null)[] = [];
  /** An upgrade's decoded data, while it waits for upload. */
  upgradeData: (UpgradeData | null)[] = [];
  /** SubTexture records of a parent record, created on demand. */
  subs: (number[] | null)[] = [];
  /** The public Texture handle, created on demand (Texture.ts). */
  handles: (object | null)[] = [];

  readonly cache = new Map<string, number>();
  /**
   * Records still on their way: queued, loading, decoded and waiting for
   * upload, or failed with a retry to come. The examples harness settles on
   * 0 (with no frame requested).
   */
  pending = 0;
  /** Default maxRetryCount for records whose props do not set one. */
  maxRetries = 5;
  /** Uploaded records and their bytes (memoryInfo, memUsed). */
  loadedCount = 0;
  loadedBytes = 0;
  /**
   * Bytes of the decoded records waiting for upload, 4 a pixel (memUsed
   * counts them, memoryInfo reports them): added when a record is decoded,
   * taken off when its data leaves (uploaded, failed, dropped, closed).
   */
  decodedBytes = 0;
  /**
   * The loader starts no load while `decodedBytes` is above this, so that
   * decodes cannot run ahead of the uploads (MemoryManager sets it from
   * the texture memory settings; Infinity headless).
   */
  decodedBacklogLimit = Infinity;
  /** Of those, the ones wanted (1.10's "renderable"). */
  wantedCount = 0;
  wantedBytes = 0;
  /**
   * Drawn frames (the Renderer counts them): a frame drawn since an idle
   * maintenance ends that idle period (MemoryManager).
   */
  frame = 0;
  /** The clock (the Renderer: platform.now): memory cleanup reads it. */
  now: () => number = () => 0;
  /**
   * The time a new record is stamped with (createdAt): the drawn frame's
   * (the Renderer writes it), so a walk creating records reads no clock; an
   * app's createTexture takes the clock (Texture.ts).
   */
  time = 0;
  /** Deletes GL textures (the GL backend); null headless. */
  sink: { deleteTexture(id: number): void } | null = null;
  /**
   * Images decode at their owners' boxes: the platform's createImageBitmap
   * resizes (the Loader's startup probe; capabilities.images.decodeToSize).
   * Without it every image decodes at its source size and none upgrades
   * (an SVG raster still does).
   */
  decodeToSize = false;
  /** The device's MAX_TEXTURE_SIZE (the Renderer), Infinity when unknown: no decode is larger. */
  maxTextureSize = Infinity;

  /** A record finished uploading: TextureNodes moves its owners onto it. */
  onUploaded: (rec: number) => void = () => {};
  /**
   * A load failed for good: no retry follows (a failure with a retry to
   * come tells nobody).
   */
  onFailed: (rec: number) => void = () => {};
  /** An image left its page (AtlasPages): before drawId points back at it. */
  onReleased: (rec: number) => void = () => {};
  /**
   * An upgrade replaced `rec`'s texture with a larger one: its owners
   * resolve again (their UVs repacked) and hear nothing.
   */
  onUpgraded: (rec: number) => void = () => {};
  /** Memory cleanup freed an uploaded record (spec 9.5): its owners must reload it. */
  onFreed: (rec: number) => void = () => {};
  /**
   * A decoded record someone wants waits for room (doNotExceedCriticalThreshold):
   * its owners let go of the old image they still show (spec 9.4).
   */
  onHeld: (rec: number) => void = () => {};
  /**
   * A record was queued outside a frame (a retry; a font's atlas,
   * FontRegistry): the loader can start it now.
   */
  onQueued: () => void = () => {};
  /**
   * Runs a retry `ms` from now (the Renderer: platform.setTimeout). Null
   * (headless): every failure is final.
   */
  schedule: ((callback: () => void, ms: number) => void) | null = null;
  /** Decoded pixels arrived: a frame must run so that the uploader runs after its draw. */
  requestFrame: () => void = () => {};

  readonly nodes: NodeStore;
  private readonly viewQueue = new IdQueue();
  private readonly marginQueue = new IdQueue();
  /** Colour and noise records: generated, no fetch to put in order. */
  private readonly generatedQueue = new IdQueue();
  private readonly uploadQueue = new IdQueue();
  private nextFree!: Int32Array;
  private freeHead = NULL;

  constructor(nodes: NodeStore) {
    this.nodes = nodes;
    this.resize(64);
    // Id 0 is the white texture: take it out of the free list for good.
    this.freeHead = this.nextFree[0]!;
  }

  private resize(capacity: number): void {
    const old = this.capacity;
    this.state = growU8(this.state, capacity);
    this.kind = growU8(this.kind, capacity);
    this.flags = growU16(this.flags, capacity);
    this.loadWant = growU8(this.loadWant, capacity);
    this.w = growF64(this.w, capacity);
    this.h = growF64(this.h, capacity);
    this.srcW = growF64(this.srcW, capacity);
    this.srcH = growF64(this.srcH, capacity);
    this.coverW = growF32(this.coverW, capacity);
    this.coverH = growF32(this.coverH, capacity);
    this.containW = growF32(this.containW, capacity);
    this.containH = growF32(this.containH, capacity);
    this.drawW = growF32(this.drawW, capacity);
    this.drawH = growF32(this.drawH, capacity);
    this.upgrade = growU8(this.upgrade, capacity);
    this.u2 = growF64(this.u2, capacity);
    this.v2 = growF64(this.v2, capacity);
    this.drawId = growI32(this.drawId, capacity);
    this.slotX = growF64(this.slotX, capacity);
    this.slotY = growF64(this.slotY, capacity);
    this.refCount = growI32(this.refCount, capacity);
    this.wantCount = growI32(this.wantCount, capacity);
    this.retryCount = growI32(this.retryCount, capacity);
    this.maxRetryCount = growI32(this.maxRetryCount, capacity);
    this.retryToken = growI32(this.retryToken, capacity);
    this.bytes = growF64(this.bytes, capacity);
    this.createdAt = growF64(this.createdAt, capacity);
    this.gen = growI32(this.gen, capacity);
    this.lruPrev = growI32(this.lruPrev, capacity);
    this.lruNext = growI32(this.lruNext, capacity);
    this.orphanPrev = growI32(this.orphanPrev, capacity);
    this.orphanNext = growI32(this.orphanNext, capacity);
    this.parent = growI32(this.parent, capacity);
    this.ownerHead = growI32(this.ownerHead, capacity);
    this.altHead = growI32(this.altHead, capacity);
    this.nextFree = growI32(this.nextFree, capacity);
    growSide(this.props, capacity);
    growSide(this.keys, capacity);
    growSide(this.data, capacity);
    growSide(this.errors, capacity);
    growSide(this.upgradeData, capacity);
    growSide(this.subs, capacity);
    growSide(this.handles, capacity);
    for (let i = old; i < capacity - 1; i++) {
      this.nextFree[i] = i + 1;
    }
    // Every id draws as itself until a page takes it (create sets it too).
    for (let i = old; i < capacity; i++) {
      this.drawId[i] = i;
    }
    this.nextFree[capacity - 1] = this.freeHead;
    this.freeHead = old;
    this.capacity = capacity;
  }

  /**
   * A new idle record of `kind` for `props`, cached under `key` when one is
   * given. A SubTexture's record holds a reference on its parent.
   */
  create(
    kind: number,
    props: object,
    key: string | null,
    parent = NULL,
  ): number {
    if (this.freeHead === NULL) {
      this.resize(this.capacity * 2);
    }
    const rec = this.freeHead;
    this.freeHead = this.nextFree[rec]!;
    this.state[rec] = TX_IDLE;
    this.kind[rec] = kind;
    this.flags[rec] = 0;
    this.loadWant[rec] = 0;
    this.w[rec] = 0;
    this.h[rec] = 0;
    this.srcW[rec] = 0;
    this.srcH[rec] = 0;
    this.resetBoxes(rec);
    this.upgrade[rec] = UPGRADE_NONE;
    this.u2[rec] = 1;
    this.v2[rec] = 1;
    this.drawId[rec] = rec;
    this.refCount[rec] = 0;
    this.wantCount[rec] = 0;
    this.retryCount[rec] = 0;
    this.bytes[rec] = 0;
    this.createdAt[rec] = this.time;
    const max = (props as { maxRetryCount?: number }).maxRetryCount;
    this.maxRetryCount[rec] = max === undefined ? this.maxRetries : max;
    this.parent[rec] = parent;
    this.ownerHead[rec] = NULL;
    this.altHead[rec] = NULL;
    this.props[rec] = props;
    this.keys[rec] = key;
    this.handles[rec] = null;
    // Nothing references it yet: an orphan until a node or a SubTexture does.
    this.listAppend(rec, F_ORPHAN);
    if (key !== null) {
      this.cache.set(key, rec);
    }
    if (parent !== NULL) {
      this.ref(parent);
      let subs = this.subs[parent]!;
      if (subs === null) {
        subs = this.subs[parent] = [];
      }
      subs.push(rec);
    }
    return rec;
  }

  /** The record whose pixels `rec` shows: its parent for a SubTexture. */
  pixelsOf(rec: number): number {
    return this.kind[rec] === KIND_SUB ? this.parent[rec]! : rec;
  }

  ref(rec: number): void {
    const n = this.refCount[rec]! + 1;
    this.refCount[rec] = n;
    if (n === 1) {
      this.listRemove(rec, F_ORPHAN);
    }
  }

  unref(rec: number): void {
    const n = this.refCount[rec]! - 1;
    this.refCount[rec] = n;
    if (n === 0) {
      this.listAppend(rec, F_ORPHAN);
    }
  }

  /**
   * One more want. The first want of an idle or freed record queues it,
   * in the viewport queue when the wanting node is in the viewport; a
   * viewport want on a record queued for the margin promotes it.
   */
  want(rec: number, viewport: boolean): void {
    const n = this.wantCount[rec]! + 1;
    this.wantCount[rec] = n;
    const state = this.state[rec]!;
    if (n === 1 && state === TX_UPLOADED) {
      this.listRemove(rec, F_LRU);
      this.wantedCount++;
      this.wantedBytes += this.bytes[rec]!;
      const page = this.drawId[rec]!;
      if (page !== rec) {
        this.want(page, false);
      }
    }
    if (state === TX_IDLE || state === TX_FREED) {
      this.setPending(rec, TX_QUEUED, true);
      this.enqueue(rec, viewport);
    } else if (state === TX_QUEUED && viewport === true) {
      this.enqueue(rec, true);
    }
  }

  /**
   * Texture.load (1.10's load()): `rec`'s pixels load now, without a node
   * wanting them. The want lasts until they are uploaded or fail for good
   * (retries included), then the record is like any other: freed by a
   * cleanup unless preventCleanup is set, its grace period counted from the
   * upload. Queued with the margin, behind the viewport loads, so a batch of
   * loads never holds back what is on screen. Nothing to do once uploaded,
   * while a load already holds a want, or after a final failure (1.10 also
   * stopped past maxRetryCount).
   */
  load(rec: number): void {
    const pixels = this.pixelsOf(rec);
    if (
      this.loadWant[pixels] === 1 ||
      this.state[pixels] === TX_UPLOADED ||
      this.failedForGood(pixels) === true
    ) {
      return;
    }
    this.loadWant[pixels] = 1;
    this.want(pixels, false);
    this.onQueued();
  }

  /** The want Texture.load holds on `rec`, if any, released. */
  private releaseLoad(rec: number): void {
    if (this.loadWant[rec] === 1) {
      this.loadWant[rec] = 0;
      this.unwant(rec);
    }
  }

  unwant(rec: number): void {
    const n = this.wantCount[rec]! - 1;
    this.wantCount[rec] = n;
    // Nobody to draw it larger for: an upgrade under way is dropped.
    if (n === 0 && this.upgrade[rec] !== UPGRADE_NONE) {
      this.dropUpgrade(rec);
    }
    if (n === 0 && this.state[rec] === TX_UPLOADED) {
      this.wantedCount--;
      this.wantedBytes -= this.bytes[rec]!;
      this.enterLru(rec);
      const page = this.drawId[rec]!;
      if (page !== rec) {
        this.unwant(page);
      }
    }
  }

  /**
   * preventCleanup on `rec` (spec 9.5): never freed while set, so kept out
   * of the LRU, which then holds only what a cleanup may free.
   */
  setPreventCleanup(rec: number, on: boolean): void {
    const flags = this.flags[rec]!;
    if (on === true) {
      this.flags[rec] = flags | F_PREVENT_CLEANUP;
      this.listRemove(rec, F_LRU);
      return;
    }
    if ((flags & F_PREVENT_CLEANUP) === 0) {
      return;
    }
    this.flags[rec] = flags & ~F_PREVENT_CLEANUP;
    if (this.wantCount[rec] === 0 && this.state[rec] === TX_UPLOADED) {
      this.enterLru(rec);
    }
  }

  /** An uploaded record nobody wants joins the LRU, unless it is never freed. */
  private enterLru(rec: number): void {
    // A page goes when its images do (MemoryManager).
    const kind = this.kind[rec]!;
    if (
      kind === KIND_COLOR ||
      kind === KIND_PAGE ||
      (this.flags[rec]! & F_PREVENT_CLEANUP) !== 0
    ) {
      return;
    }
    this.listAppend(rec, F_LRU);
  }

  /** A node wanting `rec` entered the viewport: load it ahead of the margin. */
  promote(rec: number): void {
    if (this.state[rec] === TX_QUEUED) {
      this.enqueue(rec, true);
    }
  }

  private enqueue(rec: number, viewport: boolean): void {
    const flags = this.flags[rec]!;
    // Generated pixels wait for no fetch: no viewport order to keep.
    if (this.kind[rec] !== KIND_IMAGE) {
      if ((flags & F_VIEW_QUEUED) === 0) {
        this.flags[rec] = flags | F_VIEW_QUEUED;
        this.generatedQueue.push(rec);
      }
      return;
    }
    if (viewport === true) {
      if ((flags & F_VIEW_QUEUED) === 0) {
        this.flags[rec] = flags | F_VIEW_QUEUED;
        this.viewQueue.push(rec);
      }
    } else if ((flags & F_MARGIN_QUEUED) === 0) {
      this.flags[rec] = flags | F_MARGIN_QUEUED;
      this.marginQueue.push(rec);
    }
  }

  /**
   * The next colour or noise record to generate, now LOADING: no fetch, so
   * the loader makes it at once, behind no probe and no in-flight slot
   * (1.10). A record nobody wants any more is cancelled here (back to idle)
   * and skipped. NULL when none is queued.
   */
  nextGenerated(): number {
    const queue = this.generatedQueue;
    while (queue.count > 0) {
      const rec = queue.shift();
      this.flags[rec] = this.flags[rec]! & ~F_VIEW_QUEUED;
      if (this.state[rec] !== TX_QUEUED) {
        continue;
      }
      if (this.wantCount[rec] === 0) {
        this.setPending(rec, TX_IDLE, false);
        continue;
      }
      this.state[rec] = TX_LOADING;
      return rec;
    }
    return NULL;
  }

  /**
   * The next image record to load, now LOADING: viewport records first,
   * then the margin, each first come first served. A record nobody wants
   * any more is cancelled here (back to idle) and skipped. NULL when nothing
   * is queued. An upgrade waits in the margin queue: it comes out with
   * `upgrade` UPGRADE_LOADING and its state left TX_UPLOADED (the Loader
   * reports it to `upgraded`).
   */
  nextQueued(): number {
    for (;;) {
      let rec: number;
      let view = false;
      if (this.viewQueue.count > 0) {
        rec = this.viewQueue.shift();
        this.flags[rec] = this.flags[rec]! & ~F_VIEW_QUEUED;
        view = true;
      } else if (this.marginQueue.count > 0) {
        rec = this.marginQueue.shift();
        this.flags[rec] = this.flags[rec]! & ~F_MARGIN_QUEUED;
        if (this.upgrade[rec] === UPGRADE_QUEUED) {
          // Dropped already when it stopped being wanted (unwant, free).
          this.upgrade[rec] = UPGRADE_LOADING;
          return rec;
        }
      } else {
        return NULL;
      }
      // Already taken through the other queue, or cancelled earlier.
      if (this.state[rec] !== TX_QUEUED) {
        continue;
      }
      if (this.wantCount[rec] === 0) {
        this.setPending(rec, TX_IDLE, false);
        continue;
      }
      this.state[rec] = TX_LOADING;
      const flags = this.flags[rec]!;
      this.flags[rec] =
        view === true ? flags | F_VIEW_LOAD : flags & ~F_VIEW_LOAD;
      return rec;
    }
  }

  /**
   * A load finished: `data` is `w` x `h` pixels, straight alpha when
   * `glPremultiply` (WebGL premultiplies it on upload), of a source
   * `srcW` x `srcH` after its crop (larger when decoded at its box);
   * `vector` for an SVG raster. A record nobody wants by now is closed and
   * returns to idle (spec 9.3); it reloads, from the HTTP cache, if wanted
   * again.
   */
  decoded(
    rec: number,
    data: unknown,
    w: number,
    h: number,
    glPremultiply: boolean,
    srcW = w,
    srcH = h,
    vector = false,
  ): void {
    if (this.state[rec] !== TX_LOADING) {
      closeData(data);
      return;
    }
    this.w[rec] = w;
    this.h[rec] = h;
    this.srcW[rec] = srcW;
    this.srcH[rec] = srcH;
    if (this.wantCount[rec] === 0) {
      closeData(data);
      this.setPending(rec, TX_IDLE, false);
      return;
    }
    this.data[rec] = data;
    let flags = this.flags[rec]! & ~(F_GL_PREMULTIPLY | F_VECTOR);
    if (vector === true) {
      flags |= F_VECTOR;
    }
    this.flags[rec] = glPremultiply === true ? flags | F_GL_PREMULTIPLY : flags;
    this.state[rec] = TX_DECODED;
    this.decodedBytes += w * h * 4;
    this.uploadQueue.push(rec);
    this.requestFrame();
  }

  /**
   * Close a decoded record's data and stop counting its bytes: it leaves
   * the decoded state (uploaded, failed, dropped). w and h are fixed while
   * it is decoded, so the bytes taken off are those `decoded` added.
   */
  closeDecoded(rec: number): void {
    closeData(this.data[rec]);
    this.data[rec] = null;
    if (this.state[rec] === TX_DECODED) {
      this.decodedBytes -= this.w[rec]! * this.h[rec]! * 4;
    }
  }

  /**
   * A load failed with `error`. Until `maxRetryCount` retries have run, it
   * is tried again after retryDelay (spec 9.3); then it fails for good, and
   * only then is anyone told (onFailed).
   */
  failed(rec: number, error: SceneImageError): void {
    if (this.state[rec] !== TX_LOADING) {
      return;
    }
    this.errors[rec] = error;
    const failures = this.retryCount[rec]! + 1;
    this.retryCount[rec] = failures;
    const schedule = this.schedule;
    if (failures <= this.maxRetryCount[rec]! && schedule !== null) {
      this.setPending(rec, TX_FAILED, true);
      const token = this.retryToken[rec]! + 1;
      this.retryToken[rec] = token;
      schedule(() => {
        this.retry(rec, token);
      }, retryDelay(failures));
      return;
    }
    this.setPending(rec, TX_FAILED, false);
    this.releaseLoad(rec);
    this.onFailed(rec);
  }

  /**
   * A decoded record the GPU cannot take (larger than the device's maximum
   * texture size, a compressed format with no extension on this device, an
   * upload that throws): failed for good ('unsupported'), no retry.
   */
  uploadFailed(rec: number, error: Error): void {
    this.closeDecoded(rec);
    this.errors[rec] = asImageError(error, 'unsupported');
    this.setPending(rec, TX_FAILED, false);
    this.releaseLoad(rec);
    this.onFailed(rec);
  }

  /** Failed with no retry to come. */
  failedForGood(rec: number): boolean {
    return (
      this.state[rec] === TX_FAILED && (this.flags[rec]! & F_PENDING) === 0
    );
  }

  /**
   * A retry is due: queued again if still wanted (in the queue its load
   * came from), otherwise idle (the next want queues it, its failures still
   * counted). Either way the error goes: 1.10 kept one only while failed.
   */
  private retry(rec: number, token: number): void {
    if (this.retryToken[rec] !== token || this.state[rec] !== TX_FAILED) {
      return;
    }
    this.errors[rec] = null;
    if (this.wantCount[rec] === 0) {
      this.setPending(rec, TX_IDLE, false);
      return;
    }
    this.state[rec] = TX_QUEUED;
    this.enqueue(rec, (this.flags[rec]! & F_VIEW_LOAD) !== 0);
    this.onQueued();
  }

  /**
   * The next decoded record to upload, in arrival order, left in the queue:
   * a record's first decode (TX_DECODED), or an upgrade's
   * (UPGRADE_DECODED). A record nobody wants any more is closed, returned to
   * idle and dropped (spec 3: never upload what no node wants). NULL when
   * none is waiting.
   */
  peekDecoded(): number {
    const queue = this.uploadQueue;
    while (queue.count > 0) {
      const rec = queue.first();
      if (this.upgrade[rec] === UPGRADE_DECODED) {
        // unwant and free drop an upgrade: one still here is wanted.
        return rec;
      }
      if (this.state[rec] !== TX_DECODED) {
        queue.shift();
        continue;
      }
      if (this.wantCount[rec] === 0) {
        queue.shift();
        this.closeDecoded(rec);
        this.setPending(rec, TX_IDLE, false);
        continue;
      }
      return rec;
    }
    return NULL;
  }

  /**
   * Close the decoded records nobody wants any more and return them to
   * idle, keeping the others in arrival order: while uploads are held for
   * room (doNotExceedCriticalThreshold), none reaches peekDecoded to be
   * dropped there, and its pixels would stay at the ceiling the setting
   * protects. The ones kept are held (onHeld): a node mid-switch to one
   * lets go of the old image it still shows, which may be the only room a
   * cleanup can find for it. An upgrade waiting is dropped: its record
   * draws without it. Returns how many still wait for upload.
   */
  releaseUnwantedDecoded(): number {
    const queue = this.uploadQueue;
    for (let n = queue.count; n > 0; n--) {
      const rec = queue.shift();
      if (this.upgrade[rec] === UPGRADE_DECODED) {
        // Its record draws already, and the larger texture needs the room
        // that is missing: dropped (its bytes counted no more), not held,
        // so that nothing waits on it. The next resize or want asks again.
        this.dropUpgrade(rec);
        continue;
      }
      if (this.state[rec] !== TX_DECODED) {
        continue;
      }
      if (this.wantCount[rec] === 0) {
        this.closeDecoded(rec);
        this.setPending(rec, TX_IDLE, false);
        continue;
      }
      this.onHeld(rec);
      queue.push(rec);
    }
    return queue.count;
  }

  /** peekDecoded, removed from the queue. */
  nextDecoded(): number {
    const rec = this.peekDecoded();
    if (rec !== NULL) {
      this.uploadQueue.shift();
    }
    return rec;
  }

  /** Send the record peekDecoded returned to the back of the queue. */
  rotateDecoded(): void {
    const queue = this.uploadQueue;
    queue.push(queue.shift());
  }

  /** Decoded records waiting for upload. */
  get decodedCount(): number {
    return this.uploadQueue.count;
  }

  /** Pixels the upload of `rec` (peekDecoded's) sends: an upgrade's, or its own. */
  uploadPixels(rec: number): number {
    const upgrade = this.upgradeData[rec]!;
    return this.upgrade[rec] === UPGRADE_DECODED
      ? upgrade.w * upgrade.h
      : this.w[rec]! * this.h[rec]!;
  }

  /**
   * `rec`'s data reached the GPU, taking `bytes` of it: its owners draw it
   * from the next frame. Only wanted records are uploaded.
   */
  uploaded(rec: number, bytes: number): void {
    this.closeDecoded(rec);
    this.bytes[rec] = bytes;
    this.loadedCount++;
    this.loadedBytes += bytes;
    this.wantedCount++;
    this.wantedBytes += bytes;
    this.setPending(rec, TX_UPLOADED, false);
    const page = this.drawId[rec]!;
    if (page !== rec) {
      this.want(page, false);
    }
    if (this.loadWant[rec] === 1) {
      // Texture.load's grace period runs from the upload: counted from the
      // creation, a load slower than it would land in the LRU already
      // evictable. The clock, as this may be a frame that draws nothing,
      // whose time the store never hears.
      this.createdAt[rec] = this.now();
      this.releaseLoad(rec);
    }
    this.onUploaded(rec);
    // An owner that grew while it loaded needs more than it got.
    this.checkUpgrade(rec);
  }

  /**
   * An owner draws `rec` in a box of `coverW` x `coverH` (cover, or no
   * fit) or `containW` x `containH` (contain), device pixels, Infinity for
   * one that needs the source; `drawW` x `drawH` is the box it draws in (0
   * when unknown), for the mipmap choice. Called on each want and on each
   * resize of a wanting owner (TextureNodes). The maxima grow, never
   * shrink, until the record is freed; an uploaded record whose owners now
   * need a larger decode upgrades (checkUpgrade).
   */
  wantBox(
    rec: number,
    coverW: number,
    coverH: number,
    containW: number,
    containH: number,
    drawW: number,
    drawH: number,
  ): void {
    if (coverW > this.coverW[rec]!) {
      this.coverW[rec] = coverW;
    }
    if (coverH > this.coverH[rec]!) {
      this.coverH[rec] = coverH;
    }
    if (containW > this.containW[rec]!) {
      this.containW[rec] = containW;
    }
    if (containH > this.containH[rec]!) {
      this.containH[rec] = containH;
    }
    if (drawW > 0 && drawH > 0) {
      const w = this.drawW[rec]!;
      if (w === 0 || drawW < w) {
        this.drawW[rec] = drawW;
      }
      const h = this.drawH[rec]!;
      if (h === 0 || drawH < h) {
        this.drawH[rec] = drawH;
      }
    }
    if (this.state[rec] === TX_UPLOADED) {
      this.checkUpgrade(rec);
    }
  }

  /**
   * Whether `rec`, uploaded at `w` x `h`, gets mipmaps (WebGL2 only, the
   * Uploader asks): decoded at its source size (a box decode never needs
   * them) and drawn by some owner at less than half of it on a side.
   */
  wantsMipmap(rec: number, w: number, h: number): boolean {
    const dw = this.drawW[rec]!;
    const dh = this.drawH[rec]!;
    return (
      this.kind[rec] === KIND_IMAGE &&
      (this.flags[rec]! & F_VECTOR) === 0 &&
      dw > 0 &&
      dh > 0 &&
      w === this.srcW[rec] &&
      h === this.srcH[rec] &&
      (w > 2 * dw || h > 2 * dh)
    );
  }

  /**
   * An uploaded, wanted image whose owners need a larger decode than its
   * texture (the bucket decodeScale gives for its boxes, or for an SVG the
   * box itself, past a 1.25 step) queues an upgrade in the margin queue,
   * unless one is under way. A decode never shrinks.
   */
  private checkUpgrade(rec: number): void {
    if (
      this.upgrade[rec] !== UPGRADE_NONE ||
      this.state[rec] !== TX_UPLOADED ||
      this.wantCount[rec] === 0 ||
      this.kind[rec] !== KIND_IMAGE ||
      (this.flags[rec]! & F_UPGRADE_STUCK) !== 0
    ) {
      return;
    }
    const w = this.w[rec]!;
    const h = this.h[rec]!;
    const max = this.maxTextureSize;
    let tw: number;
    let th: number;
    if ((this.flags[rec]! & F_VECTOR) !== 0) {
      const cw = this.coverW[rec]!;
      const kw = this.containW[rec]!;
      const ch = this.coverH[rec]!;
      const kh = this.containH[rec]!;
      tw = cw > kw ? cw : kw;
      th = ch > kh ? ch : kh;
      // An owner that needs the source gives no size to raster at.
      if (tw === Infinity || th === Infinity) {
        return;
      }
      // As loadSvg sizes it: the box, scaled down whole to fit `max`.
      tw = Math.ceil(tw);
      th = Math.ceil(th);
      if (tw > max || th > max) {
        const k = max / (tw > th ? tw : th);
        tw = Math.round(tw * k);
        th = Math.round(th * k);
      }
      // Its box past a bucket step: a small growth keeps its raster.
      if (tw <= w * 1.25 && th <= h * 1.25) {
        return;
      }
    } else {
      if (this.decodeToSize === false) {
        return;
      }
      const iw = this.srcW[rec]!;
      const ih = this.srcH[rec]!;
      if (iw === 0 || ih === 0) {
        return;
      }
      const s = decodeScale(
        iw,
        ih,
        this.coverW[rec]!,
        this.coverH[rec]!,
        this.containW[rec]!,
        this.containH[rec]!,
        max,
      );
      tw = Math.max(1, Math.round(iw * s));
      th = Math.max(1, Math.round(ih * s));
      if (tw <= w && th <= h) {
        return;
      }
    }
    this.upgrade[rec] = UPGRADE_QUEUED;
    this.pending++;
    this.enqueue(rec, false);
  }

  /**
   * An upgrade's load finished (the Loader): `loaded` waits in the upload
   * queue, counted in decodedBytes, while the record draws its texture.
   * One no longer wanted, or whose record was freed meanwhile, is closed.
   */
  upgraded(rec: number, loaded: UpgradeData): void {
    if (
      this.upgrade[rec] !== UPGRADE_LOADING ||
      this.state[rec] !== TX_UPLOADED
    ) {
      closeData(loaded.data);
      return;
    }
    this.upgrade[rec] = UPGRADE_DECODED;
    this.upgradeData[rec] = loaded;
    const flags = this.flags[rec]! & ~F_UPGRADE_PREMULTIPLY;
    this.flags[rec] =
      loaded.premultiply === true ? flags | F_UPGRADE_PREMULTIPLY : flags;
    this.decodedBytes += loaded.w * loaded.h * 4;
    this.uploadQueue.push(rec);
    this.requestFrame();
  }

  /** An upgrade's load failed: dropped, the record keeps its texture. */
  upgradeFailed(rec: number): void {
    if (this.upgrade[rec] === UPGRADE_LOADING) {
      this.dropUpgrade(rec);
    }
  }

  /** The upgrade's data waiting for upload is straight alpha (WebGL premultiplies it). */
  upgradePremultiply(rec: number): boolean {
    return (this.flags[rec]! & F_UPGRADE_PREMULTIPLY) !== 0;
  }

  /**
   * End `rec`'s upgrade without applying it: its decoded data closed and
   * no longer counted. Nobody wants the record, it was freed or removed,
   * its load failed, or its upload did.
   */
  dropUpgrade(rec: number): void {
    const state = this.upgrade[rec]!;
    if (state === UPGRADE_NONE) {
      return;
    }
    if (state === UPGRADE_DECODED) {
      const loaded = this.upgradeData[rec]!;
      this.decodedBytes -= loaded.w * loaded.h * 4;
      closeData(loaded.data);
      this.upgradeData[rec] = null;
    }
    this.upgrade[rec] = UPGRADE_NONE;
    this.pending--;
  }

  /**
   * `rec`'s upgrade came back no larger than its texture (the platform
   * resized short of the request): dropped, and the record makes no other
   * until it is freed, rather than upgrade forever. Never a downgrade.
   */
  refuseUpgrade(rec: number): void {
    this.dropUpgrade(rec);
    this.flags[rec] = this.flags[rec]! | F_UPGRADE_STUCK;
  }

  /**
   * The Uploader put `rec`'s upgrade on the GPU, `bytes` of it (`mipmap`:
   * with its mipmaps), in place of the texture it drew: the record's size
   * and bytes are the new ones, and a record on an atlas page has left it
   * for a texture of its own. Its owners resolve again (onUpgraded) and no
   * event is raised: what they report did not change.
   */
  upgradeUploaded(rec: number, bytes: number, mipmap: boolean): void {
    const loaded = this.upgradeData[rec]!;
    const w = loaded.w;
    const h = loaded.h;
    const page = this.drawId[rec]!;
    if (page !== rec) {
      if (this.wantCount[rec]! > 0) {
        this.unwant(page);
      }
      this.onReleased(rec);
      this.drawId[rec] = rec;
    }
    this.decodedBytes -= w * h * 4;
    closeData(loaded.data);
    this.upgradeData[rec] = null;
    this.upgrade[rec] = UPGRADE_NONE;
    this.pending--;
    this.w[rec] = w;
    this.h[rec] = h;
    if ((this.flags[rec]! & F_VECTOR) !== 0) {
      this.srcW[rec] = w;
      this.srcH[rec] = h;
    }
    const flags = this.flags[rec]! & ~F_MIPMAP;
    this.flags[rec] = mipmap === true ? flags | F_MIPMAP : flags;
    const change = bytes - this.bytes[rec]!;
    this.bytes[rec] = bytes;
    this.loadedBytes += change;
    if (this.wantCount[rec]! > 0) {
      this.wantedBytes += change;
    }
    this.onUpgraded(rec);
  }

  /** The boxes of a record created or freed: none yet. */
  private resetBoxes(rec: number): void {
    this.coverW[rec] = 0;
    this.coverH[rec] = 0;
    this.containW[rec] = 0;
    this.containH[rec] = 0;
    this.drawW[rec] = 0;
    this.drawH[rec] = 0;
  }

  /**
   * A new atlas page of `w` x `h` texels taking `bytes`: uploaded, held
   * by the atlas (never an orphan), wanted by none of its images yet.
   */
  createPage(w: number, h: number, bytes: number): number {
    const page = this.create(KIND_PAGE, {}, null);
    this.ref(page);
    this.w[page] = w;
    this.h[page] = h;
    this.bytes[page] = bytes;
    this.state[page] = TX_UPLOADED;
    this.loadedCount++;
    this.loadedBytes += bytes;
    return page;
  }

  /** Remove an empty page: its GL texture and its slot. */
  deletePage(page: number): void {
    this.dropGpu(page);
    this.state[page] = TX_FREED;
    this.unref(page);
    this.destroy(page);
  }

  /**
   * Memory cleanup (spec 9.5): delete an unwanted record's GL texture and
   * keep the record, which reloads, from the HTTP cache, when wanted again.
   */
  free(rec: number): void {
    this.dropUpgrade(rec);
    this.dropGpu(rec);
    this.state[rec] = TX_FREED;
    // Wanted again, it decodes for the boxes of its owners then.
    this.resetBoxes(rec);
    this.flags[rec] = this.flags[rec]! & ~F_UPGRADE_STUCK;
    this.onFreed(rec);
  }

  /**
   * Remove an orphan for good: its GL texture, cache entry and slot. A
   * handle that outlives it (id NULL, or a generation that changed) gets a
   * new record when used again (Texture.ts reviveTexture). Never a record
   * in flight.
   */
  destroy(rec: number): void {
    this.dropUpgrade(rec);
    this.dropGpu(rec);
    this.listRemove(rec, F_ORPHAN);
    const key = this.keys[rec]!;
    if (key !== null && this.cache.get(key) === rec) {
      this.cache.delete(key);
    }
    closeData(this.data[rec]);
    const parent = this.parent[rec]!;
    if (parent !== NULL) {
      const subs = this.subs[parent]!;
      subs.splice(subs.indexOf(rec), 1);
      this.unref(parent);
    }
    const handle = this.handles[rec] as { id: number } | null;
    if (handle !== null) {
      handle.id = NULL;
    }
    this.data[rec] = null;
    this.props[rec] = null;
    this.keys[rec] = null;
    this.errors[rec] = null;
    this.subs[rec] = null;
    this.handles[rec] = null;
    this.state[rec] = TX_IDLE;
    this.flags[rec] = 0;
    this.loadWant[rec] = 0;
    this.retryToken[rec] = this.retryToken[rec]! + 1;
    this.gen[rec] = this.gen[rec]! + 1;
    this.nextFree[rec] = this.freeHead;
    this.freeHead = rec;
  }

  /** Delete `rec`'s GL texture (if uploaded) and stop counting its bytes. */
  private dropGpu(rec: number): void {
    if (this.state[rec] !== TX_UPLOADED) {
      return;
    }
    const page = this.drawId[rec]!;
    if (page !== rec) {
      // On a page: no GL texture of its own; the page may go with it.
      if (this.wantCount[rec]! > 0) {
        this.unwant(page);
      }
      this.onReleased(rec);
      this.drawId[rec] = rec;
    } else if (this.sink !== null) {
      this.sink.deleteTexture(rec);
    }
    const bytes = this.bytes[rec]!;
    this.loadedCount--;
    this.loadedBytes -= bytes;
    if (this.wantCount[rec]! > 0) {
      this.wantedCount--;
      this.wantedBytes -= bytes;
    }
    this.bytes[rec] = 0;
    this.flags[rec] = this.flags[rec]! & ~F_MIPMAP;
    this.listRemove(rec, F_LRU);
  }

  /** Append `rec` to the LRU (F_LRU) or the orphan list (F_ORPHAN). */
  private listAppend(rec: number, list: number): void {
    const flags = this.flags[rec]!;
    if ((flags & list) !== 0) {
      return;
    }
    this.flags[rec] = flags | list;
    const lru = list === F_LRU;
    const prev = lru === true ? this.lruPrev : this.orphanPrev;
    const next = lru === true ? this.lruNext : this.orphanNext;
    const head = lru === true ? this.lruHead : this.orphanHead;
    next[rec] = NULL;
    if (head === NULL) {
      prev[rec] = rec; // a one-entry list: its own tail
      if (lru === true) {
        this.lruHead = rec;
      } else {
        this.orphanHead = rec;
      }
      return;
    }
    // The head's prev is the tail (a circular back link).
    const tail = prev[head]!;
    next[tail] = rec;
    prev[rec] = tail;
    prev[head] = rec;
  }

  private listRemove(rec: number, list: number): void {
    const flags = this.flags[rec]!;
    if ((flags & list) === 0) {
      return;
    }
    this.flags[rec] = flags & ~list;
    const lru = list === F_LRU;
    const prev = lru === true ? this.lruPrev : this.orphanPrev;
    const next = lru === true ? this.lruNext : this.orphanNext;
    const head = lru === true ? this.lruHead : this.orphanHead;
    const after = next[rec]!;
    if (rec === head) {
      if (after !== NULL) {
        prev[after] = prev[rec]!; // the new head keeps the tail link
      }
      if (lru === true) {
        this.lruHead = after;
      } else {
        this.orphanHead = after;
      }
      return;
    }
    const before = prev[rec]!;
    next[before] = after;
    if (after === NULL) {
      prev[head] = before; // rec was the tail
    } else {
      prev[after] = before;
    }
  }

  /** Add node `id` to `rec`'s owner list. */
  addOwner(rec: number, id: number): void {
    this.listAdd(this.ownerHead, I_OWNER_NEXT, I_OWNER_PREV, rec, id);
  }

  /** Remove node `id` from `rec`'s owner list. */
  removeOwner(rec: number, id: number): void {
    this.listDrop(this.ownerHead, I_OWNER_NEXT, I_OWNER_PREV, rec, id);
  }

  /** Add node `id` to `rec`'s alt owner list (its placeholder or fallback). */
  addAltOwner(rec: number, id: number): void {
    this.listAdd(this.altHead, I_ALT_NEXT, I_ALT_PREV, rec, id);
  }

  /** Remove node `id` from `rec`'s alt owner list. */
  removeAltOwner(rec: number, id: number): void {
    this.listDrop(this.altHead, I_ALT_NEXT, I_ALT_PREV, rec, id);
  }

  /**
   * Push node `id` on the front of `rec`'s node list: `head` holds each
   * record's first node, and the nodes link through their words `next`
   * and `prev` (NodeLayout), NULL-terminated.
   */
  private listAdd(
    head: Int32Array,
    next: number,
    prev: number,
    rec: number,
    id: number,
  ): void {
    const i32 = this.nodes.i32;
    const first = head[rec]!;
    i32[id * I_STRIDE + prev] = NULL;
    i32[id * I_STRIDE + next] = first;
    if (first !== NULL) {
      i32[first * I_STRIDE + prev] = id;
    }
    head[rec] = id;
  }

  /** Unlink node `id` from `rec`'s node list (see listAdd). */
  private listDrop(
    head: Int32Array,
    next: number,
    prev: number,
    rec: number,
    id: number,
  ): void {
    const i32 = this.nodes.i32;
    const before = i32[id * I_STRIDE + prev]!;
    const after = i32[id * I_STRIDE + next]!;
    if (before === NULL) {
      head[rec] = after;
    } else {
      i32[before * I_STRIDE + next] = after;
    }
    if (after !== NULL) {
      i32[after * I_STRIDE + prev] = before;
    }
    i32[id * I_STRIDE + prev] = NULL;
    i32[id * I_STRIDE + next] = NULL;
  }

  /** Move `rec` to `state`, keeping `pending` in step. */
  private setPending(rec: number, state: number, pending: boolean): void {
    this.state[rec] = state;
    const flags = this.flags[rec]!;
    const was = (flags & F_PENDING) !== 0;
    if (pending === was) {
      return;
    }
    this.flags[rec] = pending === true ? flags | F_PENDING : flags & ~F_PENDING;
    this.pending += pending === true ? 1 : -1;
  }
}
