import { assertTruthy } from '../../utils.js';
import type { Stage } from '../Stage.js';
import type {
  FontHandler,
  TextLineStruct,
  TextRenderInfo,
} from './TextRenderer.js';
import * as CanvasFontHandler from './CanvasFontHandler.js';
import type { CoreTextNodeProps } from '../CoreTextNode.js';
import { hasZeroWidthSpace } from './Utils.js';
import { mapTextLayout, selectionGeometry } from './TextLayoutEngine.js';

const type = 'canvas' as const;
const font: FontHandler = CanvasFontHandler;

// The stage whose pixel ratio text is rasterized at, and whose platform
// creates each text's canvas.
let stage: Stage | null = null;

// Canvas and context for text measurements
let measureCanvas: HTMLCanvasElement | OffscreenCanvas | null = null;
let measureContext:
  | CanvasRenderingContext2D
  | OffscreenCanvasRenderingContext2D
  | null = null;

// Initialize the Text Renderer
// Layout is measured in logical pixels; `renderText` rasterizes each text
// into a canvas of its own at device pixels.
const init = (s: Stage): void => {
  stage = s;
  measureCanvas = s.platform.createCanvas() as
    | HTMLCanvasElement
    | OffscreenCanvas;
  measureContext = measureCanvas.getContext('2d') as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D;

  // Set up a minimal size for the measuring canvas since we only use it for measurements
  measureCanvas.width = 1;
  measureCanvas.height = 1;

  CanvasFontHandler.init(measureContext);
};

const textFont = (props: CoreTextNodeProps) =>
  `${props.fontStyle} ${props.fontSize}px Unknown, ${props.fontFamily}`;

function layoutText(props: CoreTextNodeProps, cssFont: string) {
  assertTruthy(measureContext, 'Canvas measureContext is not available');
  measureContext.font = cssFont;
  measureContext.textBaseline = 'alphabetic';
  return mapTextLayout(
    CanvasFontHandler.measureText,
    CanvasFontHandler.getFontMetrics(props.fontFamily, props.fontSize),
    props.text,
    props.textAlign,
    props.fontFamily,
    props.lineHeight,
    props.overflowSuffix,
    props.wordBreak,
    props.letterSpacing,
    props.maxLines,
    props.maxWidth,
    props.maxHeight,
  );
}

const getTextGeometry = (props: CoreTextNodeProps, x: number, y: number) => {
  if (!props.text) return null;
  const { fontFamily, letterSpacing } = props;
  const measure = CanvasFontHandler.measureText;
  return selectionGeometry(layoutText(props, textFont(props)), 1, x, y, (line, end) => {
    if (letterSpacing === 0) return measure(line.slice(0, end), fontFamily, 0);
    // Spaced canvas text draws each character separately, without kerning.
    let width = 0;
    for (let i = 0; i < end; i++) {
      const char = line.charAt(i);
      if (!hasZeroWidthSpace(char)) width += measure(char, fontFamily, letterSpacing);
    }
    return width;
  }, true);
};

/**
 * Rasterize the measured lines into a canvas of their own, at device pixels:
 * the stage draws the canvas at the text's logical size, which then maps it
 * 1:1 onto the screen instead of resampling a logical-pixel bitmap. The
 * canvas becomes the text's texture image as it is (no pixel read-back).
 */
const renderText = (props: CoreTextNodeProps): TextRenderInfo => {
  assertTruthy(stage, 'Canvas text renderer is not initialized');
  if (!props.text) return { width: 0, height: 0 };
  const { fontFamily, fontSize, letterSpacing } = props;
  const font = textFont(props);
  const [lines, remainingLines, hasRemainingText, , , effectiveWidth, effectiveHeight] = layoutText(props, font);
  const lineAmount = lines.length;
  const pixelRatio = stage.pixelRatio;
  const canvasW = Math.ceil(effectiveWidth * pixelRatio);
  const canvasH = Math.ceil(effectiveHeight * pixelRatio);
  if (canvasW <= 0 || canvasH <= 0) {
    return { width: effectiveWidth, height: effectiveHeight, remainingLines, hasRemainingText };
  }

  const canvas = stage.platform.createCanvas();
  canvas.width = canvasW;
  canvas.height = canvasH;
  const context = canvas.getContext('2d');
  assertTruthy(context, 'Canvas context is not available');
  context.scale(pixelRatio, pixelRatio);
  const color = props.color ?? 0xffffffff;
  const r = (color >>> 24) & 0xff;
  const g = (color >>> 16) & 0xff;
  const b = (color >>> 8) & 0xff;
  const a = color & 0xff;
  context.fillStyle = `rgba(${r},${g},${b},${a / 255})`;
  context.font = font;
  context.textBaseline = 'alphabetic';

  // Performance optimization for large fonts
  if (fontSize >= 128) {
    context.globalAlpha = 0.01;
    context.fillRect(0, 0, 0.01, 0.01);
    context.globalAlpha = 1.0;
  }

  for (let i = 0; i < lineAmount; i++) {
    const line = lines[i] as TextLineStruct;
    const textLine = line[0];
    let currentX = Math.ceil(line[3]);
    const currentY = Math.ceil(line[4]);
    if (letterSpacing === 0) {
      context.fillText(textLine, currentX, currentY);
    } else {
      const textLineLength = textLine.length;
      for (let j = 0; j < textLineLength; j++) {
        const char = textLine.charAt(j);
        if (hasZeroWidthSpace(char) === true) {
          continue;
        }
        context.fillText(char, currentX, currentY);
        currentX += CanvasFontHandler.measureText(
          char,
          fontFamily,
          letterSpacing,
        );
      }
    }
  }

  return {
    canvas,
    width: effectiveWidth,
    height: effectiveHeight,
    remainingLines,
    hasRemainingText,
  };
};

/**
 * Canvas text keeps no bounded cache, so there is nothing to trim on idle.
 */
const cleanup = (): void => {};

/**
 * Render quads for Canvas renderer (Canvas doesn't use quad-based rendering)
 */
const renderQuads = (): void => {
  // Canvas renderer doesn't use quad-based rendering
  // This method is for interface compatibility only
};

/**
 * Canvas Text Renderer - implements TextRenderer interface
 */
const CanvasTextRenderer = {
  type,
  font,
  renderText,
  getTextGeometry,
  renderQuads,
  init,
  cleanup,
};

export default CanvasTextRenderer;
