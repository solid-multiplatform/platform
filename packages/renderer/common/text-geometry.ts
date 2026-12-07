import type { SceneTextGeometry, SceneTextGeometryLine } from '../contracts.js';

export type TextLineBox = Omit<SceneTextGeometryLine, 'start' | 'charX'>;

/** Build selection geometry lazily from positions measured by the backend. */
export function textGeometry(
  boxes: readonly TextLineBox[],
  advance: (text: string, end: number) => number,
): SceneTextGeometry {
  let start = 0;
  const lines = boxes.map((box): SceneTextGeometryLine => {
    const width = Math.max(0, box.width);
    const length = box.text.length;
    const charX: number[] = new Array(length + 1);
    charX[0] = 0;
    for (let i = 1; i < length; i++)
      charX[i] = Math.max(charX[i - 1]!, Math.min(width, advance(box.text, i)));
    if (length > 0) charX[length] = width;
    const line = { ...box, width, start, charX };
    start += length + 1;
    return line;
  });
  return { text: lines.map((line) => line.text).join('\n'), lines };
}
