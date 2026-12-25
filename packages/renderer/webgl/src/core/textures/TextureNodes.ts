import type { FrameEvents } from '../FrameEvents.js';
import type { NodeStore } from '../nodes/NodeStore.js';
import type { ImageType, NodeExtras } from '../nodes/Node.js';
import type { EventEmitter } from '../../common/EventEmitter.js';
import type { NodeImageState, TextureOptions } from '../../common/types.js';
import {
  DIRTY_LOCAL,
  DIRTY_SIZED,
  DIRTY_TEXTURE,
  NULL,
  ST_AUTOSIZE,
  ST_AUTOSIZE_DUE,
  ST_CONTAIN,
  ST_CONTENT_READY,
  ST_DEFER_TEXTURE,
  ST_HIDDEN,
  ST_LOADED_REPORTED,
  ST_PRELOAD,
  ST_PRELOAD_QUEUED,
  ST_PRELOAD_WANT,
  ST_SRC,
  ST_TEXT,
  ST_WANT,
  VIS_IN_BOUNDS,
  VIS_IN_VIEWPORT,
  visibilityOf,
} from '../nodes/NodeFlags.js';
import {
  KIND_COLOR,
  KIND_IMAGE,
  KIND_SUB,
  TX_FAILED,
  TX_FREED,
  TX_UPLOADED,
  type TextureStore,
} from './TextureStore.js';
import {
  imageKey,
  liveRecord,
  textureRecord,
  type ImageTextureProps,
  type Texture,
} from './Texture.js';
import { resolveUvRect, type SubRegion } from './uvRect.js';
import {
  F_H,
  F_STRIDE,
  F_TEX_H,
  F_TEX_W,
  F_W,
  F_WORLD_ALPHA,
  I_ALT_NEXT,
  I_ALT_TEXTURE,
  I_FIRST_CHILD,
  I_OWNER_NEXT,
  I_SOURCE_TEXTURE,
  I_STATE,
  I_STRIDE,
  I_TEXTURE,
  I_UID,
  I_UV_X1,
  I_UV_X2,
  I_UV_Y1,
  I_UV_Y2,
} from '../nodes/NodeLayout.js';

/**
 * The node side of the texture system: the scene pass hooks
 * (resolveTexture, onVisibility, and the resize part of packShader), node
 * release, the preload drain, and what a record's arrival or failure does
 * to the nodes in its owner list.
 *
 * Per node: `sourceTexture` is the record its source resolved to,
 * `altTexture` its placeholder or fallback (I_ALT_TEXTURE: see pick), and
 * `texture` the record whose pixels it draws (NodeStore). ST_WANT means
 * the node counts one want on each (it is in bounds, the margin included,
 * and not hidden by world alpha 0: ST_HIDDEN, or its own world alpha 0;
 * except a node moved into a subtree already culled by alpha, which keeps
 * its wants until that ancestor is shown, as no sweep tells it: spec 14,
 * item 34); ST_PRELOAD_WANT one more on its source's pixels while
 * `textureOptions.preload` is set, hidden or not.
 */
export class TextureNodes {
  private readonly store: TextureStore;
  private readonly nodes: NodeStore;
  private readonly events: FrameEvents;
  /** The live device pixels per logical pixel (RendererCore.view). */
  private readonly view: { readonly pixelRatio: number };
  private readonly rect = new Float64Array(4);
  /** The size `measure` found. */
  private dimW = 0;
  private dimH = 0;

  constructor(
    store: TextureStore,
    events: FrameEvents,
    view: { readonly pixelRatio: number } = { pixelRatio: 1 },
  ) {
    this.store = store;
    this.nodes = store.nodes;
    this.events = events;
    this.view = view;
    store.onUploaded = (rec) => this.notify(rec, true);
    store.onFreed = (rec) => this.freed(rec);
    store.onHeld = (rec) => this.held(rec);
    store.onUpgraded = (rec) => this.upgraded(rec);
    // Failed for good only: an attempt with a retry to come tells nobody,
    // node or handle (scene contract R5).
    store.onFailed = (rec) => this.notify(rec, false);
  }

  /**
   * PassHooks.resolveTexture: DIRTY_TEXTURE on a node in bounds. Resolves
   * the source to a record (creating it the first time: spec 9.2, no record
   * before a node is in bounds), takes the node's wants, and derives what
   * it shows: size, UVs and ST_CONTENT_READY.
   */
  resolveTexture(id: number): void {
    const s = this.nodes;
    const src = this.sourceOf(id, true);
    // The alt before the source, so that its want queues first: a
    // placeholder is small, or shared and loaded already.
    const alt = this.altOf(id, src);
    if (alt !== s.i32[id * I_STRIDE + I_ALT_TEXTURE]) {
      this.switchAlt(id, alt);
    }
    if (src !== s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]) {
      this.switchSource(id, src);
    }
    // On the first visit in bounds onVisibility ran before the node had a
    // record, so the first want is counted here (unless it is hidden).
    const state = s.u32[id * I_STRIDE + I_STATE]!;
    if (src !== NULL && (state & ST_WANT) === 0 && this.shown(id, state)) {
      this.addWants(id, visibilityOf(state) === VIS_IN_VIEWPORT);
    } else {
      // A textureOptions or autosize write may ask for another decode.
      this.noteBoxes(id);
    }
    this.pick(id);
    this.refresh(id);
  }

  /**
   * PassHooks.onVisibility: wants follow the bounds (spec 9.2). Entering
   * the viewport promotes a queued load ahead of the margin.
   */
  onVisibility(id: number, prev: number, next: number): void {
    const s = this.nodes;
    const store = this.store;
    const wasIn = prev >= VIS_IN_BOUNDS;
    const isIn = next >= VIS_IN_BOUNDS;
    const state = s.u32[id * I_STRIDE + I_STATE]!;
    if (wasIn === isIn) {
      const src = s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]!;
      if (next === VIS_IN_VIEWPORT && (state & ST_WANT) !== 0 && src !== NULL) {
        const alt = s.i32[id * I_STRIDE + I_ALT_TEXTURE]!;
        if (alt !== NULL) {
          store.promote(alt);
        }
        store.promote(store.pixelsOf(src));
      }
      return;
    }
    if (isIn === false) {
      if ((state & ST_WANT) !== 0) {
        this.dropWants(id);
      }
      return;
    }
    if (s.i32[id * I_STRIDE + I_SOURCE_TEXTURE] === NULL) {
      return;
    }
    // Before the wants: an old image freed while it was away is not wanted
    // again.
    this.back(id);
    // A resolve due in this visit (ST_DEFER_TEXTURE: parked while it was
    // away, or due already, as the pass hands it over) counts the wants of
    // the source it resolves to (resolveTexture): wanting the old one first
    // could queue a load only to cancel it.
    if ((state & (ST_WANT | ST_DEFER_TEXTURE)) === 0 && this.shown(id, state)) {
      this.addWants(id, next === VIS_IN_VIEWPORT);
    }
  }

  /**
   * PassHooks.onHidden: node `id`, in bounds, is hidden by world alpha 0
   * (its own or an ancestor's), so its visibility wants go, as 1.10
   * released texture ownership at world alpha 0; preload wants stay. It
   * asks for onShown when it has a source to want again.
   */
  onHidden(id: number): boolean {
    const s = this.nodes;
    if ((s.u32[id * I_STRIDE + I_STATE]! & ST_WANT) !== 0) {
      this.dropWants(id);
    }
    return s.i32[id * I_STRIDE + I_SOURCE_TEXTURE] !== NULL;
  }

  /**
   * PassHooks.onShown: node `id`, in bounds, is shown again: it wants its
   * pixels back, after the check for what was freed while it was hidden.
   * A resolve due in this visit (ST_DEFER_TEXTURE, as the pass hands it
   * over) takes the wants of the source it resolves to instead, as on a
   * return into bounds.
   */
  onShown(id: number): void {
    const s = this.nodes;
    const state = s.u32[id * I_STRIDE + I_STATE]!;
    if (
      (state & ST_WANT) !== 0 ||
      s.i32[id * I_STRIDE + I_SOURCE_TEXTURE] === NULL
    ) {
      return;
    }
    this.back(id);
    if ((state & ST_DEFER_TEXTURE) === 0) {
      this.addWants(id, visibilityOf(state) === VIS_IN_VIEWPORT);
    }
  }

  /**
   * Node `id` is back in bounds, or shown again, without its wants: what it
   * showed may have been freed meanwhile (a cleanup frees what nobody
   * wants). Mid-switch it then shows its source's pixels: it is in its
   * source's owner list, not the old image's, so a reload of the old image
   * would mark no node and draw nowhere. A node that was drawn with a
   * texture that is gone resolves again in this visit (ST_DEFER_TEXTURE,
   * which the pass folds into DIRTY_TEXTURE before its texture step), so it
   * is never emitted with a record that has no GL texture.
   */
  private back(id: number): void {
    const s = this.nodes;
    const store = this.store;
    const shown = s.i32[id * I_STRIDE + I_TEXTURE]!;
    if (shown === NULL || store.state[shown] === TX_UPLOADED) {
      return;
    }
    const pixels = store.pixelsOf(s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]!);
    if (shown !== pixels) {
      this.show(id, pixels);
    }
    const state = s.u32[id * I_STRIDE + I_STATE]!;
    if ((state & ST_CONTENT_READY) !== 0) {
      s.u32[id * I_STRIDE + I_STATE] = state | ST_DEFER_TEXTURE;
    }
  }

  /**
   * The texture part of PassHooks.packShader (DIRTY_SHADER, which every
   * w/h change raises): the records the node wants get its new box (a
   * larger one upgrades them), and a cover crop depends on the node's size.
   * Contain needs nothing more: composeWorld recomputes it.
   */
  onResize(id: number): void {
    const s = this.nodes;
    this.noteBoxes(id);
    const shown = s.i32[id * I_STRIDE + I_TEXTURE]!;
    if (shown === NULL) {
      return;
    }
    const options = s.textureOptions[id] as TextureOptions | null;
    if (options === null) {
      return;
    }
    const mode = options.resizeMode;
    if (mode === undefined || mode === null || mode.type !== 'cover') {
      return;
    }
    if (this.store.state[shown] === TX_UPLOADED) {
      this.packShown(id);
    }
  }

  /**
   * The device pixel ratio changed (Renderer.resize): every node that
   * wants an image gives its box again at the new ratio, so that a higher
   * one upgrades what it draws (scene contract R10) and a lower one keeps
   * it. A walk over the nodes, once per ratio change; no layout size
   * changed, so no resize reaches onResize.
   */
  pixelRatioChanged(): void {
    const s = this.nodes;
    for (let id = 0; id < s.capacity; id++) {
      if (s.i32[id * I_STRIDE + I_UID] !== 0) {
        this.noteBoxes(id);
      }
    }
  }

  /**
   * RendererCore.createTexture made SubTexture record `rec`: on a parent
   * already uploaded, failed or freed, its handle's event is queued now and
   * delivered after the frame's draw or from a zero-delay timer, as 1.10
   * told a new SubTexture in a microtask (a listener added in the same task
   * hears it; `loading` is no event in v2).
   */
  subTextureCreated(rec: number): void {
    const store = this.store;
    const handle = store.handles[rec] as EventEmitter;
    const parent = store.parent[rec]!;
    const state = store.state[parent]!;
    if (state === TX_UPLOADED) {
      this.measure(rec);
      this.events.queue(handle, 'loaded', { w: this.dimW, h: this.dimH });
    } else if (state === TX_FAILED) {
      this.events.queue(handle, 'failed', store.errors[parent]);
    } else if (state === TX_FREED) {
      this.events.queue(handle, 'freed', null);
    }
  }

  /**
   * Node `id` lets go of its records and their wants, at once: destroyed
   * (RendererCore.releaseNode), or left with nothing to show (`src` set to
   * null or '', `texture` to null: scene contract R1), wherever it is, so
   * that a node out of bounds or hidden, whose resolve waits, holds no
   * record either.
   */
  release(id: number): void {
    this.switchAlt(id, NULL);
    this.switchSource(id, NULL);
    const s = this.nodes;
    s.u32[id * I_STRIDE + I_STATE] =
      s.u32[id * I_STRIDE + I_STATE]! & ~(ST_WANT | ST_PRELOAD_WANT);
  }

  /**
   * Node.imageState (spec 9.7): the state of the pixels (a SubTexture's
   * sheet) of the record node `id`'s inputs name now, so a src or texture
   * written since the node last resolved (a resolve due next frame, or
   * parked out of bounds) reads its own record, never the one the node
   * still references. Read on demand: it creates, wants and marks nothing,
   * and the pass does nothing for it.
   */
  imageState(id: number): NodeImageState {
    const s = this.nodes;
    if (
      (s.u32[id * I_STRIDE + I_STATE]! & ST_SRC) === 0 &&
      s.textureRefs[id] === null
    ) {
      return 'none';
    }
    const rec = this.sourceOf(id, false);
    if (rec === NULL) {
      // No record yet: none is made before the node is first in bounds
      // (spec 9.2).
      return 'loading';
    }
    const store = this.store;
    const pixels = store.pixelsOf(rec);
    if (store.state[pixels] === TX_UPLOADED) {
      return 'loaded';
    }
    return store.failedForGood(pixels) === true ? 'failed' : 'loading';
  }

  /**
   * Preload (spec 9.2) for the nodes NodeStore.queuePreload listed: resolve
   * the source and hold a permanent want while preload is set, wherever the
   * node is. Runs before the walk (RendererCore.update).
   */
  drainPreloads(): void {
    const s = this.nodes;
    const store = this.store;
    // The live count, and the list read each time (queuePreload may grow
    // it): a node listed while the drain runs is drained in this pass, not
    // dropped with ST_PRELOAD_QUEUED still set and never listed again.
    for (let i = 0; i < s.preloadCount; i++) {
      const id = s.preloads[i]!;
      s.u32[id * I_STRIDE + I_STATE] =
        s.u32[id * I_STRIDE + I_STATE]! & ~ST_PRELOAD_QUEUED;
      if (s.i32[id * I_STRIDE + I_UID] === 0) {
        continue;
      }
      const state = s.u32[id * I_STRIDE + I_STATE]!;
      if ((state & ST_PRELOAD) !== 0) {
        const src = this.sourceOf(id, true);
        if (src !== s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]) {
          this.switchSource(id, src);
          this.sizeCacheHit(id, src);
        }
        if (
          src !== NULL &&
          (s.u32[id * I_STRIDE + I_STATE]! & ST_PRELOAD_WANT) === 0
        ) {
          s.u32[id * I_STRIDE + I_STATE] =
            s.u32[id * I_STRIDE + I_STATE]! | ST_PRELOAD_WANT;
          store.want(store.pixelsOf(src), false);
          this.noteBox(id, src);
        }
      } else if ((state & ST_PRELOAD_WANT) !== 0) {
        s.u32[id * I_STRIDE + I_STATE] = state & ~ST_PRELOAD_WANT;
        const src = s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]!;
        if (src !== NULL) {
          store.unwant(store.pixelsOf(src));
        }
      }
    }
    s.preloadCount = 0;
  }

  /**
   * The drain switched node `id` to source `src`: an uploaded record taken
   * at once (a cache hit) sizes the node now, wherever it is, as a load
   * does (notifyOwners): its loaded event, delivered after the draw, reads
   * the size (1.10), and before the walk the sizes cost no re-walk.
   */
  private sizeCacheHit(id: number, src: number): void {
    const store = this.store;
    const shown = this.nodes.i32[id * I_STRIDE + I_TEXTURE]!;
    if (
      src === NULL ||
      shown !== store.pixelsOf(src) ||
      store.state[shown] !== TX_UPLOADED
    ) {
      return;
    }
    this.applyTexSize(id, src);
    this.applyAutosize(id);
  }

  /**
   * The record node `id`'s source resolves to, or NULL: the assigned
   * texture's record, or the image record for its src and crop (looked up
   * in the cache, created on first use). Without `create` nothing is made:
   * a src with no record yet, or a texture handle whose record was removed
   * (reviveTexture), reads NULL.
   */
  private sourceOf(id: number, create: boolean): number {
    const s = this.nodes;
    if ((s.u32[id * I_STRIDE + I_STATE]! & ST_SRC) === 0) {
      const ref = s.textureRefs[id] as Texture | null;
      if (ref === null) {
        return NULL;
      }
      return create === true
        ? textureRecord(this.store, ref)
        : liveRecord(this.store, ref);
    }
    const src = s.srcs[id]!;
    const e = s.extras[id] as NodeExtras | null;
    const sx = e === null ? null : e.srcX ?? null;
    const sy = e === null ? null : e.srcY ?? null;
    const sw = e === null ? null : e.srcWidth ?? null;
    const sh = e === null ? null : e.srcHeight ?? null;
    const type = e === null ? null : e.imageType ?? null;
    const store = this.store;
    const current = s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]!;
    if (current !== NULL && store.kind[current] === KIND_IMAGE) {
      const p = store.props[current] as ImageTextureProps;
      // A texture assigned before the src can name the same src with other
      // options: it is this src's record only with the defaults.
      if (
        p.src === src &&
        p.premultiplyAlpha !== false &&
        (p.key === undefined || p.key === null || p.key === '') &&
        (p.sx ?? null) === sx &&
        (p.sy ?? null) === sy &&
        (p.sw ?? null) === sw &&
        (p.sh ?? null) === sh &&
        (p.type ?? null) === type
      ) {
        return current;
      }
    }
    return this.imageRecord(src, type, sx, sy, sw, sh, create);
  }

  /**
   * The image record for `src` with these options (looked up in the cache,
   * created on first use unless `create` is false: NULL then), as a
   * texture with default options for it would key it.
   */
  private imageRecord(
    src: string,
    type: ImageType | null,
    sx: number | null,
    sy: number | null,
    sw: number | null,
    sh: number | null,
    create: boolean,
  ): number {
    const store = this.store;
    const key = imageKey(src, null, true, sx, sy, sw, sh);
    if (key !== null) {
      const cached = store.cache.get(key);
      if (cached !== undefined) {
        return cached;
      }
    }
    if (create === false) {
      return NULL;
    }
    // Complete, in createTexture's shape: a handle made for this record
    // later reads these. No w or h: the size an app gives an SVG's texture,
    // where a node's is its box (noteBox), which changes.
    const props: Required<ImageTextureProps> = {
      src,
      premultiplyAlpha: true,
      key: null,
      type,
      w: null,
      h: null,
      sx,
      sy,
      sw,
      sh,
      maxRetryCount: store.maxRetries,
    };
    return store.create(KIND_IMAGE, props, key);
  }

  /**
   * The alt record node `id` should hold with source `src` (scene contract
   * R3, R6), creating it on first use: none once the source's pixels are
   * uploaded (or without a source); its `fallbackSrc` once they failed for
   * good, else its `placeholderSrc`. A URL naming the source's own record
   * is no alt: the node owns it once, as its source.
   */
  private altOf(id: number, src: number): number {
    if (src === NULL) {
      return NULL;
    }
    const e = this.nodes.extras[id] as NodeExtras | null;
    if (e === null || (e.placeholderSrc === null && e.fallbackSrc === null)) {
      return NULL;
    }
    const store = this.store;
    const pixels = store.pixelsOf(src);
    if (store.state[pixels] === TX_UPLOADED) {
      return NULL;
    }
    let url = e.placeholderSrc;
    if (e.fallbackSrc !== null && store.failedForGood(pixels) === true) {
      url = e.fallbackSrc;
    }
    if (url === null) {
      return NULL;
    }
    // The one it holds, when it names this URL: no key to build.
    const current = this.nodes.i32[id * I_STRIDE + I_ALT_TEXTURE]!;
    let rec: number;
    if (
      current !== NULL &&
      (store.props[current] as ImageTextureProps).src === url
    ) {
      rec = current;
    } else {
      rec = this.imageRecord(url, null, null, null, null, null, true);
    }
    return rec === pixels ? NULL : rec;
  }

  /**
   * Point node `id`'s alt at `rec` (or none). Like its other records the
   * node references it, and wants it while it holds its wants; it is in
   * the record's alt owner list, so that the record's upload reaches it.
   * A node drawing the alt it lets go of draws its source's pixels until
   * pick() chooses again.
   */
  private switchAlt(id: number, rec: number): void {
    const s = this.nodes;
    const store = this.store;
    const o = id * I_STRIDE;
    const old = s.i32[o + I_ALT_TEXTURE]!;
    if (old === rec) {
      return;
    }
    const state = s.u32[o + I_STATE]!;
    const wants = (state & ST_WANT) !== 0;
    if (old !== NULL) {
      store.removeAltOwner(old, id);
      store.unref(old);
      if (wants === true) {
        store.unwant(old);
      }
    }
    s.i32[o + I_ALT_TEXTURE] = rec;
    if (rec !== NULL) {
      store.addAltOwner(rec, id);
      store.ref(rec);
      if (wants === true) {
        store.want(rec, visibilityOf(state) === VIS_IN_VIEWPORT);
        this.noteBox(id, rec);
      }
    }
    if (old !== NULL && s.i32[o + I_TEXTURE] === old) {
      const src = s.i32[o + I_SOURCE_TEXTURE]!;
      this.show(id, src === NULL ? NULL : store.pixelsOf(src));
    }
  }

  /**
   * What node `id` with an alt draws (R3, R6): its source's pixels once
   * uploaded (switchSource and notifyOwners show them); with
   * `keepPrevious`, the previous image it still shows; else its alt once
   * uploaded; else its source's pixels: its placeholder colour, or
   * nothing, until they arrive. The alt is drawn through I_TEXTURE, the
   * path keepPrevious takes: ST_CONTENT_READY, the placeholder colour and
   * the scene pass need nothing of their own for it.
   */
  private pick(id: number): void {
    const s = this.nodes;
    const store = this.store;
    const o = id * I_STRIDE;
    const src = s.i32[o + I_SOURCE_TEXTURE]!;
    const alt = s.i32[o + I_ALT_TEXTURE]!;
    if (src === NULL || alt === NULL) {
      return;
    }
    const pixels = store.pixelsOf(src);
    if (store.state[pixels] === TX_UPLOADED) {
      return;
    }
    const shown = s.i32[o + I_TEXTURE]!;
    if (
      shown !== NULL &&
      shown !== pixels &&
      shown !== alt &&
      store.state[shown] === TX_UPLOADED
    ) {
      const options = s.textureOptions[id] as TextureOptions | null;
      if (options !== null && options.keepPrevious === true) {
        return;
      }
    }
    this.show(id, store.state[alt] === TX_UPLOADED ? alt : pixels);
  }

  /**
   * Point node `id`'s source at `rec`. Its wants move with it, and it is a
   * new assignment: its `loaded` reports again (R4). The node draws the new
   * record at once (R3): an uploaded one (a memory hit) in this frame,
   * otherwise its placeholder colour, or nothing, until it is uploaded. With
   * `textureOptions.keepPrevious` an uploaded image it shows stays on screen
   * until the new one is uploaded or fails (spec 9.4). A node whose
   * textureOptions ask for preventCleanup marks the record and its pixels
   * (a SubTexture's sheet) when it takes them.
   */
  private switchSource(id: number, rec: number): void {
    const s = this.nodes;
    const store = this.store;
    const state = s.u32[id * I_STRIDE + I_STATE]!;
    const wants = (state & ST_WANT) !== 0;
    const preload = (state & ST_PRELOAD_WANT) !== 0;
    const old = s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]!;
    s.u32[id * I_STRIDE + I_STATE] = state & ~ST_LOADED_REPORTED;
    if (old !== NULL) {
      store.removeOwner(old, id);
      store.unref(old);
      const pixels = store.pixelsOf(old);
      if (wants === true) {
        store.unwant(pixels);
      }
      if (preload === true) {
        store.unwant(pixels);
      }
    }
    s.i32[id * I_STRIDE + I_SOURCE_TEXTURE] = rec;
    if (rec === NULL) {
      this.show(id, NULL);
      return;
    }
    store.addOwner(rec, id);
    store.ref(rec);
    const pixels = store.pixelsOf(rec);
    const options = s.textureOptions[id] as TextureOptions | null;
    if (options !== null && options.preventCleanup === true) {
      // Sticky: a node without the option leaves it set (1.10 let the last
      // node to take the texture decide, spec 14); the handle clears it.
      store.setPreventCleanup(rec, true);
      if (pixels !== rec) {
        store.setPreventCleanup(pixels, true);
      }
    }
    if (wants === true) {
      store.want(pixels, visibilityOf(state) === VIS_IN_VIEWPORT);
    }
    if (preload === true) {
      store.want(pixels, false);
    }
    if (wants === true || preload === true) {
      this.noteBox(id, rec);
    }
    const shown = s.i32[id * I_STRIDE + I_TEXTURE]!;
    const uploaded = store.state[pixels] === TX_UPLOADED;
    const failed = store.failedForGood(pixels);
    if (
      options !== null &&
      options.keepPrevious === true &&
      shown !== NULL &&
      shown !== pixels &&
      store.state[shown] === TX_UPLOADED &&
      uploaded === false &&
      failed === false
    ) {
      return;
    }
    this.show(id, pixels);
    // Already there (a cache hit): its loaded or failed event is this
    // node's, and autosize applies as on a load (1.10).
    if (uploaded === true) {
      s.u32[id * I_STRIDE + I_STATE] =
        s.u32[id * I_STRIDE + I_STATE]! | ST_AUTOSIZE_DUE;
      this.loaded(id, rec);
    } else if (failed === true) {
      this.failedNode(id, pixels);
    }
  }

  /** Draw `rec`'s pixels on node `id` (its wants and references follow). */
  private show(id: number, rec: number): void {
    const s = this.nodes;
    const store = this.store;
    const old = s.i32[id * I_STRIDE + I_TEXTURE]!;
    if (old === rec) {
      return;
    }
    const state = s.u32[id * I_STRIDE + I_STATE]!;
    const wants = (state & ST_WANT) !== 0;
    if (old !== NULL) {
      store.unref(old);
      if (wants === true) {
        store.unwant(old);
      }
    }
    s.i32[id * I_STRIDE + I_TEXTURE] = rec;
    if (rec !== NULL) {
      store.ref(rec);
      if (wants === true) {
        store.want(rec, visibilityOf(state) === VIS_IN_VIEWPORT);
      }
    }
  }

  /**
   * Not hidden by world alpha 0: a node the pass is visiting has a current
   * world alpha, and a node an alpha-0 ancestor hid holds ST_HIDDEN until
   * its first visit shown (onShown then takes the wants).
   */
  private shown(id: number, state: number): boolean {
    return (
      (state & ST_HIDDEN) === 0 &&
      this.nodes.f64[id * F_STRIDE + F_WORLD_ALPHA] !== 0
    );
  }

  private addWants(id: number, viewport: boolean): void {
    const s = this.nodes;
    const store = this.store;
    s.u32[id * I_STRIDE + I_STATE] = s.u32[id * I_STRIDE + I_STATE]! | ST_WANT;
    // The alt first: it queues ahead of the source.
    const alt = s.i32[id * I_STRIDE + I_ALT_TEXTURE]!;
    if (alt !== NULL) {
      store.want(alt, viewport);
    }
    const shown = s.i32[id * I_STRIDE + I_TEXTURE]!;
    if (shown !== NULL) {
      store.want(shown, viewport);
    }
    const src = s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]!;
    if (src !== NULL) {
      store.want(store.pixelsOf(src), viewport);
    }
    this.noteBoxes(id);
  }

  /**
   * The boxes node `id` needs its wanted source (its wants or its preload
   * want) and alt decoded for (noteBox).
   */
  private noteBoxes(id: number): void {
    const s = this.nodes;
    const state = s.u32[id * I_STRIDE + I_STATE]!;
    if ((state & (ST_WANT | ST_PRELOAD_WANT)) === 0) {
      return;
    }
    const src = s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]!;
    if (src !== NULL) {
      this.noteBox(id, src);
    }
    const alt = s.i32[id * I_STRIDE + I_ALT_TEXTURE]!;
    if (alt !== NULL && (state & ST_WANT) !== 0) {
      this.noteBox(id, alt);
    }
  }

  /**
   * Node `id` wants `rec` (its source, or its alt): the box it draws it in
   * goes to the record whose pixels it shows (TextureStore.wantBox), in
   * device pixels, the node's layout size times the live pixel ratio (not
   * its world scale: a focus zoom decodes nothing again). Contain fits the
   * box, cover and no fit cover it. The source size for `decodeSize:
   * 'source'`, an autosize or text node (scene contract R9), and a
   * SubTexture (its regions are in source pixels, and the sheet's other
   * regions may be drawn larger). A node with no size gives no box.
   */
  private noteBox(id: number, rec: number): void {
    const store = this.store;
    const pixels = store.pixelsOf(rec);
    if (store.kind[pixels] !== KIND_IMAGE) {
      return;
    }
    const s = this.nodes;
    const ratio = this.view.pixelRatio;
    const w = s.f64[id * F_STRIDE + F_W]! * ratio;
    const h = s.f64[id * F_STRIDE + F_H]! * ratio;
    const state = s.u32[id * I_STRIDE + I_STATE]!;
    const options = s.textureOptions[id] as TextureOptions | null;
    if (pixels !== rec) {
      store.wantBox(pixels, Infinity, Infinity, 0, 0, 0, 0);
    } else if (
      (state & (ST_AUTOSIZE | ST_TEXT)) !== 0 ||
      (options !== null && options.decodeSize === 'source')
    ) {
      store.wantBox(pixels, Infinity, Infinity, 0, 0, w, h);
    } else if (w > 0 && h > 0) {
      if ((state & ST_CONTAIN) !== 0) {
        store.wantBox(pixels, 0, 0, w, h, w, h);
      } else {
        store.wantBox(pixels, w, h, 0, 0, w, h);
      }
    }
  }

  private dropWants(id: number): void {
    const s = this.nodes;
    const store = this.store;
    s.u32[id * I_STRIDE + I_STATE] = s.u32[id * I_STRIDE + I_STATE]! & ~ST_WANT;
    const alt = s.i32[id * I_STRIDE + I_ALT_TEXTURE]!;
    if (alt !== NULL) {
      store.unwant(alt);
    }
    const shown = s.i32[id * I_STRIDE + I_TEXTURE]!;
    if (shown !== NULL) {
      store.unwant(shown);
    }
    const src = s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]!;
    if (src !== NULL) {
      store.unwant(store.pixelsOf(src));
    }
  }

  /**
   * Derive what node `id` shows: its texture size (contain, and autosize
   * when due), its UVs, and ST_CONTENT_READY. In the walk, a size change
   * that moves or resizes the node defers ST_CONTENT_READY to the next walk
   * (a re-walk of the same frame, or the next frame after a chunk flush),
   * so that the image is never drawn with the previous transform.
   */
  private refresh(id: number): void {
    const s = this.nodes;
    const store = this.store;
    const shown = s.i32[id * I_STRIDE + I_TEXTURE]!;
    const writes = s.writes;
    if (shown === NULL || store.state[shown] !== TX_UPLOADED) {
      s.u32[id * I_STRIDE + I_STATE] =
        s.u32[id * I_STRIDE + I_STATE]! & ~ST_CONTENT_READY;
      const sizeless = shown === NULL || store.w[shown] === 0;
      if (sizeless === true) {
        // No texture, or a record that never loaded (failed: the node's
        // placeholder; or still loading): the unit square, as 1.10 used its
        // default texture coords until a texture loaded, so that a shader
        // drawing from them (a gradient, a hole) covers the node and a
        // growing program's u_uvRect equals that of every other node
        // without one, not the crop of an image shown before.
        s.f32[id * I_STRIDE + I_UV_X1] = 0;
        s.f32[id * I_STRIDE + I_UV_Y1] = 0;
        s.f32[id * I_STRIDE + I_UV_X2] = 1;
        s.f32[id * I_STRIDE + I_UV_Y2] = 1;
      }
      // Nothing shown, or a record that never loaded: no size either.
      if (sizeless === true && s.f64[id * F_STRIDE + F_TEX_W] !== 0) {
        s.f64[id * F_STRIDE + F_TEX_W] = 0;
        s.f64[id * F_STRIDE + F_TEX_H] = 0;
        if ((s.u32[id * I_STRIDE + I_STATE]! & ST_CONTAIN) !== 0) {
          s.markDirty(id, DIRTY_LOCAL | DIRTY_SIZED);
          this.sizedInWalk(id, writes);
        }
      }
      return;
    }
    // Sizes follow the source once its pixels are shown; the alt is fitted
    // by its own size and never sizes the node (R7); mid-switch the old
    // image keeps the ones it had.
    const src = s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]!;
    let sized = false;
    if (store.pixelsOf(src) === shown) {
      const contain = this.applyTexSize(id, src);
      const autosize = this.applyAutosize(id);
      sized = contain === true || autosize === true;
    } else if (shown === s.i32[id * I_STRIDE + I_ALT_TEXTURE]) {
      sized = this.applyTexSize(id, shown);
    }
    if (sized === true) {
      s.u32[id * I_STRIDE + I_STATE] =
        s.u32[id * I_STRIDE + I_STATE]! & ~ST_CONTENT_READY;
      s.markDirty(id, DIRTY_TEXTURE);
      this.sizedInWalk(id, writes);
      return;
    }
    this.packShown(id);
    s.u32[id * I_STRIDE + I_STATE] =
      s.u32[id * I_STRIDE + I_STATE]! | ST_CONTENT_READY;
  }

  /**
   * Node `id` took a size in the walk that moves or resizes it: its writes
   * make RendererCore walk again, so that a node in the viewport draws in
   * this frame. A leaf in the margin is not drawn this frame either way:
   * its writes (made since `s.writes` read `writes`) are taken back from
   * the walk's count, and its next visit, in the next frame (the writes
   * request it), composes it with the size before it can be drawn. On the
   * scroll path that saves a walk for each cached image brought into the
   * margin; a margin node the new size brings into the viewport draws from
   * that next frame, as after a load. A node with children keeps the
   * re-walk: a child can reach into the viewport.
   */
  private sizedInWalk(id: number, writes: number): void {
    const s = this.nodes;
    if (
      visibilityOf(s.u32[id * I_STRIDE + I_STATE]!) !== VIS_IN_VIEWPORT &&
      s.i32[id * I_STRIDE + I_FIRST_CHILD] === NULL
    ) {
      s.writes = writes;
    }
  }

  /**
   * Store the size node `id` shows `rec` at (its source, or its alt); true
   * when that changed its transform (contain).
   */
  private applyTexSize(id: number, rec: number): boolean {
    const s = this.nodes;
    this.measure(rec);
    const w = this.dimW;
    const h = this.dimH;
    if (
      s.f64[id * F_STRIDE + F_TEX_W] === w &&
      s.f64[id * F_STRIDE + F_TEX_H] === h
    ) {
      return false;
    }
    s.f64[id * F_STRIDE + F_TEX_W] = w;
    s.f64[id * F_STRIDE + F_TEX_H] = h;
    if ((s.u32[id * I_STRIDE + I_STATE]! & ST_CONTAIN) === 0) {
      return false;
    }
    // Sized by its texture, not moved: an image arriving does not make the
    // frame that composes it busy (its uploads would then go by the busy
    // budget, and so would the next frame's, as long as images arrive).
    s.markDirty(id, DIRTY_LOCAL | DIRTY_SIZED);
    return true;
  }

  /**
   * Size node `id` to its source when autosize is due (turned on, or a
   * texture taken: a load or a cache hit), as 1.10 did on those only, so
   * a w/h written since stays; true when its size changed. A text node's
   * size is its layout's: autosize does nothing on one (1.10).
   */
  private applyAutosize(id: number): boolean {
    const s = this.nodes;
    const state = s.u32[id * I_STRIDE + I_STATE]!;
    if ((state & ST_AUTOSIZE_DUE) === 0) {
      return false;
    }
    s.u32[id * I_STRIDE + I_STATE] = state & ~ST_AUTOSIZE_DUE;
    if ((state & (ST_AUTOSIZE | ST_TEXT)) !== ST_AUTOSIZE) {
      return false;
    }
    this.measure(s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]!);
    const w = this.dimW;
    const h = this.dimH;
    if (s.f64[id * F_STRIDE + F_W] === w && s.f64[id * F_STRIDE + F_H] === h) {
      return false;
    }
    s.applySize(id, w, h);
    // Sized by its texture, not moved (applyTexSize).
    s.markDirty(id, DIRTY_SIZED);
    return true;
  }

  /**
   * The size a record shows at into dimW / dimH: its source's (scene
   * contract R9: whatever size it was decoded at), a SubTexture's region.
   */
  private measure(rec: number): void {
    const store = this.store;
    if (store.kind[rec] === KIND_SUB) {
      const region = store.props[rec] as SubRegion;
      this.dimW = region.w;
      this.dimH = region.h;
      return;
    }
    this.dimW = store.srcW[rec]!;
    this.dimH = store.srcH[rec]!;
  }

  /**
   * Pack node `id`'s UVs for the uploaded image it shows: its source's
   * region and size, its alt's own size or, mid-switch, the old image's
   * own size. A sprite sheet shown mid-switch keeps the UVs it had: the
   * region it showed is not known any more.
   */
  private packShown(id: number): void {
    const s = this.nodes;
    const store = this.store;
    const src = s.i32[id * I_STRIDE + I_SOURCE_TEXTURE]!;
    const shown = s.i32[id * I_STRIDE + I_TEXTURE]!;
    if (store.pixelsOf(src) === shown) {
      this.packUv(id, src);
    } else if (
      shown === s.i32[id * I_STRIDE + I_ALT_TEXTURE] ||
      store.subs[shown] === null
    ) {
      this.packUv(id, shown);
    }
  }

  /**
   * Pack node `id`'s UV rect for the image it shows at `rec`'s region and
   * size. Both are in source pixels, so the rect is the same whatever size
   * the texture was decoded at; only an atlas page's slot is in texels.
   */
  private packUv(id: number, rec: number): void {
    const s = this.nodes;
    const store = this.store;
    const shown = s.i32[id * I_STRIDE + I_TEXTURE]!;
    const sub =
      store.kind[rec] === KIND_SUB ? (store.props[rec] as SubRegion) : null;
    this.measure(rec);
    resolveUvRect(
      this.rect,
      0,
      0,
      store.u2[shown]!,
      store.v2[shown]!,
      sub,
      store.srcW[shown]!,
      store.srcH[shown]!,
      s.textureOptions[id] as TextureOptions | null,
      s.f64[id * F_STRIDE + F_W]!,
      s.f64[id * F_STRIDE + F_H]!,
      this.dimW,
      this.dimH,
    );
    const rect = this.rect;
    const page = store.drawId[shown]!;
    if (page !== shown) {
      // On an atlas page: the image's rect, mapped into its slot there.
      const w = store.w[shown]!;
      const h = store.h[shown]!;
      const x = store.slotX[shown]!;
      const y = store.slotY[shown]!;
      const pw = store.w[page]!;
      const ph = store.h[page]!;
      rect[0] = (x + rect[0]! * w) / pw;
      rect[1] = (y + rect[1]! * h) / ph;
      rect[2] = (x + rect[2]! * w) / pw;
      rect[3] = (y + rect[3]! * h) / ph;
    }
    const o = id * I_STRIDE;
    const f32 = s.f32;
    f32[o + I_UV_X1] = rect[0]!;
    f32[o + I_UV_Y1] = rect[1]!;
    f32[o + I_UV_X2] = rect[2]!;
    f32[o + I_UV_Y2] = rect[3]!;
  }

  /**
   * Record `rec` uploaded (`ok`) or failed for good: every node asking for
   * it, directly or through a SubTexture, switches to it, takes its size
   * and resolves again next frame (the pixels draw from the frame after
   * the upload); its handles and the nodes get their events.
   */
  private notify(rec: number, ok: boolean): void {
    const store = this.store;
    this.notifyOwners(rec, rec, ok);
    const subs = store.subs[rec]!;
    if (subs !== null) {
      for (let i = 0; i < subs.length; i++) {
        this.notifyOwners(subs[i]!, rec, ok);
      }
    }
    if (ok === true) {
      this.markAlts(rec, true);
    }
  }

  /**
   * The nodes holding `rec` as their alt: on its upload (`pick`) each
   * draws it unless its source is there first; either way they resolve
   * again in their next visit. They hear nothing: an alt reports no event
   * (R4), and a failed one leaves its nodes on their placeholder colour.
   */
  private markAlts(rec: number, pick: boolean): void {
    const s = this.nodes;
    let id = this.store.altHead[rec]!;
    while (id !== NULL) {
      const next = s.i32[id * I_STRIDE + I_ALT_NEXT]!;
      if (pick === true) {
        this.pick(id);
      }
      s.markDirty(id, DIRTY_TEXTURE);
      id = next;
    }
  }

  /**
   * An upgrade replaced `rec`'s texture with a larger decode (scene
   * contract R10): the nodes asking for it, directly, through a
   * SubTexture or as their alt, resolve again in their next visit, which
   * repacks their UVs (a record that left an atlas page) and gives their
   * boxes again (one that grew meanwhile upgrades it further). Nothing is
   * reported: the image is the same.
   */
  private upgraded(rec: number): void {
    const store = this.store;
    this.markOwners(rec);
    const subs = store.subs[rec]!;
    if (subs !== null) {
      for (let i = 0; i < subs.length; i++) {
        this.markOwners(subs[i]!);
      }
    }
    this.markAlts(rec, false);
  }

  private markOwners(listRec: number): void {
    const s = this.nodes;
    let id = this.store.ownerHead[listRec]!;
    while (id !== NULL) {
      s.markDirty(id, DIRTY_TEXTURE);
      id = s.i32[id * I_STRIDE + I_OWNER_NEXT]!;
    }
  }

  /**
   * Memory cleanup freed `rec` (spec 9.5): its owners resolve again (it
   * reloads when one is next in bounds), and they and its handle hear
   * `freed` (1.10).
   */
  private freed(rec: number): void {
    const store = this.store;
    this.freedOwners(rec);
    const subs = store.subs[rec]!;
    if (subs !== null) {
      for (let i = 0; i < subs.length; i++) {
        this.freedOwners(subs[i]!);
      }
    }
    // The same backstop for the nodes holding it as their alt, silently.
    this.markAlts(rec, false);
  }

  private freedOwners(listRec: number): void {
    const s = this.nodes;
    const store = this.store;
    const handle = store.handles[listRec] as EventEmitter | null;
    if (handle !== null) {
      this.events.queue(handle, 'freed', null);
    }
    let id = store.ownerHead[listRec]!;
    while (id !== NULL) {
      // A backstop: an owner of a freed record is away (out of bounds or
      // hidden, as a cleanup frees only what nobody wants), and back()
      // parks its resolve when it returns. Kept, conservatively, with the
      // frame it requests, as 1.10 requested a render on freed.
      s.markDirty(id, DIRTY_TEXTURE);
      const node = s.handles[id] as EventEmitter;
      if (node.hasListener('freed') === true) {
        this.events.queue(node, 'freed', { type: 'texture' });
      }
      id = s.i32[id * I_STRIDE + I_OWNER_NEXT]!;
    }
  }

  /**
   * Decoded `rec` waits for room (doNotExceedCriticalThreshold): the nodes
   * asking for it, directly or through a SubTexture, stop showing the old
   * image keepPrevious kept mid-switch (spec 9.4). Shown, it stays wanted,
   * and its bytes may be the only room a cleanup can make for `rec`, so the
   * new image would wait behind the one it replaces for good. Such a node
   * shows `rec`'s pixels, as back() does: its placeholder color or nothing
   * until they arrive, as every node without keepPrevious does (never its
   * color, which a node showing no texture at all would draw).
   */
  private held(rec: number): void {
    const store = this.store;
    this.releaseShown(rec, rec);
    const subs = store.subs[rec]!;
    if (subs !== null) {
      for (let i = 0; i < subs.length; i++) {
        this.releaseShown(subs[i]!, rec);
      }
    }
  }

  private releaseShown(listRec: number, pixels: number): void {
    const s = this.nodes;
    let id = this.store.ownerHead[listRec]!;
    while (id !== NULL) {
      const shown = s.i32[id * I_STRIDE + I_TEXTURE]!;
      // Not its alt: a placeholder is small, and pick() would show it
      // again at the next resolve, to be let go at the next hold.
      if (
        shown !== NULL &&
        shown !== pixels &&
        shown !== s.i32[id * I_STRIDE + I_ALT_TEXTURE]
      ) {
        this.show(id, pixels);
        // Resolves again in its next visit, so it is not drawn with the
        // old image's content flag.
        s.markDirty(id, DIRTY_TEXTURE);
      }
      id = s.i32[id * I_STRIDE + I_OWNER_NEXT]!;
    }
  }

  private notifyOwners(listRec: number, pixels: number, ok: boolean): void {
    const s = this.nodes;
    const store = this.store;
    const handle = store.handles[listRec] as EventEmitter | null;
    if (handle !== null) {
      if (ok === true) {
        this.measure(listRec);
        this.events.queue(handle, 'loaded', { w: this.dimW, h: this.dimH });
      } else {
        this.events.queue(handle, 'failed', store.errors[pixels]);
      }
    }
    let id = store.ownerHead[listRec]!;
    while (id !== NULL) {
      const next = s.i32[id * I_STRIDE + I_OWNER_NEXT]!;
      this.show(id, pixels);
      s.markDirty(id, DIRTY_TEXTURE);
      if (ok === true) {
        // Its placeholder or fallback has done its part.
        this.switchAlt(id, NULL);
        // Before the event, so a listener reads the autosized w/h (1.10).
        s.u32[id * I_STRIDE + I_STATE] =
          s.u32[id * I_STRIDE + I_STATE]! | ST_AUTOSIZE_DUE;
        this.applyTexSize(id, listRec);
        this.applyAutosize(id);
        this.loaded(id, listRec);
      } else {
        this.failedNode(id, pixels);
        // R6: its fallback takes the alt (wanted now), or its placeholder
        // stays; the node stays an owner of its source, so a later load of
        // it (a re-arm, R5) replaces either.
        const alt = this.altOf(id, listRec);
        if (alt !== s.i32[id * I_STRIDE + I_ALT_TEXTURE]) {
          this.switchAlt(id, alt);
        }
        this.pick(id);
      }
      id = next;
    }
  }

  /**
   * Node `id`'s loaded event for its source `rec`, with the source's size
   * (scene contract R4): any size, 1 px too, once per source the node
   * switched to (ST_LOADED_REPORTED, which switchSource clears), so a
   * texture freed while the node was away and uploaded again on its return
   * does not report again. A colour texture, a generated 1 x 1 with no load
   * to report, never does (1.10's rule, which skipped any side of 1, kept
   * these out and 1 px images with them). Like the node's failed and freed,
   * it is queued only for a node listening to it as it is raised (1.10
   * emitted it then): most nodes listen to nothing, and the payload is two
   * objects.
   */
  private loaded(id: number, rec: number): void {
    const s = this.nodes;
    const state = s.u32[id * I_STRIDE + I_STATE]!;
    const store = this.store;
    if (
      (state & ST_LOADED_REPORTED) !== 0 ||
      store.kind[store.pixelsOf(rec)] === KIND_COLOR
    ) {
      return;
    }
    s.u32[id * I_STRIDE + I_STATE] = state | ST_LOADED_REPORTED;
    const node = s.handles[id] as EventEmitter;
    if (node.hasListener('loaded') === false) {
      return;
    }
    this.measure(rec);
    this.events.queue(node, 'loaded', {
      type: 'texture',
      dimensions: { w: this.dimW, h: this.dimH },
    });
  }

  /**
   * Node `id`'s source failed for good (R5). A recovery after it (the
   * record loads again) is reported: the `loaded` bit goes.
   */
  private failedNode(id: number, pixels: number): void {
    const s = this.nodes;
    s.u32[id * I_STRIDE + I_STATE] =
      s.u32[id * I_STRIDE + I_STATE]! & ~ST_LOADED_REPORTED;
    const node = s.handles[id] as EventEmitter;
    if (node.hasListener('failed') === true) {
      this.events.queue(node, 'failed', {
        type: 'texture',
        error: this.store.errors[pixels],
      });
    }
  }
}
