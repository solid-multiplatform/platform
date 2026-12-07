import type { SceneTextGeometry, SceneTextGeometryLine } from '../contracts.js';
import { textGeometry } from '../common/text-geometry.js';

export function domTextGeometry(
  source: HTMLElement,
  text: string,
  width: number,
  height: number,
  offsetY: number,
): SceneTextGeometry | null {
  if (!text) return null;
  const document = source.ownerDocument;
  const range = document.createRange();
  if (typeof range.getClientRects !== 'function') {
    // Headless DOMs such as jsdom provide dimensions in tests, but no glyph layout.
    if (!(width > 0)) return null;
    const parts = text.split('\n');
    const lineHeight = Math.max(0, height) / parts.length;
    return textGeometry(
      parts.map((text, i) => ({
        text,
        x: 0,
        y: offsetY + i * lineHeight,
        width,
        height: lineHeight,
        baseline: offsetY + (i + 0.8) * lineHeight,
      })),
      (line, end) => (width * end) / line.length,
    );
  }
  if (!source.isConnected) return null;

  // Measure the browser's shaped and wrapped glyph ranges in local units,
  // independent of transforms on this node and its ancestors.
  const probe = source.cloneNode(true) as HTMLElement;
  const style = probe.style;
  style.position = 'fixed';
  style.left = '0';
  style.top = '0';
  style.transform = 'none';
  style.margin = '0';
  style.visibility = 'hidden';
  if (source.clientWidth > 0) style.width = `${source.clientWidth}px`;
  document.body.appendChild(probe);
  try {
    const origin = probe.getBoundingClientRect();
    const computed = document.defaultView!.getComputedStyle(probe);
    const lineHeight =
      parseFloat(computed.lineHeight) || parseFloat(computed.fontSize) * 1.2;
    const walker = document.createTreeWalker(probe, NodeFilter.SHOW_TEXT);
    const lines: SceneTextGeometryLine[] = [];
    let line: SceneTextGeometryLine | undefined;
    for (let child = walker.nextNode(); child; child = walker.nextNode()) {
      const contents = child.textContent ?? '';
      let cursor = 0;
      for (const character of contents) {
        range.setStart(child, cursor);
        cursor += character.length;
        range.setEnd(child, cursor);
        const rect = range.getClientRects()[0];
        const top = (rect?.top ?? 0) - origin.top;
        if (
          !rect ||
          rect.height === 0 ||
          top >= origin.height ||
          rect.left >= origin.right
        )
          continue;
        const y = offsetY + top;
        if (!line || Math.abs(y - line.y) > 0.5) {
          const start =
            line === undefined ? 0 : line.start + line.text.length + 1;
          line = {
            text: '',
            start,
            x: rect.left - origin.left,
            y,
            width: 0,
            height: lineHeight,
            baseline: y + rect.height * 0.8,
            charX: [0],
          };
          lines.push(line);
        }
        line.text += character;
        const right = Math.min(rect.right, origin.right) - origin.left - line.x;
        if (character.length > 1) line.charX.push(line.width);
        line.width = Math.max(line.width, right);
        line.charX.push(line.width);
      }
    }
    return { text: lines.map((line) => line.text).join('\n'), lines };
  } finally {
    probe.remove();
  }
}
