// Which rounded shader a node gets: `roundedWithBorder` only while its border
// has a width above 0, `rounded` otherwise, swapping when the width changes
// after render. The DOM renderer's shader is `{ shaderType, props }`, with the
// registered name as `shaderType`.
import * as v from 'vitest';
import * as lng from '@solid-multiplatform/platform';
import { renderer } from './setup.js';

const RED = 0xff0000ff;

const shaderOf = (node: lng.ElementNode) =>
  node.lng.shader as unknown as {
    shaderType: string;
    props: Record<string, unknown>;
  };

/** Render one view and return it with its dispose. */
function renderView(props: lng.NodeProps) {
  let node!: lng.ElementNode;
  const dispose = renderer.render(() => <view ref={node} {...props} />);
  return { node, dispose };
}

v.describe('rounded shader type from the border width', () => {
  v.test('a border of width 0 renders with the rounded shader', () => {
    const { node, dispose } = renderView({
      borderRadius: 8,
      border: { width: 0, color: RED },
    });
    v.expect(shaderOf(node).shaderType).toBe('rounded');
    dispose();
  });

  v.test('a border width array of zeros renders with rounded', () => {
    const { node, dispose } = renderView({
      borderRadius: 8,
      border: { width: [0, 0, 0, 0], color: RED },
    });
    v.expect(shaderOf(node).shaderType).toBe('rounded');
    dispose();
  });

  v.test('one side above 0 renders with roundedWithBorder', () => {
    const { node, dispose } = renderView({
      borderRadius: 8,
      border: { width: [0, 2, 0, 0], color: RED },
    });
    v.expect(shaderOf(node).shaderType).toBe('roundedWithBorder');
    dispose();
  });

  v.test('a border side of width 0 renders with rounded', () => {
    const { node, dispose } = renderView({
      borderRadius: 8,
      borderTop: { width: 0, color: RED },
    });
    v.expect(shaderOf(node).shaderType).toBe('rounded');
    dispose();
  });

  v.test('a border of width 0 with a shadow renders roundedWithShadow', () => {
    const { node, dispose } = renderView({
      borderRadius: 8,
      border: { width: 0, color: RED },
      shadow: { color: 0x000000ff, blur: 8, spread: 2, x: 0, y: 0 },
    });
    v.expect(shaderOf(node).shaderType).toBe('roundedWithShadow');
    dispose();
  });

  v.test(
    'a width set after render swaps in roundedWithBorder, keeping the radius and color',
    () => {
      const { node, dispose } = renderView({
        borderRadius: 8,
        border: { width: 0, color: RED },
      });
      node.border = { width: 4 };
      const shader = shaderOf(node);
      v.expect(shader.shaderType).toBe('roundedWithBorder');
      v.expect(shader.props.radius).toBe(8);
      v.expect(shader.props['border-color']).toBe(RED);
      v.expect(shader.props['border-w']).toBe(4);
      dispose();
    },
  );

  v.test('a width back to 0 after render swaps back to rounded', () => {
    const { node, dispose } = renderView({
      borderRadius: 8,
      border: { width: 4, color: RED },
    });
    v.expect(shaderOf(node).shaderType).toBe('roundedWithBorder');
    node.border = { width: 0, color: RED };
    v.expect(shaderOf(node).shaderType).toBe('rounded');
    v.expect(shaderOf(node).props.radius).toBe(8);
    dispose();
  });

  v.test('a $focus border width swaps the shader on focus and blur', () => {
    const { node, dispose } = renderView({
      style: {
        borderRadius: 8,
        border: { width: 0, color: RED },
        $focus: { border: { width: 4, color: RED } },
      },
    });
    v.expect(shaderOf(node).shaderType).toBe('rounded');
    node.states.add('$focus');
    v.expect(shaderOf(node).shaderType).toBe('roundedWithBorder');
    v.expect(shaderOf(node).props['border-w']).toBe(4);
    node.states.remove('$focus');
    v.expect(shaderOf(node).shaderType).toBe('rounded');
    dispose();
  });

  v.test('effects with a border width swap in roundedWithBorder', () => {
    const { node, dispose } = renderView({
      borderRadius: 8,
      border: { width: 0, color: RED },
    });
    node.effects = { border: { width: 3 } };
    v.expect(shaderOf(node).shaderType).toBe('roundedWithBorder');
    v.expect(shaderOf(node).props['border-w']).toBe(3);
    dispose();
  });

  v.test('a shader set with the shader prop is never swapped', () => {
    const { node, dispose } = renderView({
      borderRadius: 8,
      border: { width: 0, color: RED },
    });
    node.shader = ['custom', { radius: 8 }];
    node.border = { width: 4 };
    v.expect(shaderOf(node).shaderType).toBe('custom');
    dispose();
  });

  v.test(
    'an animated width swaps in roundedWithBorder before the animation starts',
    () => {
      const animate = v.vi.spyOn(lng.ElementNode.prototype, 'animate');
      const { node, dispose } = renderView({
        borderRadius: 8,
        border: { width: 0, color: RED },
        transition: { border: { duration: 10 } },
      });
      let typeAtAnimate: string | undefined;
      animate.mockImplementation(function (this: lng.ElementNode) {
        typeAtAnimate = shaderOf(this).shaderType;
        return {
          start() {
            return this;
          },
          waitUntilStopped: () => Promise.resolve(),
        } as unknown as lng.IAnimationController;
      });
      node.border = { width: 4, color: RED };
      v.expect(typeAtAnimate).toBe('roundedWithBorder');
      animate.mockRestore();
      dispose();
    },
  );

  v.test(
    'an animated width back to 0 keeps roundedWithBorder until the animation stops',
    async () => {
      const animate = v.vi.spyOn(lng.ElementNode.prototype, 'animate');
      const { node, dispose } = renderView({
        borderRadius: 8,
        border: { width: 4, color: RED },
        transition: { border: { duration: 10 } },
      });
      let stop!: () => void;
      const stopped = new Promise<void>((resolve) => (stop = resolve));
      animate.mockImplementation(
        () =>
          ({
            start() {
              return this;
            },
            waitUntilStopped: () => stopped,
          }) as unknown as lng.IAnimationController,
      );
      node.border = { width: 0, color: RED };
      v.expect(shaderOf(node).shaderType).toBe('roundedWithBorder');
      stop();
      await stopped;
      await Promise.resolve();
      v.expect(shaderOf(node).shaderType).toBe('rounded');
      animate.mockRestore();
      dispose();
    },
  );
});

// A gradient is the node's shader: the backend's gradient takes the node's
// corner radius as `radius`, whichever of the two the app wrote first and
// whichever way it wrote them (tests/webgl/gradient-radius.test.tsx reads
// the pixels).
v.describe("a gradient takes the node's corner radius", () => {
  const gradient = () => ({ colors: [RED, 0x0000ffff], angle: 1 });

  v.test('borderRadius written before the gradient', () => {
    const given = gradient();
    const { node, dispose } = renderView({
      borderRadius: 12,
      linearGradient: given,
    });
    v.expect(shaderOf(node).shaderType).toBe('linearGradient');
    v.expect(shaderOf(node).props).toEqual({ ...gradient(), radius: 12 });
    // The app's own object is not written to.
    v.expect(given).toEqual(gradient());
    dispose();
  });

  v.test('borderRadius written after the gradient keeps the gradient', () => {
    const { node, dispose } = renderView({
      radialGradient: gradient(),
      borderRadius: [12, 12, 0, 0],
    });
    // The radius used to replace the gradient before render: nothing drew.
    v.expect(shaderOf(node).shaderType).toBe('radialGradient');
    v.expect(shaderOf(node).props.radius).toEqual([12, 12, 0, 0]);
    dispose();
  });

  v.test('in a style, in either order', () => {
    const a = renderView({
      style: { borderRadius: 12, linearGradient: gradient() },
    });
    const b = renderView({
      style: { linearGradient: gradient(), borderRadius: 12 },
    });
    for (const { node } of [a, b]) {
      v.expect(shaderOf(node).shaderType).toBe('linearGradient');
      v.expect(shaderOf(node).props.radius).toBe(12);
    }
    a.dispose();
    b.dispose();
  });

  v.test('in effects: a number, an array, and the rounded object', () => {
    const { node, dispose } = renderView({});
    node.effects = { linearGradient: gradient(), borderRadius: 12 };
    v.expect(shaderOf(node).props.radius).toBe(12);
    node.effects = { linearGradient: gradient(), borderRadius: [12, 0, 0, 12] };
    v.expect(shaderOf(node).props.radius).toEqual([12, 0, 0, 12]);
    node.effects = { radialGradient: gradient(), rounded: { radius: 8 } };
    v.expect(shaderOf(node).shaderType).toBe('radialGradient');
    v.expect(shaderOf(node).props.radius).toBe(8);
    node.effects = { radialGradient: gradient(), rounded: 6 };
    v.expect(shaderOf(node).props.radius).toBe(6);
    dispose();
  });

  v.test("a radius in the gradient's own props is kept", () => {
    const { node, dispose } = renderView({
      borderRadius: 12,
      linearGradient: { ...gradient(), radius: 4 } as never,
    });
    v.expect(shaderOf(node).props.radius).toBe(4);
    dispose();
  });

  v.test('after render: a radius write reaches the gradient, and a new gradient keeps the radius', () => {
    const { node, dispose } = renderView({ linearGradient: gradient() });
    v.expect(shaderOf(node).props.radius).toBeUndefined();
    node.borderRadius = 12;
    v.expect(shaderOf(node).shaderType).toBe('linearGradient');
    v.expect(shaderOf(node).props.radius).toBe(12);
    node.linearGradient = { colors: [0x00ff00ff, RED], angle: 0 } as never;
    v.expect(shaderOf(node).shaderType).toBe('linearGradient');
    v.expect(shaderOf(node).props).toEqual({
      colors: [0x00ff00ff, RED],
      angle: 0,
      radius: 12,
    });
    dispose();
  });
});

v.describe('effects forwards what its type allows', () => {
  v.test('effects.linearGradient sets the linearGradient shader', () => {
    const { node, dispose } = renderView({});
    const gradient = { colors: [RED, 0x0000ffff], angle: 1 };
    node.effects = { linearGradient: gradient };
    v.expect(shaderOf(node).shaderType).toBe('linearGradient');
    v.expect(shaderOf(node).props).toEqual(gradient);
    dispose();
  });

  v.test('effects.radialGradient sets the radialGradient shader', () => {
    const { node, dispose } = renderView({});
    node.effects = { radialGradient: { colors: [RED, 0x0000ffff] } };
    v.expect(shaderOf(node).shaderType).toBe('radialGradient');
    dispose();
  });

  v.test('effects.border takes `width` and its alias `w` alike', () => {
    const a = renderView({ borderRadius: 8 });
    a.node.effects = { border: { width: 3, color: RED } };
    v.expect(shaderOf(a.node).props['border-w']).toBe(3);
    a.dispose();
    const b = renderView({ borderRadius: 8 });
    b.node.effects = { border: { w: 5, color: RED } };
    v.expect(shaderOf(b.node).props['border-w']).toBe(5);
    b.dispose();
  });
});
