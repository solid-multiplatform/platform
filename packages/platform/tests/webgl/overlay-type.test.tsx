// The overlays' text, at each UI family's sizes and at a larger OS text
// size, lies inside the row, action or panel that holds it once the real
// renderer has measured it. jsdom has no text measurement, so this is the
// test that the family metrics leave room for the line the renderer draws.
import { afterEach, expect, test } from 'vitest';
import {
  isElementNode,
  rootNode,
  type ElementNode,
} from '@solid-multiplatform/platform';
import { Alert, Menu, Toast } from '@solid-multiplatform/platform/primitives';
import {
  setCapabilities,
  type PlatformTarget,
} from '../../src/sdk/capabilities';
import { setTextScale } from '../../src/sdk/i18n';
import { updateViewport, zeroInsets } from '../../src/sdk/viewport';
import { render, settle } from './setup';

const findAll = (
  node: ElementNode,
  predicate: (node: ElementNode) => boolean,
  found: ElementNode[] = [],
): ElementNode[] => {
  if (predicate(node)) found.push(node);
  for (const child of node.children)
    if (isElementNode(child)) findAll(child, predicate, found);
  return found;
};

const world = (node: ElementNode) =>
  (
    node.lng as unknown as {
      getWorldBounds(): { x: number; y: number; width: number; height: number };
    }
  ).getWorldBounds();

const textOf = (label: string) =>
  findAll(
    rootNode,
    (node) => (node as unknown as { text?: string }).text === label,
  ).at(-1)!;

function expectWithin(inner: ElementNode, outer: ElementNode, what: string) {
  const a = world(inner);
  const b = world(outer);
  expect(a.height, `${what} measured`).toBeGreaterThan(0);
  expect(a.y, `${what} top`).toBeGreaterThanOrEqual(b.y - 0.5);
  expect(a.y + a.height, `${what} bottom`).toBeLessThanOrEqual(
    b.y + b.height + 0.5,
  );
  expect(a.x, `${what} left`).toBeGreaterThanOrEqual(b.x - 0.5);
  expect(a.x + a.width, `${what} right`).toBeLessThanOrEqual(
    b.x + b.width + 0.5,
  );
}

// The scene is 1920x1080; each host publishes its viewport over it, which is
// all an overlay reads.
const HOSTS: { target: PlatformTarget; width: number; height: number }[] = [
  { target: 'ios', width: 390, height: 844 },
  { target: 'android', width: 412, height: 915 },
  { target: 'desktop', width: 1280, height: 800 },
  { target: 'android-tv', width: 1920, height: 1080 },
];

afterEach(() => {
  setCapabilities('web');
  setTextScale(1);
  updateViewport({
    width: 1920,
    height: 1080,
    scale: 1,
    safeArea: zeroInsets,
    keyboardInset: 0,
    reducedMotion: false,
    fixedScene: true,
  });
});

for (const host of HOSTS)
  for (const scale of [1, 1.5])
    test(`${host.target} at text scale ${scale}: menu, alert and toast text stays in its box`, async () => {
      setCapabilities(host.target);
      setTextScale(scale);
      updateViewport({
        width: host.width,
        height: host.height,
        scale: 1,
        safeArea: zeroInsets,
        keyboardInset: 0,
        reducedMotion: true,
        fixedScene: true,
      });
      const tag = `${host.target} ${scale}`;
      const dispose = render(() => (
        <>
          <Menu
            visible
            anchor={{ x: 16, y: 16, width: 120, height: 40 }}
            items={[
              { label: `Open ${tag}`, checked: true },
              { label: `Rename ${tag}` },
            ]}
          />
          <Alert
            visible
            title={`Leave ${tag}?`}
            message="Changes are lost."
            confirmLabel={`Leave ${tag}`}
            cancelLabel="Stay"
          />
          <Toast
            visible
            message={`Saved ${tag}`}
            actionLabel="Undo"
            duration={0}
          />
        </>
      ));
      try {
        await settle();
        for (const label of [`Open ${tag}`, `Rename ${tag}`]) {
          const text = textOf(label);
          expectWithin(text, text.parent!, `menu row "${label}"`);
        }
        const title = textOf(`Leave ${tag}?`);
        const panel = title.parent!;
        expectWithin(title, panel, 'alert title');
        expectWithin(textOf('Changes are lost.'), panel, 'alert message');
        for (const label of ['Stay', `Leave ${tag}`]) {
          const text = textOf(label);
          expectWithin(text, text.parent!, `alert action "${label}"`);
          expectWithin(text.parent!, panel, `alert action box "${label}"`);
        }
        const saved = textOf(`Saved ${tag}`);
        expectWithin(saved, saved.parent!, 'toast message');
        const undo = textOf('Undo');
        expectWithin(undo, undo.parent!, 'toast action');
        expectWithin(undo.parent!, saved.parent!, 'toast action box');
      } finally {
        dispose();
      }
    });
