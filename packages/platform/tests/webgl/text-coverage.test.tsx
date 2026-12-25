/**
 * Text beyond ASCII draws in the shipped MSDF atlases: Polish letters,
 * accents and the punctuation the apps use (the gallery's '·' and '—', the
 * scaffold's '•' and '…', the euro sign) lay out one glyph quad each and
 * paint ink, in the scaffold's Lato and in the gallery's Roboto. Before the
 * atlases were extended (scripts/sdf-atlas.mjs), each of them was the
 * fallback glyph, a space in production: an advance, no quad, no ink.
 *
 * Runs in Vitest browser mode against the real WebGL renderer and reads the
 * frame's pixels (`preserveDrawingBuffer` keeps the drawing buffer).
 */
import * as v from 'vitest';
import { loadFonts } from '@solid-multiplatform/platform';
import type { SceneTextNode } from '@solid-multiplatform/renderer/contracts';
import robotoData from '../../bench/public/fonts/Roboto-Regular.msdf.json?url';
import robotoAtlas from '../../bench/public/fonts/Roboto-Regular.msdf.png?url';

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
    fontFamily: 'Roboto',
    atlasDataUrl: robotoData,
    atlasUrl: robotoAtlas,
  },
]);

const TEXT = '\u0141\u00f3d\u017a \u00b7 \u2014 \u2022 \u2026 \u20ac \u00e9';
const SIZE = 48;

/** The glyph quads text node `node` laid out (its layout's glyph count). */
function glyphQuads(node: ElementNode): number {
  const id = (node.lng as unknown as { id: number }).id;
  const texts = (
    renderer as unknown as {
      nodes: { texts: ({ layout: { glyphCount: number } | null } | null)[] };
    }
  ).nodes.texts;
  return texts[id]!.layout!.glyphCount;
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

for (const family of [FONT_FAMILY, 'Roboto']) {
  v.test(
    `'${TEXT}' in ${family} draws a glyph for every character`,
    { timeout: 60000 },
    async () => {
      let label!: ElementNode;
      const dispose = render(() => (
        <view width={1920} height={1080} color={0x000000ff}>
          <text
            ref={label}
            x={40}
            y={40}
            fontFamily={family}
            fontSize={SIZE}
            color={0xffffffff}
          >
            {TEXT}
          </text>
        </view>
      ));
      try {
        await settle();
        v.expect.soft(glyphQuads(label)).toBe(TEXT.replace(/ /g, '').length);
        const ink = inkPerCharacter(label);
        const expected = Object.fromEntries(
          [...TEXT.replace(/ /g, '')].map((char) => [char, true]),
        );
        v.expect(ink).toEqual(expected);
      } finally {
        dispose();
      }
    },
  );
}
