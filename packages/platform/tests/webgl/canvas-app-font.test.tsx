/**
 * A Canvas 2D build (`build <tv> --backend canvas`, `--legacy`) starts the
 * app as its generated entry does: `appEntry` with the font files of
 * assets/fonts (cli/app-entry.mjs), then `startApp` on `canvasHost`. Text
 * that names no family is laid out in the app's font, loaded from its file,
 * and not in the TV's sans-serif, whose widths differ from the WebGL
 * build's (webtv-cli-11).
 *
 *   pnpm test:webgl
 */
import { expect, test } from 'vitest';
import type { JSXElement } from 'solid-js';
import { Config, type ElementNode } from '@solid-multiplatform/platform';
import type { SceneTextNode } from '@solid-multiplatform/renderer/contracts';
import { appEntry } from '../../src/app/entry';
import { startApp } from '../../src/host';
import { canvasHost } from '../../src/hosts/canvas';
import fontUrl from '../../cli/templates/roku/fonts/Lato-Regular.ttf?url';

// Glyphs whose widths differ between Lato and common sans-serif faces.
const words = 'iiiiiiiiiijjjjjjjj WWWWMMMM fffttt rrr';

const measure = (font: string) => {
  const context = document.createElement('canvas').getContext('2d')!;
  context.font = font;
  return context.measureText(words).width;
};

test("a Canvas 2D app's first font file is the family of text that names none", async () => {
  const root = document.createElement('div');
  root.style.cssText = 'width:640px;height:200px';
  document.body.appendChild(root);
  let text: ElementNode | undefined;
  // In the generated entry's order: the settings, then the host.
  const entry = appEntry(
    (): JSXElement => (
      <text ref={(node: ElementNode) => (text = node)} fontSize={24}>
        {words}
      </text>
    ),
    {},
    { fonts: [{ fontFamily: 'Lato', fontUrl }] },
  );
  const stop = startApp(
    canvasHost(
      { root, semantics: false, pointer: false },
      { numImageWorkers: 0 },
    ),
    entry.root,
    {
      ...entry.options,
      renderer: {
        appWidth: 640,
        appHeight: 200,
        devicePhysicalPixelRatio: 1,
      } as never,
    },
  ) as () => void;
  try {
    expect(Config.fontSettings.fontFamily).toBe('Lato');
    // The text draws once its family's file has loaded.
    let width = 0;
    for (let i = 0; i < 300 && !width; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      width =
        (text?.lng as SceneTextNode | undefined)?.getTextGeometry()?.lines[0]
          ?.width ?? 0;
    }
    await document.fonts.load('24px Lato');
    const lato = measure('24px Lato');
    // The comparison tells the two faces apart.
    expect(Math.abs(lato - measure('24px sans-serif'))).toBeGreaterThan(10);
    // The engine lays a line out in whole pixels.
    expect(Math.abs(width - lato)).toBeLessThanOrEqual(1.5);
  } finally {
    stop();
    root.remove();
  }
});
