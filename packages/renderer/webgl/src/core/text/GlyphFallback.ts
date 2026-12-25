import { isProductionEnvironment } from '../../common/flags.js';
import type { Platform, RasterizedGlyph } from '../../platform/Platform.js';
import { Shelf } from '../textures/AtlasPages.js';
import type { TextureStore } from '../textures/TextureStore.js';
import { sdfByte, signedDistances } from './glyphSdf.js';
import {
  GLYPH_UNDRAWN,
  GlyphRecord,
  setGlyph,
  warnMissingGlyph,
  type GlyphSource,
  type SdfFont,
} from './sdfFont.js';

/**
 * The first glyph page's side in texels: 1 MiB of one channel, about 450
 * CJK glyphs at 42 px. The pages after it are twice as wide (4 MiB, about
 * 1800): a text costs a draw op per page its glyphs are on, so the few
 * thousand characters a CJK app shows must not spread over many.
 */
export const GLYPH_PAGE_SIZE = 1024;
/** Glyphs drawn from a system font per frame at most. */
export const GLYPHS_PER_FRAME = 16;
/** ms of a frame those may take: the first always runs, the others while under it. */
export const GLYPH_FRAME_MS = 3;

/** What the fallback asks of the platform: its text stack and its clock. */
export type GlyphPlatform = Pick<
  Platform,
  'measureGlyph' | 'rasterizeGlyph' | 'now'
>;

/** Where glyph pages go: GlBackend implements it. */
export interface GlyphSink {
  /** A page as texture `id`: `size` x `size` one-channel texels, all 0. */
  createGlyphPage(id: number, size: number): void;
  /** `w` x `h` texels at `x`, `y` of page `id`; `w` is a multiple of 4. */
  uploadGlyph(
    id: number,
    x: number,
    y: number,
    texels: Uint8Array,
    w: number,
    h: number,
  ): void;
}

/** A glyph page: its texture record, its side, its texels (kept for a re-upload), its free space. */
export class GlyphPage {
  readonly rec: number;
  readonly size: number;
  readonly bytes: Uint8Array;
  readonly shelf: Shelf;

  constructor(rec: number, size: number) {
    this.rec = rec;
    this.size = size;
    this.bytes = new Uint8Array(size * size);
    this.shelf = new Shelf(size, size);
  }
}

/** The CSS weight a font's name ends with (`Roboto700`), else 400. */
function weightOf(font: SdfFont): number {
  const match = /([1-9]00)$/.exec(font.name);
  return match === null ? 400 : +match[1]!;
}

/** `String.fromCodePoint`, which arrived in Chrome 41, above the Chrome 38 floor. */
function charOf(code: number): string {
  return code > 0xffff
    ? String.fromCharCode(
        0xd800 + ((code - 0x10000) >> 10),
        0xdc00 + ((code - 0x10000) & 0x3ff),
      )
    : String.fromCharCode(code);
}

/**
 * The character whose advance `code` has: the ideographs of a font are all
 * one width, and so are its Hangul syllables. Measuring a character new to
 * the browser costs a font lookup (about 0.08 ms on a desktop, as much as
 * drawing it), and a CJK page has hundreds; every other script has few.
 */
function measuredBy(code: number): number {
  if (
    (code >= 0x3400 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x20000 && code <= 0x3ffff)
  ) {
    return 0x4e00;
  }
  return code >= 0xac00 && code <= 0xd7a3 ? 0xac00 : code;
}

/** A glyph of an advance alone. */
function blank(code: number, xadvance: number, texture: number): GlyphRecord {
  return new GlyphRecord(
    { id: code, x: 0, y: 0, width: 0, height: 0, xoffset: 0, yoffset: 0, xadvance },
    -1,
    null,
    0,
    0,
    texture,
  );
}

/**
 * Glyphs for characters a font's atlas lacks, drawn from the system's fonts
 * (renderers-web-v01): the GlyphSource of every font the renderer loads.
 * The way Mapbox GL draws CJK (TinySDF with localIdeographFontFamily): the
 * platform rasterizes the character with `family` at the font's design size,
 * glyphSdf turns its coverage into a single-channel SDF at the font's
 * distance range, and the glyph goes onto a glyph page, so the SDF program
 * draws it with the layout's one range (a_extra) beside the atlas's MSDF
 * glyphs. Its record joins the font's tables (setGlyph): measuring and
 * layout find it as any glyph from then on, and it is never drawn again.
 *
 * Measuring takes only the advance (`glyph`; one for all ideographs, one
 * for all Hangul syllables), so a text has its size, its lines and its cuts
 * at once. The ink (`draw`) is drawn when a layout
 * places the glyph, within a budget: `perFrame` glyphs, and after the first
 * `timeBudget` ms, for a frame's walks and whatever is laid out between it
 * and the frame before (RendererCore.measureText). A glyph past it stays
 * blank and marks the layout `incomplete`; TextNodes lays the text out again
 * next frame. Nothing is queued or scheduled here.
 *
 * Pages are one-channel squares (GLYPH_PAGE_SIZE), shelf-packed, shared by
 * every font, made through the texture store (createPage counts their
 * memory, which no cleanup frees) and the GL backend (`sink`; none
 * headless, where pages are CPU only).
 * Colour glyphs (emoji) are not drawn: they keep their room, blank.
 * Characters are drawn one by one: no shaping (Arabic joining, Indic
 * reordering) and no bidi.
 */
export class GlyphFallback implements GlyphSource {
  /** The platform; null headless: no glyph is drawn. */
  platform: GlyphPlatform | null = null;
  /** The CSS font-family list glyphs are drawn with (fallbackFontFamily). */
  family = 'sans-serif';
  /** Where pages are uploaded (the GL backend); null: CPU pages only. */
  sink: GlyphSink | null = null;
  /** Glyphs drawn per frame at most. */
  perFrame = GLYPHS_PER_FRAME;
  /** ms of drawing per frame after which no further glyph is drawn in it. */
  timeBudget = GLYPH_FRAME_MS;
  /** Glyphs drawn so far: tests and tools. */
  rasterized = 0;
  incomplete = false;
  readonly pages: GlyphPage[] = [];
  /** The first page's side; the others are twice it. */
  readonly pageSize: number;

  private readonly store: TextureStore;
  /** Glyphs drawn since refill, and the ms they took. */
  private used = 0;
  private spent = 0;
  /** Whether the platform has a text stack: asked once. */
  private able: boolean | null = null;

  constructor(store: TextureStore, pageSize = GLYPH_PAGE_SIZE) {
    this.store = store;
    this.pageSize = pageSize;
  }

  /** The end of a frame, or of an idle maintenance pass: a new budget. */
  refill(): void {
    this.used = 0;
    this.spent = 0;
  }

  /**
   * Whether a glyph the font lacks can draw from a system font here
   * (SceneCapabilities.textFallback).
   */
  available(): boolean {
    let able = this.able;
    if (able === null) {
      const platform = this.platform;
      able =
        platform !== null &&
        platform.measureGlyph(' ', 16, this.family, 400) !== null;
      this.able = able;
    }
    return able;
  }

  glyph(font: SdfFont, code: number): GlyphRecord | null {
    // Half a surrogate pair is no character: a system font draws a box.
    if (this.available() === false || (code >= 0xd800 && code <= 0xdfff)) {
      return null;
    }
    const by = measuredBy(code);
    let advance: number | null;
    if (by === code) {
      advance = this.platform!.measureGlyph(
        charOf(code),
        font.data.info.size,
        this.family,
        weightOf(font),
      );
    } else {
      const same = font.pages[by >> 8]![by & 255] ?? this.glyph(font, by);
      advance = same === null ? null : same.xadvance;
    }
    if (advance === null) {
      return null;
    }
    const glyph = blank(code, advance, GLYPH_UNDRAWN);
    setGlyph(font, code, glyph);
    return glyph;
  }

  draw(font: SdfFont, code: number, glyph: GlyphRecord): GlyphRecord {
    const used = this.used;
    if (used > 0 && (used >= this.perFrame || this.spent >= this.timeBudget)) {
      this.incomplete = true;
      return glyph;
    }
    this.used = used + 1;
    this.rasterized++;
    const platform = this.platform!;
    const start = platform.now();
    const raster = platform.rasterizeGlyph(
      charOf(code),
      font.data.info.size,
      this.family,
      weightOf(font),
    );
    let drawn =
      raster === null ? null : this.make(font, code, glyph.xadvance, raster);
    if (drawn === null) {
      // A colour glyph, or one too large for a page: blank for good.
      if (isProductionEnvironment === false) {
        warnMissingGlyph(font, code);
      }
      drawn = blank(code, glyph.xadvance, 0);
    }
    setGlyph(font, code, drawn);
    this.spent += platform.now() - start;
    return drawn;
  }

  /**
   * The record of `raster`, a glyph of `font` drawn at its design size, so
   * a pixel is a design unit: its SDF on a page, padded by half the range
   * on every side, as msdf-bmfont pads the atlas's cells (so its quad
   * reaches as far past its ink as theirs do). Null when it does not fit a
   * page.
   */
  private make(
    font: SdfFont,
    code: number,
    xadvance: number,
    raster: RasterizedGlyph,
  ): GlyphRecord | null {
    const iw = raster.width;
    const ih = raster.height;
    if (iw === 0 || ih === 0) {
      return blank(code, xadvance, 0);
    }
    const data = font.data;
    const range = data.distanceField.distanceRange;
    const pad = Math.ceil(range / 2);
    const w = iw + 2 * pad;
    // Rows of whole 4-byte words, as GL reads them; the shelf rounds alike.
    const stride = (w + 3) & ~3;
    const h = ih + 2 * pad;
    const page = this.place(w, h);
    if (page === null) {
      return null;
    }
    const x = page.shelf.x;
    const y = page.shelf.y;
    // The coverage, padded, as the distances need a margin outside the ink.
    const src = raster.alpha;
    const alpha = new Uint8Array(w * h);
    for (let row = 0; row < ih; row++) {
      const from = row * iw;
      alpha.set(src.subarray(from, from + iw), (row + pad) * w + pad);
    }
    const distances = signedDistances(alpha, w, h);
    const texels = new Uint8Array(stride * h);
    for (let row = 0; row < h; row++) {
      const o = row * stride;
      for (let col = 0; col < w; col++) {
        texels[o + col] = sdfByte(distances[row * w + col]!, range);
      }
      page.bytes.set(texels.subarray(o, o + stride), (y + row) * page.size + x);
    }
    const sink = this.sink;
    if (sink !== null) {
      sink.uploadGlyph(page.rec, x, y, texels, stride, h);
    }
    const inv = 1 / page.size;
    return new GlyphRecord(
      {
        id: code,
        x,
        y,
        width: w,
        height: h,
        xoffset: raster.left - pad,
        // yoffset counts from the line box's top, which is `base` above
        // the baseline; `top` from the baseline.
        yoffset: data.common.base + raster.top - pad,
        xadvance,
      },
      -1,
      null,
      inv,
      inv,
      page.rec,
    );
  }

  /** Room for `w` x `h` on the first page with it, or on a new page; null when it is larger than a page. */
  private place(w: number, h: number): GlyphPage | null {
    const pages = this.pages;
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i]!;
      if (page.shelf.alloc(w, h) === true) {
        return page;
      }
    }
    const size = pages.length === 0 ? this.pageSize : this.pageSize * 2;
    if (w > size || h > size) {
      return null;
    }
    const rec = this.store.createPage(size, size, size * size);
    const sink = this.sink;
    if (sink !== null) {
      sink.createGlyphPage(rec, size);
    }
    const page = new GlyphPage(rec, size);
    page.shelf.alloc(w, h);
    pages.push(page);
    return page;
  }
}
