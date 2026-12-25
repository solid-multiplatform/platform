/**
 * Every glyph of the shipped MSDF atlases draws as the font draws it: the
 * WebGL renderer's SDF text, glyph by glyph, against the browser's own
 * rasterization of the TTF the atlas was made from (FontFace, canvas
 * fillText at the same pen and baseline), at 24, 42 (the atlases' size)
 * and 84 px. Per glyph, the two ink masks (coverage at or above one half)
 * have ink boxes a few pixels apart at most and overlap; over a font, the
 * glyphs scripts/sdf-atlas.mjs added (single-channel SDF) overlap the TTF's
 * as well as the glyphs msdf-bmfont made (MSDF) do. A wrong offset, scale
 * or cell in an added glyph fails here, where text-coverage's ink-anywhere
 * check would pass.
 *
 * Each glyph sits between two no-break spaces: alone, a glyph whose ink
 * overhangs its advance ('j', 'ï') is clipped to the text's box by the ink
 * rule (TextNodes.place), which is not what this compares.
 */
import * as v from 'vitest';
import { loadFonts } from '@solid-multiplatform/platform';
import type { SceneTextNode } from '@solid-multiplatform/renderer/contracts';
import latoJson from './fonts/Lato-Regular.msdf.json';
import robotoJson from '../../bench/public/fonts/Roboto-Regular.msdf.json';
import robotoData from '../../bench/public/fonts/Roboto-Regular.msdf.json?url';
import robotoAtlas from '../../bench/public/fonts/Roboto-Regular.msdf.png?url';
import boldJson from '../../bench/public/fonts/Roboto-Bold.msdf.json';
import boldData from '../../bench/public/fonts/Roboto-Bold.msdf.json?url';
import boldAtlas from '../../bench/public/fonts/Roboto-Bold.msdf.png?url';
import latoTtf from '../../cli/templates/roku/fonts/Lato-Regular.ttf?url';
import robotoTtf from '../roku-device/fonts/Roboto-Regular.ttf?url';
import boldTtf from '../roku-device/fonts/Roboto-Bold.ttf?url';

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

const { render, renderer, settle, FONT_FAMILY } = await import('./setup.js');
type ElementNode = import('@solid-multiplatform/platform').ElementNode;

await loadFonts([
  {
    type: 'msdf',
    fontFamily: 'RefRoboto',
    atlasDataUrl: robotoData,
    atlasUrl: robotoAtlas,
  },
  {
    type: 'msdf',
    fontFamily: 'RefRobotoBold',
    atlasDataUrl: boldData,
    atlasUrl: boldAtlas,
  },
]);

interface Atlas {
  info: { size: number };
  chars: { id: number; width: number; height: number }[];
}

/** Each atlas, its TTF, and how many glyphs msdf-bmfont made (the rest were added). */
const FONTS = [
  { family: FONT_FAMILY, atlas: latoJson as Atlas, ttf: latoTtf, made: 123 },
  { family: 'RefRoboto', atlas: robotoJson as Atlas, ttf: robotoTtf, made: 98 },
  {
    family: 'RefRobotoBold',
    atlas: boldJson as Atlas,
    ttf: boldTtf,
    made: 98,
  },
];

const NBSP = '\u00a0';

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The ink box of `mask` (`side` square, 1 where inked), null when empty. */
function inkBox(mask: Uint8Array, side: number): Box | null {
  let left = side;
  let top = side;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      if (mask[y * side + x] === 1) {
        left = Math.min(left, x);
        right = Math.max(right, x + 1);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y + 1);
      }
    }
  }
  return right < 0 ? null : { left, top, right, bottom };
}

interface Result {
  char: string;
  added: boolean;
  /** The largest difference of the two ink boxes' sides, device pixels. */
  edge: number;
  /** The masks' intersection over their union. */
  iou: number;
}

/** `chars` at `size` in `family`, each against `face`'s rasterization. */
async function compareBatch(
  family: string,
  face: string,
  size: number,
  cell: number,
  columns: number,
  chars: { char: string; added: boolean }[],
): Promise<Result[]> {
  const labels: ElementNode[] = [];
  const dispose = render(() => (
    <view width={1920} height={1080} color={0x000000ff}>
      {chars.map((c, i) => (
        <text
          ref={(el: ElementNode) => (labels[i] = el)}
          x={(i % columns) * cell}
          y={Math.floor(i / columns) * cell + cell / 8}
          fontFamily={family}
          fontSize={size}
          color={0xffffffff}
        >
          {NBSP + c.char + NBSP}
        </text>
      ))}
    </view>
  ));
  try {
    await settle();
    const canvas = renderer.canvas as HTMLCanvasElement;
    const gl = (canvas.getContext('webgl2') ??
      canvas.getContext('webgl')) as WebGLRenderingContext;
    const W = canvas.width;
    const H = canvas.height;
    const scale = W / renderer.settings.appWidth;
    const pixels = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const reference = document.createElement('canvas');
    reference.width = W;
    reference.height = H;
    const ctx = reference.getContext('2d', { willReadFrequently: true })!;
    ctx.font = `${size * scale}px ${face}`;
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    chars.forEach((c, i) => {
      const node = labels[i]!;
      const line = (node.lng as unknown as SceneTextNode).getTextGeometry()!
        .lines[0]!;
      // The pen after the first no-break space.
      ctx.fillText(
        c.char,
        (node.x + line.x + line.charX[1]!) * scale,
        (node.y + line.baseline) * scale,
      );
    });
    const drawn = ctx.getImageData(0, 0, W, H).data;
    const side = Math.round(cell * scale);
    return chars.map((c, i) => {
      const x0 = Math.round((i % columns) * cell * scale);
      const y0 = Math.round(Math.floor(i / columns) * cell * scale);
      const gpu = new Uint8Array(side * side);
      const ref = new Uint8Array(side * side);
      let both = 0;
      let either = 0;
      for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
          // GL rows count from the bottom.
          const g = pixels[((H - 1 - (y0 + y)) * W + x0 + x) * 4]! >= 128;
          const r = drawn[((y0 + y) * W + x0 + x) * 4 + 3]! >= 128;
          gpu[y * side + x] = g ? 1 : 0;
          ref[y * side + x] = r ? 1 : 0;
          if (g && r) both++;
          if (g || r) either++;
        }
      }
      const a = inkBox(gpu, side);
      const b = inkBox(ref, side);
      const edge =
        a === null || b === null
          ? Infinity
          : Math.max(
              Math.abs(a.left - b.left),
              Math.abs(a.top - b.top),
              Math.abs(a.right - b.right),
              Math.abs(a.bottom - b.bottom),
            );
      return {
        char: c.char,
        added: c.added,
        edge,
        iou: either === 0 ? 0 : both / either,
      };
    });
  } finally {
    dispose();
  }
}

const mean = (r: Result[]) => r.reduce((s, x) => s + x.iou, 0) / r.length;

/**
 * Per size: how far apart the two ink boxes' sides may be (device pixels,
 * any glyph) and the least overlap of an added glyph. The bounds sit above
 * what both kinds of glyph measure here (sides 2, 2 and 3 px apart; added
 * glyphs at least 0.33, 0.43 and 0.79): hinting and rounding move a thin
 * stroke by a pixel, which halves a small glyph's overlap at 24 px.
 */
const SIZES = [
  { size: 24, edge: 3, iou: 0.25 },
  { size: 42, edge: 3, iou: 0.35 },
  { size: 84, edge: 4, iou: 0.7 },
];

for (const { family, atlas, ttf, made } of FONTS) {
  for (const tolerance of SIZES) {
    const size = tolerance.size;
    v.test(
      `every ${family} atlas glyph at ${size} px draws as the TTF draws it`,
      { timeout: 120000 },
      async () => {
        const face = `Ref${family}Face`;
        if (![...document.fonts].some((f) => f.family === face)) {
          const fontFace = new FontFace(face, `url(${ttf})`);
          await fontFace.load();
          document.fonts.add(fontFace);
        }
        const chars = atlas.chars
          .map((c, i) => ({
            char: String.fromCodePoint(c.id),
            added: i >= made,
            ink: c.width > 0 && c.height > 0,
          }))
          // The soft hyphen draws nothing in a line.
          .filter((c) => c.ink && c.char !== '\u00ad');
        const cell = Math.ceil(size * 2.5);
        const columns = Math.floor(1920 / cell);
        const perBatch = columns * Math.floor(1080 / cell);
        const results: Result[] = [];
        for (let i = 0; i < chars.length; i += perBatch) {
          results.push(
            ...(await compareBatch(
              family,
              face,
              size,
              cell,
              columns,
              chars.slice(i, i + perBatch),
            )),
          );
        }
        const madeResults = results.filter((r) => !r.added);
        const addedResults = results.filter((r) => r.added);
        v.expect(addedResults.length).toBeGreaterThan(100);
        const describe = (r: Result) =>
          `${r.char} (${r.added ? 'added' : 'made'}): sides ${r.edge} px apart, overlap ${r.iou.toFixed(2)}`;
        v.expect(
          results.filter((r) => r.edge > tolerance.edge).map(describe),
        ).toEqual([]);
        v.expect(
          addedResults.filter((r) => r.iou < tolerance.iou).map(describe),
        ).toEqual([]);
        // The added glyphs overlap the font's own drawing about as well as
        // the MSDF glyphs do.
        v.expect(mean(addedResults)).toBeGreaterThan(mean(madeResults) - 0.05);
      },
    );
  }
}
