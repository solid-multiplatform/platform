import {
  CanvasRenderer,
  CanvasTextRenderer,
  RendererMain,
} from '@solid-multiplatform/renderer/canvas';
import type { SceneRenderer } from '@solid-multiplatform/renderer/contracts';
import { DOMRendererMain } from '@solid-multiplatform/renderer/dom';
import { SceneGraphRenderer } from '@solid-multiplatform/renderer/roku';
import { expect, test } from 'vitest';
import {
  packFontMetrics,
  parseFont,
} from '../../../renderer/roku/font-file.js';
import fontUrl from '../../cli/templates/roku/fonts/Lato-Regular.ttf?url';
import { settle, target } from './conformance-harness';
import { createElement } from './scenegraph-sdk/nodes';
import { renderer as webgl, settle as settleWebGL } from './setup';

const display = 'Wiii\nSecond';

async function check(
  scene: SceneRenderer,
  family: string,
  afterFrame = settle,
) {
  const node = scene.createTextNode({
    parent: scene.root,
    text: display,
    fontFamily: family,
    fontSize: 24,
    lineHeight: 30,
    maxWidth: 240,
    maxHeight: 90,
    w: 240,
    h: 90,
    contain: 'both',
    color: 0xffffffff,
  });
  try {
    await afterFrame();
    const geometry = node.getTextGeometry();
    expect(geometry?.text).toBe(display);
    expect(geometry?.lines.map((line) => line.start)).toEqual([0, 5]);
    const [first, second] = geometry!.lines;
    expect(second!.y - first!.y).toBeCloseTo(30);
    expect(first!.charX[1]!).toBeGreaterThan(
      first!.charX[2]! - first!.charX[1]!,
    );
    for (const line of geometry!.lines) {
      expect(line.charX).toHaveLength(line.text.length + 1);
      expect(line.charX[0]).toBe(0);
      expect(line.charX.at(-1)).toBe(line.width);
    }
  } finally {
    node.destroy();
  }
  expect(node.getTextGeometry()).toBeNull();
}

test('WebGL exposes its SDF layout through the scene text contract', async () => {
  await check(webgl, 'Lato', settleWebGL);
});

test('Canvas exposes its measured glyph widths and line offsets through the contract', async () => {
  const scene = new RendererMain(
    {
      appWidth: 640,
      appHeight: 480,
      renderEngine: CanvasRenderer,
      fontEngines: [CanvasTextRenderer],
      numImageWorkers: 0,
    },
    target(),
  );
  try {
    await check(scene, 'sans-serif');
  } finally {
    scene.destroy();
  }
});

test('DOM exposes browser glyph ranges through the contract', async () => {
  const scene = new DOMRendererMain(
    { appWidth: 640, appHeight: 480 },
    target(),
  );
  try {
    await check(scene, 'sans-serif');
  } finally {
    scene.destroy();
  }
});

test('SceneGraph exposes the widths it used to place the native label', async () => {
  const bytes = new Uint8Array(await (await fetch(fontUrl)).arrayBuffer());
  const metrics = packFontMetrics(parseFont(bytes));
  const scene = new SceneGraphRenderer({}, createElement('group'));
  scene.registerFont({
    family: 'Test Lato',
    uri: 'pkg:/fonts/Lato-Regular.ttf',
    metrics,
  });
  try {
    await check(scene, 'Test Lato');
  } finally {
    scene.destroy();
  }
});
