// Glyphs a font's MSDF atlas lacks are drawn from a system font
// (GlyphFallback): measured by the platform when text is laid out, so its
// geometry is final at once, and rasterized once at the atlas's design size
// into an SDF on a glyph page, within a budget per frame. On a headless
// RendererCore, with a stand-in text stack and clock: the budget, the
// pages, the layouts the cache may keep, the frames a waiting text asks for.
// And with the base Platform, which has no text stack: nothing changes from
// before.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { RendererCore } = await import('../dist/webgl/src/core/RendererCore.js');
const { Platform } = await import('../dist/webgl/src/platform/Platform.js');
const { parseSdfFont, measureText } = await import(
  '../dist/webgl/src/core/text/sdfFont.js'
);
const { layoutText } = await import('../dist/webgl/src/core/text/TextLayout.js');
const { GLYPH_PAGE_SIZE } = await import(
  '../dist/webgl/src/core/text/GlyphFallback.js'
);
const { KIND_PAGE } = await import('../dist/webgl/src/core/textures/TextureStore.js');

/** An atlas of the space and 'a', at a design size of 42 and a range of 4. */
const glyph = (id, width) => ({
  id,
  x: 0,
  y: 0,
  width,
  height: width,
  xoffset: 0,
  yoffset: 10,
  xadvance: 20,
});
const data = {
  pages: ['t.png'],
  chars: [glyph(32, 0), glyph(97, 16)],
  kernings: [],
  info: { face: 't', size: 42 },
  common: { lineHeight: 50, base: 40, scaleW: 64, scaleH: 64 },
  distanceField: { fieldType: 'msdf', distanceRange: 4 },
  lightningMetrics: { ascender: 800, descender: -200, lineGap: 0, unitsPerEm: 1000 },
};

const props = (text, extra = {}) => ({
  text,
  fontSize: 42,
  fontStyle: 'normal',
  letterSpacing: 0,
  lineHeight: 0,
  maxWidth: 0,
  maxHeight: 0,
  maxLines: 0,
  textAlign: 'left',
  wordBreak: 'normal',
  overflowSuffix: '',
  rtl: false,
  ...extra,
});

/** `n` distinct CJK characters from U+4E00. */
const cjk = (n, from = 0x4e00) => {
  let s = '';
  for (let i = 0; i < n; i++) s += String.fromCharCode(from + i);
  return s;
};

/**
 * A stand-in for the platform's text stack and clock: every character
 * advances 30 px (a space 10), with an ink box of `size` x `size`, fully
 * covered, 32 px above the baseline; no mask for the characters in
 * `colour`. Drawn characters are logged in `drawn`, measured ones in
 * `measured`; drawing one moves the clock by `cost` ms.
 */
function textStack({ size = 24, cost = 0, colour = [] } = {}) {
  let t = 0;
  const drawn = [];
  const measured = [];
  return {
    drawn,
    measured,
    now: () => t,
    measureGlyph(text, px, family, weight) {
      measured.push({ text, px, family, weight });
      return text === ' ' ? 10 : 30;
    },
    rasterizeGlyph(text, px, family, weight) {
      drawn.push({ text, px, family, weight });
      t += cost;
      if (colour.includes(text)) return null;
      return {
        alpha: new Uint8Array(size * size).fill(255),
        width: size,
        height: size,
        left: 1,
        top: -32,
      };
    },
  };
}

/** A headless core whose glyph fallback draws with a stand-in text stack, and a font on it. */
function setup(options, settings = {}) {
  const core = new RendererCore({ appWidth: 1920, appHeight: 1080, ...settings });
  const stack = textStack(options);
  core.glyphs.platform = stack;
  const font = parseSdfFont('Test', structuredClone(data), undefined);
  font.glyphSource = core.glyphs;
  return { core, font, stack };
}

/** A core with the font 'Test' loaded (its atlas never arrives headless: text lays out and waits to draw). */
async function loaded(options, atlas = data, settings = {}) {
  const { core, stack } = setup(options, settings);
  core.fonts.fetch = async () => structuredClone(atlas);
  core.loadFont({ fontFamily: 'Test', atlasUrl: 't.png', atlasDataUrl: 't.json' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { core, stack };
}

/** Updates until no frame is asked for: how many it took (at most `limit`). */
function settle(core, limit = 200) {
  let n = 0;
  while (core.frameRequested === true && n < limit) {
    core.update();
    n++;
  }
  return n;
}

test('a glyph the atlas lacks is drawn once, at the design size, and found from then on', () => {
  const { core, font, stack } = setup();
  const before = layoutText(props('a'), font, 'optical');
  const layout = layoutText(props('a\u6771a'), font, 'optical');
  assert.equal(layout.glyphCount, 3);
  assert.equal(layout.pending, false);
  // Drawn at the atlas's 42 px, in the family.
  assert.deepEqual(stack.drawn, [
    { text: '\u6771', px: 42, family: 'sans-serif', weight: 400 },
  ]);
  assert.equal(core.glyphs.rasterized, 1);
  // Its advance is the text stack's: 20 + 30 + 20.
  assert.equal(layout.width, 70);
  const measured = stack.measured.length;
  // Laid out again, and measured: it is neither drawn nor measured again.
  core.glyphs.refill();
  layoutText(props('\u6771\u6771 a', { fontSize: 20 }), font, 'optical');
  assert.equal(measureText('\u6771', font, 0), 30);
  assert.equal(core.glyphs.rasterized, 1);
  assert.equal(stack.measured.length, measured);
  // The glyphs' textures: the atlas's 0, together, then the glyph page; a
  // text in the atlas alone carries no array.
  const page = core.glyphs.pages[0].rec;
  assert.deepEqual([...layout.textures], [0, 0, page]);
  assert.equal(before.textures, null);
  assert.equal(layoutText(props('aa a'), font, 'optical').textures, null);
});

test('measuring draws nothing, and measures one ideograph and one Hangul syllable for all', () => {
  const { core, font, stack } = setup();
  assert.equal(measureText(cjk(40, 0x5000) + '\uac01\uac02\u{20bb7}', font, 0), 43 * 30);
  assert.deepEqual(stack.measured.map((m) => m.text), [' ', '\u4e00', '\uac00']);
  assert.equal(measureText('\u041c\u0438', font, 0), 60);
  assert.equal(stack.measured.length, 5);
  assert.equal(stack.drawn.length, 0);
  assert.equal(core.glyphs.pages.length, 0);
});

test('the glyph is an SDF on a page: padded, placed by its ink box, the edge at 128', () => {
  const { core, font } = setup({ size: 24 });
  const layout = layoutText(props('\u6771'), font, 'optical');
  const pageSize = GLYPH_PAGE_SIZE;
  const store = core.textures;
  const page = core.glyphs.pages[0];
  assert.equal(store.kind[page.rec], KIND_PAGE);
  assert.equal(store.bytes[page.rec], pageSize * pageSize, 'one channel, counted by its bytes');
  assert.equal(page.bytes.length, pageSize * pageSize);
  // Quad: the ink box (24) padded by half the range (2) a side, as the
  // atlas's cells are.
  const f = layout.f32;
  assert.equal(f[2], 28);
  assert.equal(f[3], 28);
  // x: the raster's left (1) less the pad; y: the baseline less 32 less the pad.
  assert.equal(f[0], 1 - 2);
  const baseline = f[1] - (-32 - 2);
  const empty = layoutText(props('a'), font, 'optical');
  // 'a' sits 10 below the line top, which is `base` (40) above its baseline.
  assert.ok(Math.abs(empty.f32[1] - (baseline - 40 + 10)) < 1e-4);
  // The UVs name the slot on the page; its pixels: outside at the cell's
  // edge, 128 on the ink's edge (between the last pixel out, column 1, and
  // the first in: the coverage here has no partly covered pixel), 255 well
  // inside.
  const x = Math.round(f[4] * pageSize);
  const y = Math.round(f[5] * pageSize);
  assert.equal(Math.round(f[6] * pageSize) - x, 28);
  const at = (cx, cy) => page.bytes[(y + cy) * pageSize + x + cx];
  assert.ok(at(0, 0) < 64, `corner ${at(0, 0)}`);
  assert.equal(at(14, 14), 255);
  assert.equal((at(1, 14) + at(2, 14)) / 2, 128);
});

test('at most the per-frame budget is drawn in a frame; the rest is blank, its room kept', () => {
  const { core, font } = setup();
  const glyphs = core.glyphs;
  const lay = () => layoutText(props(cjk(40), { maxWidth: 300 }), font, 'optical');
  let layout = lay();
  assert.equal(glyphs.rasterized, 16);
  assert.equal(layout.pending, true);
  assert.equal(layout.glyphCount, 16);
  // Four lines of ten: the geometry the complete layout will have.
  const { width, height } = layout;
  assert.equal(width, 300);
  // The same frame: nothing more.
  lay();
  assert.equal(glyphs.rasterized, 16);
  glyphs.refill();
  lay();
  assert.equal(glyphs.rasterized, 32);
  glyphs.refill();
  layout = lay();
  assert.equal(glyphs.rasterized, 40);
  assert.equal(layout.pending, false);
  assert.equal(layout.glyphCount, 40);
  assert.deepEqual([layout.width, layout.height], [width, height]);
});

test('the time budget: the first glyph of a frame always, the next only within 3 ms', () => {
  const { core, font } = setup({ cost: 2 });
  const layout = layoutText(props(cjk(10)), font, 'optical');
  // 0 ms: drawn (2 ms); 2 ms: drawn (4 ms); 4 ms: past 3, waits.
  assert.equal(core.glyphs.rasterized, 2);
  assert.equal(layout.pending, true);
});

test('pages fill and a larger one is made; a glyph larger than a page is not drawn', () => {
  const { core, font } = setup({ size: 200 });
  core.glyphs.perFrame = 1000;
  // 204 x 204 cells: 25 on the first page, 100 on the second.
  layoutText(props(cjk(25)), font, 'optical');
  assert.deepEqual(core.glyphs.pages.map((p) => p.size), [GLYPH_PAGE_SIZE]);
  layoutText(props(cjk(125)), font, 'optical');
  assert.deepEqual(core.glyphs.pages.map((p) => p.size), [GLYPH_PAGE_SIZE, GLYPH_PAGE_SIZE * 2]);
  const big = setup({ size: GLYPH_PAGE_SIZE });
  big.core.glyphs.perFrame = 100;
  const layout = layoutText(props('a\u6771'), big.font, 'optical');
  assert.equal(big.core.glyphs.pages.length, 0);
  // Production build: the fallback is the space, an advance and no quad.
  assert.equal(layout.glyphCount, 1);
  assert.equal(layout.pending, false);
});

test('a text draws one op per texture, however its scripts mix and whichever pages its characters are on', async () => {
  const { core } = await loaded({ size: 40 });
  // Headless the atlas never arrives: say it is up, so the text draws.
  const font = core.fonts.get('Test');
  font.ready = true;
  const glyphs = core.glyphs;
  glyphs.perFrame = Infinity;
  // A CJK app's session: it has met a thousand characters.
  core.measureText({ text: cjk(1000), fontFamily: 'Test', fontSize: 20 });
  assert.equal(glyphs.pages.length, 2);
  // 40 titles, their characters spread over all of them, latin between.
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 0x7fffffff) % n;
  for (let i = 0; i < 40; i++) {
    let text = '';
    for (let k = 0; k < 8; k++) {
      text += String.fromCharCode(0x4e00 + random(1000)) + (k % 3 === 0 ? 'a' : '');
    }
    core.createTextNode({
      text,
      fontFamily: 'Test',
      fontSize: 20,
      x: (i % 8) * 220,
      y: Math.floor(i / 8) * 60,
      parent: core.root,
    });
  }
  settle(core);
  const { ops, nodes } = core;
  let glyphCount = 0;
  const perNode = new Map();
  for (let i = 0; i < ops.length; i++) {
    glyphCount += ops.count[i];
    perNode.set(ops.node[i], (perNode.get(ops.node[i]) ?? 0) + 1);
  }
  assert.equal(glyphCount, 40 * 11);
  // The atlas and the two pages, for each title at most.
  assert.ok(Math.max(...perNode.values()) <= 3);
  // Grouped, a glyph keeps its own place: x rises within each texture.
  for (const state of nodes.texts) {
    if (!state) continue;
    const { textures, f32, glyphCount: n } = state.layout;
    for (let i = 1; i < n; i++) {
      if (textures[i] === textures[i - 1]) assert.ok(f32[i * 8] > f32[(i - 1) * 8]);
    }
    const xs = Array.from({ length: n }, (_, i) => f32[i * 8]).sort((a, b) => a - b);
    assert.equal(new Set(xs).size, n);
  }
});

test('a stream that fills in the middle of a mixed text keeps each glyph on its texture and in its place', async () => {
  const { core } = await loaded({}, data, { quadBufferSize: 16 });
  const font = core.fonts.get('Test');
  font.ready = true;
  core.glyphs.perFrame = Infinity;
  const seen = [];
  const read = (stream, ops) => {
    for (let i = 0; i < ops.length; i++) {
      for (let q = 0; q < ops.count[i]; q++) {
        seen.push([ops.texture[i], Math.round(stream.f32[(ops.start[i] + q) * 24])]);
      }
    }
  };
  core.onFlush = read;
  // 'a' (20 px) and an ideograph (30 px), twenty times.
  const text = [...cjk(20)].map((c) => 'a' + c).join('');
  core.createTextNode({ text, fontFamily: 'Test', fontSize: 42, parent: core.root });
  core.update();
  read(core.stream, core.ops);
  assert.equal(core.flushes, 2);
  const page = core.glyphs.pages[0].rec;
  const at = (texture, x) => Array.from({ length: 20 }, (_, i) => [texture, i * 50 + x]);
  // The ideograph's quad: past the 'a', its left (1) less the pad (2).
  assert.deepEqual(seen, [...at(font.rec, 0), ...at(page, 19)]);
});

test('a text rewritten every frame while its glyphs wait is listed once, and settles', async () => {
  const { core } = await loaded();
  const node = core.createTextNode({ text: cjk(40), fontFamily: 'Test', fontSize: 42, parent: core.root });
  for (let i = 0; i < 10; i++) {
    core.update();
    node.text = cjk(40, 0x5000 + i * 40);
    assert.ok(core.textNodes.glyphWaits.length <= 1);
  }
  assert.equal(settle(core), 3);
  assert.equal(core.nodes.texts[node.id].layout.glyphCount, 40);
  assert.equal(core.textNodes.glyphWaits.length, 0);
});

test('a page goes to the GPU as one channel, in rows of whole 4-byte words', () => {
  const { core, font } = setup({ size: 25 });
  const calls = [];
  core.glyphs.sink = {
    createGlyphPage: (id, size) => calls.push(['page', id, size]),
    uploadGlyph: (id, x, y, texels, w, h) => calls.push(['glyph', id, x, y, texels, w, h]),
  };
  layoutText(props(cjk(2)), font, 'optical');
  const [page] = core.glyphs.pages;
  assert.deepEqual(calls[0], ['page', page.rec, GLYPH_PAGE_SIZE]);
  assert.equal(calls.length, 3);
  for (const [, id, x, y, texels, w, h] of calls.slice(1)) {
    assert.equal(id, page.rec);
    // 25 and the pad on both sides, 29, in rows of 32.
    assert.deepEqual([w, h, texels.length], [32, 29, 32 * 29]);
    // The bytes kept for a re-upload are what was uploaded.
    for (let row = 0; row < h; row++) {
      const at = (y + row) * page.size + x;
      assert.deepEqual(page.bytes.subarray(at, at + w), texels.subarray(row * w, (row + 1) * w));
    }
  }
});

test('a glyph the platform cannot draw (a colour emoji) is blank, keeps its room and is not asked for again', () => {
  const { core, font, stack } = setup({ colour: ['\u{1f600}'] });
  for (let i = 0; i < 3; i++) {
    core.glyphs.refill();
    const layout = layoutText(props('a\u{1f600}a'), font, 'optical');
    assert.equal(layout.glyphCount, 2);
    assert.equal(layout.pending, false);
    assert.equal(layout.width, 20 + 30 + 20);
  }
  assert.equal(stack.drawn.length, 1);
});

test('characters it cannot draw, in a font without a fallback glyph, do not keep frames coming', async () => {
  // An atlas without a space (an icon or digit font): font.fallback is null.
  const emoji = Array.from({ length: 20 }, (_, i) => String.fromCodePoint(0x1f600 + i));
  const { core } = await loaded({ colour: emoji }, { ...data, chars: [glyph(97, 16)] });
  core.createTextNode({ text: emoji.join(''), fontFamily: 'Test', fontSize: 42, parent: core.root });
  // 16 asked for in the first frame, 4 in the second.
  assert.equal(settle(core), 2);
  assert.equal(core.glyphs.rasterized, 20);
});

test('half a surrogate pair is not drawn, and no line cut makes one', () => {
  const { font, stack } = setup();
  layoutText(props('a\ud842a\udfb7'), font, 'optical');
  assert.equal(stack.drawn.length, 0);
  const text = '\u{20bb7}'.repeat(6);
  for (const wordBreak of ['normal', 'break-word', 'break-all']) {
    // Room for two characters (30 px each) and a half.
    const wrapped = layoutText(props(text, { wordBreak, maxWidth: 75 }), font, 'optical');
    assert.equal(wrapped.glyphCount, 6, wordBreak);
    assert.equal(wrapped.width, 60, wordBreak);
    // Cut to one line with an 'a' (20 px) as the suffix: a character and it.
    const cut = layoutText(
      props(text, { wordBreak, maxWidth: 75, maxLines: 1, overflowSuffix: 'a' }),
      font,
      'optical',
    );
    assert.equal(cut.glyphCount, 2, wordBreak);
    assert.equal(cut.width, 50, wordBreak);
  }
  // No room for one, and no suffix: its first character, whole.
  const none = layoutText(props(text, { wordBreak: 'break-word', maxWidth: 10 }), font, 'optical');
  assert.equal(none.glyphCount, 1);
  assert.deepEqual(stack.drawn.map((d) => d.text), ['\u{20bb7}']);
});

test('a waiting text has its size and tells `loaded` once, is cached when complete, and then asks for nothing', async () => {
  const { core } = await loaded();
  const node = core.createTextNode({
    text: cjk(20, 0x5000),
    fontFamily: 'Test',
    fontSize: 42,
    parent: core.root,
  });
  const sizes = [];
  node.on('loaded', (_, e) => sizes.push(e.dimensions.w));
  const state = () => core.nodes.texts[node.id];
  core.update();
  assert.equal(core.glyphs.rasterized, 16);
  assert.equal(state().layout.pending, true);
  assert.equal(state().layout.glyphCount, 16);
  assert.equal(node.w, 20 * 30, 'its final width at once');
  assert.equal(core.textNodes.cache.size, 0, 'a pending layout is not cached');
  assert.equal(core.frameRequested, true, 'it asks for the next frame');
  core.update();
  assert.equal(core.glyphs.rasterized, 20);
  assert.equal(state().layout.pending, false);
  assert.equal(state().layout.glyphCount, 20);
  assert.equal(core.textNodes.cache.size, 1);
  assert.equal(node.w, 20 * 30);
  assert.deepEqual(sizes, [20 * 30]);
  assert.equal(core.frameRequested, false, 'complete: nothing is asked for');
  // Another node with the same text lays out from the cache.
  core.createTextNode({ text: cjk(20, 0x5000), fontFamily: 'Test', fontSize: 42, parent: core.root });
  core.update();
  assert.equal(core.glyphs.rasterized, 20);
  assert.equal(core.frameRequested, false);
});

test('measureText gives the final size of text whose glyphs are not drawn, and shares the frame budget', async () => {
  const { core } = await loaded();
  // An app measuring ahead (RichText) between frames.
  assert.equal(core.measureText({ text: cjk(40), fontFamily: 'Test', fontSize: 42 }).w, 40 * 30);
  assert.equal(core.glyphs.rasterized, 16);
  core.createTextNode({ text: cjk(40), fontFamily: 'Test', fontSize: 42, parent: core.root });
  core.update();
  assert.equal(core.glyphs.rasterized, 16, 'the frame that follows draws no more');
  assert.equal(settle(core), 2);
  assert.equal(core.glyphs.rasterized, 40);
});

test('many waiting texts: a frame lays out no more of them than it can draw glyphs for, first come first drawn', async () => {
  const { core } = await loaded();
  // 60 titles of 8 characters, all distinct.
  const nodes = Array.from({ length: 60 }, (_, i) =>
    core.createTextNode({
      text: cjk(8, 0x5000 + i * 8),
      fontFamily: 'Test',
      fontSize: 42,
      parent: core.root,
      y: i * 10,
    }),
  );
  const complete = () => nodes.map((n) => core.nodes.texts[n.id].layout?.pending === false);
  core.update();
  let laid = 0;
  const cached = core.textNodes.cached;
  core.textNodes.cached = function (...args) {
    laid++;
    return cached.apply(this, args);
  };
  let frames = 1;
  while (core.frameRequested === true && frames < 100) {
    laid = 0;
    core.update();
    frames++;
    assert.ok(laid <= core.glyphs.perFrame, `${laid} layouts in frame ${frames}`);
    // Two titles a frame, from the first on.
    assert.equal(complete().lastIndexOf(true), complete().indexOf(false) === -1 ? 59 : complete().indexOf(false) - 1);
  }
  assert.equal(frames, 480 / 16);
  assert.ok(complete().every(Boolean));
});

test('a waiting text that is destroyed or hidden asks for no more frames; shown again, it finishes', async () => {
  const { core } = await loaded();
  const node = core.createTextNode({ text: cjk(20), fontFamily: 'Test', parent: core.root });
  core.update();
  assert.equal(core.frameRequested, true);
  node.destroy();
  settle(core);
  assert.equal(core.glyphs.rasterized, 16);
  const panel = core.createNode({ parent: core.root, w: 100, h: 100 });
  const hidden = core.createTextNode({ text: cjk(20, 0x6000), fontFamily: 'Test', parent: panel });
  core.update();
  panel.alpha = 0;
  assert.ok(settle(core) <= 2);
  assert.equal(core.glyphs.rasterized, 32);
  panel.alpha = 1;
  assert.ok(settle(core) <= 2);
  assert.equal(core.glyphs.rasterized, 36);
  assert.equal(core.nodes.texts[hidden.id].layout.pending, false);
});

test('with the base Platform: no text stack, the glyph is the blank fallback, textFallback is false', () => {
  class Bare extends Platform {
    now() {
      return 0;
    }
  }
  const platform = new Bare();
  assert.equal(platform.measureGlyph('\u6771', 42, 'sans-serif', 400), null);
  assert.equal(platform.rasterizeGlyph('\u6771', 42, 'sans-serif', 400), null);
  // Headless, and with the base platform.
  for (const given of [null, platform]) {
    const core = new RendererCore({ appWidth: 1920, appHeight: 1080 });
    core.glyphs.platform = given;
    assert.equal(core.capabilities.textFallback, false);
    const font = parseSdfFont('Test', structuredClone(data), undefined);
    font.glyphSource = core.glyphs;
    const layout = layoutText(props('a\u6771a'), font, 'optical');
    assert.equal(layout.glyphCount, 2);
    assert.equal(layout.textures, null);
    assert.equal(layout.pending, false);
    // As before: the space (a production build's fallback) and its advance.
    assert.equal(layout.width, 60);
    assert.equal(core.glyphs.pages.length, 0);
  }
});

test('a bold face draws its fallback glyphs bold', () => {
  const { core, stack } = setup();
  const bold = parseSdfFont('Test700', structuredClone(data), undefined);
  bold.glyphSource = core.glyphs;
  layoutText(props('\u6771'), bold, 'optical');
  assert.equal(stack.measured.at(-1).weight, 700);
  assert.equal(stack.drawn.at(-1).weight, 700);
});
