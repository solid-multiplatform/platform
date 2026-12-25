/**
 * Characters outside the MSDF atlas draw from a system font: the renderer
 * takes the advance of each one the font lacks when it measures the text,
 * rasterizes it once, at the atlas's design size, into a single-channel SDF
 * (glyphSdf.ts) on a glyph page, and draws it with the same SDF program as
 * the atlas's glyphs (GlyphFallback.ts). Before,
 * Greek, Cyrillic and CJK took the fallback glyph, a space in production: an
 * advance, no quad, no ink, while Canvas, DOM and Roku drew them.
 *
 * Runs in Vitest browser mode against the real WebGL renderer and reads the
 * frame's pixels (`preserveDrawingBuffer` keeps the drawing buffer).
 */
import * as v from 'vitest';
import type { SceneTextNode } from '@solid-multiplatform/renderer/contracts';

// Before the renderer exists: keep the drawing buffer so pixels can be read.
const getContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (
  this: HTMLCanvasElement,
  type: string,
  attributes?: Record<string, unknown>,
) {
  return getContext.call(
    this,
    type,
    type.startsWith('webgl')
      ? { ...attributes, preserveDrawingBuffer: true }
      : attributes,
  );
} as typeof getContext;

// Every animation frame anyone on the page asks for.
let requested = 0;
const raf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (callback) => {
  requested++;
  return raf(callback);
};

const { render, renderer, settle, frameCount } = await import('./setup.js');
type ElementNode = import('@solid-multiplatform/platform').ElementNode;

/** The renderer internals these tests read. */
interface Internals {
  nodes: {
    texts: ({
      layout: {
        width: number;
        glyphCount: number;
        textures: Int32Array | null;
        pending: boolean;
      } | null;
      font: { rec: number } | null;
    } | null)[];
  };
  ops: {
    length: number;
    texture: Int32Array;
    node: Int32Array;
    count: Int32Array;
  };
  glyphs: {
    rasterized: number;
    perFrame: number;
    timeBudget: number;
    pages: { rec: number }[];
  };
}
const internals = renderer as unknown as Internals;

const TEXT = '\u03a9\u03bc\u03ad\u03b3\u03b1 \u041c\u0438\u0440 \u6771\u4eac';
const SIZE = 48;

const idOf = (node: ElementNode) => (node.lng as unknown as { id: number }).id;

/** The glyph quads text node `node` laid out (its layout's glyph count). */
function glyphQuads(node: ElementNode): number {
  return internals.nodes.texts[idOf(node)]!.layout!.glyphCount;
}

/**
 * Whether each non-space character of `node`'s first line has ink in its
 * box: from its advance's start to its end (one scene pixel in from each,
 * so a neighbour's side bearing does not count), over the line's height.
 * The band is read from the canvas in one readPixels call.
 */
function inkPerCharacter(node: ElementNode): Record<string, boolean> {
  const geometry = (node.lng as unknown as SceneTextNode).getTextGeometry();
  const line = geometry!.lines[0]!;
  const canvas = renderer.canvas as HTMLCanvasElement;
  const gl = (canvas.getContext('webgl2') ??
    canvas.getContext('webgl')) as WebGLRenderingContext;
  const scale = canvas.width / renderer.settings.appWidth;
  const left = Math.floor((node.x + line.x) * scale);
  const right = Math.ceil((node.x + line.x + line.width) * scale);
  const top = Math.floor((node.y + line.y) * scale);
  const bottom = Math.ceil((node.y + line.y + line.height) * scale);
  const width = right - left;
  const height = bottom - top;
  const pixels = new Uint8Array(width * height * 4);
  // GL rows count from the bottom of the canvas.
  gl.readPixels(
    left,
    canvas.height - bottom,
    width,
    height,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    pixels,
  );
  const ink: Record<string, boolean> = {};
  for (let i = 0; i < line.text.length; i++) {
    const char = line.text[i]!;
    if (char === ' ') continue;
    const x0 = Math.ceil((node.x + line.x + line.charX[i]! + 1) * scale) - left;
    const x1 =
      Math.floor((node.x + line.x + line.charX[i + 1]! - 1) * scale) - left;
    let found = false;
    for (let y = 0; y < height && !found; y++) {
      for (let x = x0; x < x1; x++) {
        if (pixels[(y * width + x) * 4]! > 96) {
          found = true;
          break;
        }
      }
    }
    ink[char] = found;
  }
  return ink;
}

/** The bounds, in scene pixels, of the ink (half covered or more) in a box of the scene. */
function inkBox(x: number, y: number, w: number, h: number) {
  const canvas = renderer.canvas as HTMLCanvasElement;
  const gl = (canvas.getContext('webgl2') ??
    canvas.getContext('webgl')) as WebGLRenderingContext;
  const scale = canvas.width / renderer.settings.appWidth;
  const left = Math.floor(x * scale);
  const top = Math.floor(y * scale);
  const width = Math.ceil(w * scale);
  const height = Math.ceil(h * scale);
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(
    left,
    canvas.height - top - height,
    width,
    height,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    pixels,
  );
  const box = { left: Infinity, top: Infinity, right: -1, bottom: -1 };
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      if (pixels[(row * width + col) * 4]! < 128) continue;
      // GL rows count from the bottom.
      const line = top + height - 1 - row;
      box.left = Math.min(box.left, (left + col) / scale);
      box.right = Math.max(box.right, (left + col + 1) / scale);
      box.top = Math.min(box.top, line / scale);
      box.bottom = Math.max(box.bottom, (line + 1) / scale);
    }
  }
  return box;
}

/** The textures of the ops text node `node` drew last frame, in order, each with its glyph count. */
function opRuns(node: ElementNode): [number, number][] {
  const ops = internals.ops;
  const id = idOf(node);
  const runs: [number, number][] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops.node[i] === id) runs.push([ops.texture[i]!, ops.count[i]!]);
  }
  return runs;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

v.test('capabilities.textFallback is true on the web platform', () => {
  v.expect(renderer.capabilities.textFallback).toBe(true);
});

v.test(
  `'${TEXT}' draws every Greek, Cyrillic and CJK character, rasterized once`,
  { timeout: 60000 },
  async () => {
    let label!: ElementNode;
    const before = internals.glyphs.rasterized;
    const dispose = render(() => (
      <view width={1920} height={1080} color={0x000000ff}>
        <text ref={label} x={40} y={40} fontSize={SIZE} color={0xffffffff}>
          {TEXT}
        </text>
      </view>
    ));
    try {
      await settle();
      const chars = [...TEXT.replace(/ /g, '')];
      v.expect(glyphQuads(label)).toBe(chars.length);
      v.expect(inkPerCharacter(label)).toEqual(
        Object.fromEntries(chars.map((char) => [char, true])),
      );
      // Each distinct character once (none of them is in Lato's atlas).
      const distinct = new Set(chars).size;
      v.expect(internals.glyphs.rasterized - before).toBe(distinct);
    } finally {
      dispose();
    }
    // The same text at another size lays out again (a new cache key) from
    // the glyph pages: nothing is rasterized again.
    const after = internals.glyphs.rasterized;
    let again!: ElementNode;
    const dispose2 = render(() => (
      <view width={1920} height={1080} color={0x000000ff}>
        <text
          ref={again}
          x={40}
          y={200}
          fontSize={SIZE + 12}
          color={0xffffffff}
        >
          {TEXT}
        </text>
      </view>
    ));
    try {
      await settle();
      v.expect(glyphQuads(again)).toBe([...TEXT.replace(/ /g, '')].length);
      v.expect(internals.glyphs.rasterized).toBe(after);
      // Settled, nothing is scheduled: no frame asked for, none drawn.
      const frames = requested;
      const drawn = frameCount();
      await sleep(150);
      v.expect(requested - frames).toBe(0);
      v.expect(frameCount() - drawn).toBe(0);
    } finally {
      dispose2();
    }
  },
);

v.test(
  'a fallback glyph is drawn where, and as large as, the system draws it',
  { timeout: 60000 },
  async () => {
    // The atlas's design size: a scene pixel is a design unit.
    const size = 42;
    const char = '\u041c';
    const x = 200;
    const y = 200;
    let label!: ElementNode;
    const dispose = render(() => (
      <view width={1920} height={1080} color={0x000000ff}>
        <text ref={label} x={x} y={y} fontSize={size} color={0xffffffff}>
          {char + 'E'}
        </text>
      </view>
    ));
    try {
      await settle();
      const line = (label.lng as unknown as SceneTextNode).getTextGeometry()!
        .lines[0]!;
      const drawn = inkBox(x, y + line.y, line.charX[1]!, line.height);
      const raster = renderer.platform.rasterizeGlyph(
        char,
        size,
        'sans-serif',
        400,
      )!;
      const baseline = y + line.baseline;
      const expected = {
        left: x + raster.left,
        top: baseline + raster.top,
        right: x + raster.left + raster.width,
        bottom: baseline + raster.top + raster.height,
      };
      for (const side of ['left', 'top', 'right', 'bottom'] as const) {
        v.expect(
          Math.abs(drawn[side] - expected[side]),
          `${side}: drawn ${drawn[side]}, fillText ${expected[side]}`,
        ).toBeLessThanOrEqual(1.5);
      }
      // And its advance is the system's.
      v.expect(line.charX[1]!).toBeCloseTo(
        renderer.platform.measureGlyph(char, size, 'sans-serif', 400)!,
        3,
      );
    } finally {
      dispose();
    }
  },
);

v.test(
  'mixed scripts: the Latin glyphs stay on the atlas, one op for it and one for the glyph page however they alternate',
  { timeout: 60000 },
  async () => {
    let label!: ElementNode;
    const dispose = render(() => (
      <view width={1920} height={1080} color={0x000000ff}>
        <text ref={label} x={40} y={40} fontSize={SIZE} color={0xffffffff}>
          {'To\u6771kyo \u4eac \u6771'}
        </text>
      </view>
    ));
    try {
      await settle();
      const state = internals.nodes.texts[idOf(label)]!;
      const atlas = state.font!.rec;
      const runs = opRuns(label);
      v.expect(runs.length).toBe(2);
      v.expect(runs[0]).toEqual([atlas, 5]);
      v.expect(runs[1]![0]).not.toBe(atlas);
      v.expect(runs[1]![1]).toBe(3);
      v.expect(Object.values(inkPerCharacter(label))).not.toContain(false);
    } finally {
      dispose();
    }
  },
);

v.test(
  'when a page is full the next draws too, and titles on one page merge into one op',
  { timeout: 60000 },
  async () => {
    const glyphs = internals.glyphs;
    const { perFrame, timeBudget } = glyphs;
    glyphs.perFrame = Infinity;
    glyphs.timeBudget = Infinity;
    // More ideographs than the first page has room for, then twelve titles
    // of the last ones.
    let filler = '';
    for (let i = 0; i < 700; i++) filler += String.fromCharCode(0x6000 + i);
    const labels: ElementNode[] = [];
    let dispose = render(() => (
      <view width={1920} height={1080} color={0x000000ff}>
        <text fontSize={20} maxWidth={1900} color={0xffffffff}>
          {filler}
        </text>
      </view>
    ));
    try {
      await settle();
      dispose();
      v.expect(glyphs.pages.length).toBe(2);
      dispose = render(() => (
        <view width={1920} height={1080} color={0x000000ff}>
          {Array.from({ length: 12 }, (_, i) => (
            <text
              ref={labels[i]}
              x={40 + (i % 4) * 300}
              y={40 + Math.floor(i / 4) * 80}
              fontSize={28}
              color={0xffffffff}
            >
              {filler.slice(640 + i * 5, 645 + i * 5)}
            </text>
          ))}
        </view>
      ));
      await settle();
      for (const label of labels) {
        v.expect(Object.values(inkPerCharacter(label))).toEqual(
          Array(5).fill(true),
        );
      }
      const { ops } = internals;
      const titles = new Set(labels.map(idOf));
      const onPage: number[] = [];
      for (let i = 0; i < ops.length; i++) {
        if (titles.has(ops.node[i]!)) {
          v.expect(ops.texture[i]).toBe(glyphs.pages[1]!.rec);
          onPage.push(ops.count[i]!);
        }
      }
      v.expect(onPage).toEqual([60]);
    } finally {
      glyphs.perFrame = perFrame;
      glyphs.timeBudget = timeBudget;
      dispose();
    }
  },
);

v.test(
  'a text of 300 distinct CJK characters rasterizes at most the per-frame budget each frame, then settles',
  { timeout: 60000 },
  async () => {
    const glyphs = internals.glyphs;
    // The count alone decides here: the 3 ms cap would make the number of
    // frames depend on the machine's load.
    const timeBudget = glyphs.timeBudget;
    glyphs.timeBudget = Infinity;
    const budget = glyphs.perFrame;
    let text = '';
    for (let i = 0; i < 300; i++) text += String.fromCharCode(0x5000 + i);
    // Per frame, read at the start of the next: the glyphs it drew, the
    // text's width, and whether its layout was complete after it.
    const frames: { drawn: number; width: number; complete: boolean }[] = [];
    let last = glyphs.rasterized;
    let label: ElementNode | undefined;
    const onTick = () => {
      const layout =
        label === undefined ? null : internals.nodes.texts[idOf(label)]?.layout;
      frames.push({
        drawn: glyphs.rasterized - last,
        width: layout?.width ?? 0,
        complete:
          layout != null && layout.glyphCount === 300 && !layout.pending,
      });
      last = glyphs.rasterized;
    };
    const start = glyphs.rasterized;
    renderer.on('frameTick', onTick);
    const dispose = render(() => (
      <view width={1920} height={1080} color={0x000000ff}>
        <text
          ref={label}
          x={0}
          y={0}
          fontSize={20}
          maxWidth={1900}
          color={0xffffffff}
        >
          {text}
        </text>
      </view>
    ));
    try {
      await settle();
      onTick();
      v.expect(glyphs.rasterized - start).toBe(300);
      v.expect(Math.max(...frames.map((f) => f.drawn))).toBeLessThanOrEqual(
        budget,
      );
      // From the first frame that drew a glyph to the one the text was
      // complete after.
      const first = frames.findIndex((f) => f.drawn > 0);
      const done = frames.findIndex((f) => f.complete);
      v.expect(first).toBeGreaterThanOrEqual(0);
      v.expect(done - first + 1).toBeLessThanOrEqual(
        Math.ceil(300 / budget) + 2,
      );
      v.expect(glyphQuads(label!)).toBe(300);
      // Its size is the final one from its first layout: nothing moves as
      // the glyphs come in.
      v.expect(new Set(frames.slice(first).map((f) => f.width)).size).toBe(1);
      const asked = requested;
      await sleep(150);
      v.expect(requested - asked).toBe(0);
    } finally {
      renderer.off('frameTick', onTick);
      glyphs.timeBudget = timeBudget;
      dispose();
    }
  },
);

/** Whether this browser draws U+1F600 in colour (a colour emoji font is installed). */
function colourEmoji(): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.font = '48px sans-serif';
  ctx.fillText('\u{1f600}', 4, 52);
  const data = ctx.getImageData(0, 0, 64, 64).data;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! > 0 && (data[i]! | data[i + 1]! | data[i + 2]!) !== 0) {
      return true;
    }
  }
  return false;
}

v.test.skipIf(!colourEmoji())(
  'a colour emoji is not made an SDF silhouette: it is blank and keeps its room',
  { timeout: 60000 },
  async () => {
    v.expect(
      renderer.platform.rasterizeGlyph('\u{1f600}', 42, 'sans-serif', 400),
    ).toBe(null);
    let label!: ElementNode;
    const dispose = render(() => (
      <view width={1920} height={1080} color={0x000000ff}>
        <text ref={label} x={40} y={40} fontSize={SIZE} color={0xffffffff}>
          {'a\u{1f600}a'}
        </text>
      </view>
    ));
    try {
      await settle();
      // The two a's alone.
      v.expect(glyphQuads(label)).toBe(2);
      v.expect(internals.nodes.texts[idOf(label)]!.layout!.pending).toBe(false);
    } finally {
      dispose();
    }
  },
);
