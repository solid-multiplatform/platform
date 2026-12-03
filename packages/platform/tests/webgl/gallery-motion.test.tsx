import {
  ElementNode,
  isElementNode,
  registerDefaultShaders,
  rootNode,
} from '@solid-multiplatform/platform';
import { expect, test, vi } from 'vitest';
import { App } from '../../../../apps/gallery/src/App';
import { RAILS } from '../../../../apps/gallery/src/data';
import { createScenePointer } from '../../src/sdk/input';
import { updateViewport, viewport } from '../../src/sdk/viewport';
import { frameCount, render, renderer, settle } from './setup';

function find(
  node: ElementNode,
  matches: (node: ElementNode) => boolean,
): ElementNode | undefined {
  if (matches(node)) return node;
  for (const child of node.children) {
    // Text elements expose the same property surface as a view.
    if (matches(child as ElementNode)) return child as ElementNode;
    if (isElementNode(child)) {
      const result = find(child, matches);
      if (result !== undefined) return result;
    }
  }
}

test('the gallery flies a cover to the album and back, then returns to idle', async () => {
  const previous = viewport();
  registerDefaultShaders(renderer);
  const animate = vi.spyOn(ElementNode.prototype, 'animate');
  const dispose = render(() => <App />);
  const pointer = createScenePointer(rootNode);
  const flights = () =>
    animate.mock.calls.flatMap(([changes], index) =>
      changes.scaleX !== undefined &&
      changes.scaleY !== undefined &&
      changes.x !== undefined
        ? [{ to: changes, node: animate.mock.contexts[index] as ElementNode }]
        : [],
    );
  const click = (node: ElementNode) => {
    const point = {
      x: (node.absX ?? 0) + node.width / 2,
      y: (node.absY ?? 0) + 4,
    };
    expect(pointer.down(1, point)).toBe(true);
    pointer.up(1, point);
  };

  try {
    await settle();
    const label = RAILS[0]!.albums[0]!.title;
    const card = find(rootNode, (node) => node.ariaLabel === label)!;
    const source = card.children[0] as ElementNode;
    const sourceBox = { x: source.absX, y: source.absY, width: source.width };
    click(card);
    await vi.waitFor(() => expect(flights()).toHaveLength(1));
    const outbound = flights()[0]!;
    expect(outbound.to.scaleX).toBeGreaterThan(1);
    await vi.waitFor(() => expect(outbound.node.destroyed).toBe(true));

    const back = find(rootNode, (node) => node.text === 'Back')?.parent;
    expect(back).toBeDefined();
    click(back!);
    await vi.waitFor(() => expect(flights()).toHaveLength(2));
    const inbound = flights()[1]!;
    expect(inbound.to).toMatchObject({ x: sourceBox.x, y: sourceBox.y });
    expect(inbound.node.width * inbound.to.scaleX!).toBeCloseTo(
      sourceBox.width,
    );
    await vi.waitFor(() => expect(inbound.node.destroyed).toBe(true));
    expect(find(rootNode, (node) => node.ariaLabel === label)).toBe(card);
    expect(source.alpha).toBe(1);
    await settle();
    const frames = frameCount();
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    expect(frameCount()).toBe(frames);

    updateViewport({ ...viewport(), reducedMotion: true });
    click(card);
    await vi.waitFor(() =>
      expect(find(rootNode, (node) => node.text === 'Back')).toBeDefined(),
    );
    await settle();
    expect(flights()).toHaveLength(2);
  } finally {
    pointer.dispose();
    dispose();
    animate.mockRestore();
    updateViewport(previous);
  }
});
