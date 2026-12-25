import { NULL } from '../nodes/NodeFlags.js';
import {
  F_GL_PREMULTIPLY,
  UPGRADE_DECODED,
  type TextureStore,
} from './TextureStore.js';
import type { MemoryManager } from './MemoryManager.js';
import type { AtlasPages } from './AtlasPages.js';
import type { CompressedData } from './compressed.js';
import { ENABLE_COMPRESSED_TEXTURES } from '../../common/flags.js';
import { TextureError, TextureErrorCode } from './TextureError.js';

/** Where pixels go: GlBackend implements it. */
export interface TextureSink {
  /**
   * The largest texture side the device takes (MAX_TEXTURE_SIZE, read once
   * at startup); 0 when unknown.
   */
  readonly maxTextureSize: number;
  /**
   * Mipmaps can be generated for any texture size (WebGL2; WebGL1 needs
   * power-of-two sides). Absent reads as false.
   */
  readonly canMipmap?: boolean;
  /**
   * Upload `source` as texture `id` (re-specifying it when it exists), with
   * its mipmaps generated and sampled when `mipmap` is set (canMipmap
   * only), else sampled LINEAR from level 0.
   */
  uploadTexture(
    id: number,
    source: TexImageSource | ArrayBufferView,
    w: number,
    h: number,
    premultiply: boolean,
    mipmap?: boolean,
  ): void;
  /** False when the device cannot take the compressed format. */
  uploadCompressed(id: number, data: CompressedData): boolean;
  deleteTexture(id: number): void;
}

/**
 * GPU bytes of an upload, 1.10's estimate: RGBA plus 10% driver padding
 * for an image, 4 bytes a pixel for raw bytes (a ColorTexture); a third
 * more with mipmaps.
 */
export function uploadBytes(
  data: unknown,
  w: number,
  h: number,
  mipmap = false,
): number {
  const bytes = ArrayBuffer.isView(data) === true ? w * h * 4 : w * h * 4 * 1.1;
  return mipmap === true ? (bytes * 4) / 3 : bytes;
}

/**
 * Pixels a busy frame uploads at most (the busyUploadPixels default:
 * 512 x 512); the first upload of a frame may be twice that.
 */
export const BUSY_UPLOAD_PIXELS = 262144;
/**
 * Busy frames a texture too large for any busy frame (more than twice the
 * budget) is sent back in; then it keeps its place and goes alone.
 */
export const BUSY_WAIT = 8;

/**
 * The upload time of an idle frame: `limit` (textureProcessingTimeLimit),
 * at most three quarters of the frame period (`period` 0 or less: 60 Hz),
 * so that the uploads and the frame's own work fit one frame.
 */
export function idleUploadTime(limit: number, period: number): number {
  const cap = 0.75 * (period > 0 ? period : 1000 / 60);
  return limit < cap ? limit : cap;
}

/**
 * The sink's upload, apart so that no try/catch sits in `run` or its loop
 * (Crankshaft, the optimizer up to Chrome 58, gives up on a function
 * containing one): what it threw, or null. 1.10 caught an upload error per texture
 * too, rather than let it unwind the frame (a source the context refuses,
 * such as a tainted canvas).
 */
function tryUpload(
  sink: TextureSink,
  id: number,
  source: TexImageSource | ArrayBufferView,
  w: number,
  h: number,
  premultiply: boolean,
  mipmap: boolean,
): Error | null {
  try {
    sink.uploadTexture(id, source, w, h, premultiply, mipmap);
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/** tryUpload into an atlas page slot (AtlasPages.place gave it). */
function tryUploadToPage(
  atlas: AtlasPages,
  rec: number,
  source: TexImageSource | ArrayBufferView,
  w: number,
  h: number,
  premultiply: boolean,
): Error | null {
  try {
    atlas.upload(rec, source, w, h, premultiply);
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/**
 * tryUpload for a compressed container: what the upload threw, an error
 * for a format the device has no extension for, or null.
 */
function tryUploadCompressed(
  sink: TextureSink,
  id: number,
  data: CompressedData,
): Error | null {
  let supported: boolean;
  try {
    supported = sink.uploadCompressed(id, data);
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  if (supported === true) {
    return null;
  }
  return new TextureError(
    TextureErrorCode.TEXTURE_UPLOAD_FAILED,
    `Compressed texture format 0x${data.glInternalFormat.toString(
      16,
    )} is not supported by this device`,
  );
}

/**
 * Uploads decoded textures after a frame's draw (spec 9.4), so the GPU
 * works through the frame's draw calls while texImage2D copies pixels, and
 * a texture uploaded in frame N draws in frame N+1.
 *
 * A busy frame (something moves: an animation, a drag) uploads by pixels,
 * not time (time is 1 ms granular on device; pixels are the reliable
 * budget): while the frame's total stays within the budget, its first
 * upload up to twice the budget. A texture larger than that goes to the
 * back of the queue, so that it holds up nothing behind it, in at most
 * BUSY_WAIT busy frames; then it keeps its place and goes alone when it
 * reaches the front. An idle frame (nothing moved, or nothing drawn) uploads
 * until its time is up, reading the clock once per upload.
 */
export class Uploader {
  private readonly store: TextureStore;
  private readonly sink: TextureSink;
  private readonly now: () => number;
  private readonly requestFrame: () => void;
  private readonly memory: MemoryManager | null;
  /** Shared pages for small images (the imageAtlas setting); null when off. */
  private readonly atlas: AtlasPages | null;
  /** The sink's maxTextureSize, Infinity when unknown. */
  private readonly maxSize: number;
  /** The sink generates mipmaps (WebGL2). */
  private readonly canMipmap: boolean;
  /**
   * Busy frames that sent a large texture back since the last large
   * upload, or since the queue was last empty.
   */
  private waited = 0;
  /** Pixels above which a texture is large: twice the last run's busy budget. */
  private large = 2 * BUSY_UPLOAD_PIXELS;

  /**
   * `requestFrame` asks for the frame that carries on with what a run left
   * (the Renderer: a frame for the uploader alone, as for a decode; an
   * upload marks its own nodes, which ask for the draw).
   */
  constructor(
    store: TextureStore,
    sink: TextureSink,
    now: () => number,
    requestFrame: () => void,
    memory: MemoryManager | null = null,
    atlas: AtlasPages | null = null,
  ) {
    this.store = store;
    this.sink = sink;
    this.now = now;
    this.requestFrame = requestFrame;
    this.memory = memory;
    this.atlas = atlas;
    const max = sink.maxTextureSize;
    this.maxSize = max > 0 ? max : Infinity;
    this.canMipmap = sink.canMipmap === true;
  }

  /**
   * doNotExceedCriticalThreshold: while critical, uploads wait (spec 9.3: a
   * deferral, not a failure) for a cleanup to make room, which asks for a
   * frame (MemoryManager): the frame's own critical cleanup, or a later
   * one should the unwanted records still be within their grace period.
   * What nobody wants any more is released meanwhile rather than held at
   * the ceiling (1.10 failed it), and the check for room comes back only
   * for a texture someone still wants.
   */
  private held(): boolean {
    const memory = this.memory;
    if (memory === null || memory.blocked === false) {
      return false;
    }
    if (this.store.releaseUnwantedDecoded() > 0) {
      memory.waitForRoom();
    }
    return true;
  }

  /**
   * Upload within the frame's budget: `busyPixels` pixels in a busy frame,
   * `timeLimit` ms otherwise (idleUploadTime). Returns how many uploads ran
   * (a texture failed for good counts as one).
   */
  run(busy: boolean, timeLimit: number, busyPixels: number): number {
    const store = this.store;
    // Nothing decoded: no clock read (the common frame).
    if (store.decodedCount === 0) {
      return 0;
    }
    if (this.held() === true) {
      // What the hold released may have drained the queue: no wait left.
      if (store.decodedCount === 0) {
        this.waited = 0;
      }
      return 0;
    }
    this.large = 2 * busyPixels;
    let uploaded = 0;
    if (busy === true) {
      uploaded = this.runBusy(busyPixels);
    } else {
      const start = this.now();
      for (;;) {
        if (uploaded > 0 && this.held() === true) {
          break;
        }
        const rec = store.nextDecoded();
        if (rec === NULL) {
          break;
        }
        this.upload(rec);
        uploaded++;
        if (this.now() - start >= timeLimit) {
          break;
        }
      }
    }
    if (store.decodedCount === 0) {
      // Drained: a large texture dropped while it waited leaves no wait
      // for the next one to inherit.
      this.waited = 0;
    } else {
      // Left over: the next frame carries on (it may not otherwise come).
      this.requestFrame();
    }
    return uploaded;
  }

  /**
   * Renderer.destroy: close the decoded data no upload will take now (an
   * ImageBitmap holds native memory until it is closed).
   */
  destroy(): void {
    const store = this.store;
    let rec = store.nextDecoded();
    while (rec !== NULL) {
      if (store.upgrade[rec] === UPGRADE_DECODED) {
        store.dropUpgrade(rec);
      } else {
        store.closeDecoded(rec);
      }
      rec = store.nextDecoded();
    }
  }

  /**
   * A busy frame: uploads while the frame's pixels stay within `budget`,
   * the first one up to twice it. One that does not fit waits for the next
   * frame, at the front; one too large for any busy frame goes to the back,
   * a frame that sends one back counts a wait, and after BUSY_WAIT of them
   * it stays where it is and goes alone once it reaches the front.
   */
  private runBusy(budget: number): number {
    const store = this.store;
    const large = this.large;
    let pixels = 0;
    let uploaded = 0;
    let sentBack = 0;
    for (;;) {
      if (uploaded > 0 && this.held() === true) {
        break;
      }
      const rec = store.peekDecoded();
      if (rec === NULL) {
        break;
      }
      const size = store.uploadPixels(rec);
      if (uploaded === 0 ? size <= large : pixels + size <= budget) {
        store.nextDecoded();
        this.upload(rec);
        uploaded++;
        pixels += size;
        continue;
      }
      if (size <= large || this.waited >= BUSY_WAIT) {
        // First in the next busy frame; a large one whose wait is over goes
        // now when the frame has uploaded nothing else.
        if (uploaded === 0) {
          store.nextDecoded();
          this.upload(rec);
          uploaded++;
        }
        break;
      }
      store.rotateDecoded();
      sentBack++;
      // Everything left is large: nothing more goes this frame.
      if (sentBack >= store.decodedCount) {
        break;
      }
    }
    if (sentBack > 0) {
      this.waited++;
    }
    return uploaded;
  }

  /**
   * Upload `rec`, or fail it for good: larger than the device takes (WebGL
   * would refuse it without an exception, and it would sample black), or
   * refused by the upload (it throws). An upgrade goes up in place of the
   * texture the record draws (uploadUpgrade).
   */
  private upload(rec: number): void {
    const store = this.store;
    if (store.upgrade[rec] === UPGRADE_DECODED) {
      this.uploadUpgrade(rec);
      return;
    }
    const data = store.data[rec];
    const w = store.w[rec]!;
    const h = store.h[rec]!;
    const max = this.maxSize;
    if (w > max || h > max) {
      store.uploadFailed(
        rec,
        new TextureError(
          TextureErrorCode.TEXTURE_UPLOAD_FAILED,
          `Texture ${w}x${h} exceeds the maximum texture size of this device (${max})`,
        ),
      );
      return;
    }
    // A large upload, idle or busy, starts the next one's wait afresh.
    if (w * h > this.large) {
      this.waited = 0;
    }
    if (
      ENABLE_COMPRESSED_TEXTURES === true &&
      (data as CompressedData).mipmaps !== undefined
    ) {
      this.uploadCompressed(rec, data as CompressedData);
      return;
    }
    // A source decode drawn at under half its size: mipmaps, or it aliases.
    const mipmap = this.canMipmap === true && store.wantsMipmap(rec, w, h);
    const atlas = this.atlas;
    if (
      mipmap === false &&
      atlas !== null &&
      atlas.accepts(rec, w, h) === true
    ) {
      this.uploadToPage(atlas, rec, data as TexImageSource | ArrayBufferView);
      return;
    }
    const error = tryUpload(
      this.sink,
      rec,
      data as TexImageSource | ArrayBufferView,
      w,
      h,
      (store.flags[rec]! & F_GL_PREMULTIPLY) !== 0,
      mipmap,
    );
    if (error !== null) {
      this.failUpload(rec, error);
      return;
    }
    store.uploaded(rec, uploadBytes(data, w, h, mipmap));
    if (this.memory !== null) {
      this.memory.checkCritical();
    }
  }

  /**
   * `rec`'s upgrade, a larger decode, goes up in place of the texture the
   * record draws (texImage2D re-specifies it; a record on an atlas page
   * gets a texture of its own and leaves the page), so that no frame draws
   * it blank. One no larger than the texture is refused, and one the
   * upload refuses is dropped: the record keeps drawing what it had.
   */
  private uploadUpgrade(rec: number): void {
    const store = this.store;
    const loaded = store.upgradeData[rec]!;
    const w = loaded.w;
    const h = loaded.h;
    if (
      (w <= store.w[rec]! && h <= store.h[rec]!) ||
      w > this.maxSize ||
      h > this.maxSize
    ) {
      store.refuseUpgrade(rec);
      return;
    }
    const mipmap = this.canMipmap === true && store.wantsMipmap(rec, w, h);
    const onPage = store.drawId[rec] !== rec;
    const error = tryUpload(
      this.sink,
      rec,
      loaded.data as TexImageSource | ArrayBufferView,
      w,
      h,
      store.upgradePremultiply(rec),
      mipmap,
    );
    if (error !== null) {
      // A new texture of its own the failed upload may have made goes; a
      // texture it drew keeps what it had (the upload threw first).
      if (onPage === true) {
        this.sink.deleteTexture(rec);
      }
      store.dropUpgrade(rec);
      return;
    }
    store.upgradeUploaded(rec, uploadBytes(loaded.data, w, h, mipmap), mipmap);
    if (this.memory !== null) {
      this.memory.checkCritical();
    }
  }

  /**
   * `rec` onto an atlas page: a slot on the first page with room, or on a
   * new one (one texImage2D with no pixels, in the same budget). The page
   * counts the bytes, so the image counts none. A refused upload gives the
   * slot back (a hole: the page reuses none) and fails for good.
   */
  private uploadToPage(
    atlas: AtlasPages,
    rec: number,
    data: TexImageSource | ArrayBufferView,
  ): void {
    const store = this.store;
    const w = store.w[rec]!;
    const h = store.h[rec]!;
    atlas.place(rec, w, h);
    const error = tryUploadToPage(
      atlas,
      rec,
      data,
      w,
      h,
      (store.flags[rec]! & F_GL_PREMULTIPLY) !== 0,
    );
    if (error !== null) {
      atlas.release(rec);
      store.uploadFailed(rec, error);
      return;
    }
    store.uploaded(rec, 0);
    if (this.memory !== null) {
      this.memory.checkCritical();
    }
  }

  /**
   * An upload refused `rec`: it fails for good, and the GL texture the
   * upload may have created goes with it (a failed record is never freed,
   * and the next record in its slot must start from a fresh one).
   */
  private failUpload(rec: number, error: Error): void {
    this.sink.deleteTexture(rec);
    this.store.uploadFailed(rec, error);
  }

  /**
   * A compressed container. A KTX level 0 goes up block-padded
   * (compressed.ts), so its UV rect stops short of the padding (1.10
   * txCoords); PVR and ASTC go up at their own size. 1.10 counted the first
   * level's bytes. A device with no extension for the format, or an upload
   * that throws, fails it for good.
   */
  private uploadCompressed(rec: number, data: CompressedData): void {
    const store = this.store;
    const error = tryUploadCompressed(this.sink, rec, data);
    if (error !== null) {
      this.failUpload(rec, error);
      return;
    }
    if (data.type === 'ktx') {
      const block = data.blockInfo;
      store.u2[rec] = data.w / (Math.ceil(data.w / block.width) * block.width);
      store.v2[rec] =
        data.h / (Math.ceil(data.h / block.height) * block.height);
    }
    store.uploaded(rec, data.mipmaps[0]!.byteLength);
    if (this.memory !== null) {
      this.memory.checkCritical();
    }
  }
}
