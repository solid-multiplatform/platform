// The uniform budget of the WebGL gradients. A fragment shader is promised
// 16 uniform vectors (MAX_FRAGMENT_UNIFORM_VECTORS on a GLES2 device at the
// floor): `u_alpha` is one, and every row of `u_params` another. A gradient
// draws at most 9 colours, 8 when it masks to a corner radius; colours past
// that are not drawn rather than making a program that cannot link.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { LinearGradient } = await import(
  '../dist/webgl/src/core/shaders/builtin/LinearGradient.js'
);
const { RadialGradient } = await import(
  '../dist/webgl/src/core/shaders/builtin/RadialGradient.js'
);

const FLOOR = 16;
const ctx = { pixelRatio: 1, viewport: '', stage: { pixelRatio: 1 } };

/** Resolved props, as the registry hands them to a shader type. */
function props(colors, radius) {
  return {
    colors: Array.from({ length: colors }, (_, i) => 0xff0000ff + (i << 16)),
    stops: Array.from({ length: colors }, (_, i) => i / Math.max(1, colors - 1)),
    angle: 0,
    w: 50,
    h: 50,
    pivot: [0.5, 0.5],
    radius: [radius, radius, radius, radius],
  };
}

/** Rows of `uniform vec4 u_params[N];` in a source. */
function rows(source) {
  return Number(/uniform vec4 u_params\[(\d+)\];/.exec(source)[1]);
}

/** Records the rows a `pack` writes. */
function writer() {
  const written = new Map();
  return { written, row: (i, ...values) => written.set(i, values) };
}

for (const [name, type] of [
  ['linearGradient', LinearGradient],
  ['radialGradient', RadialGradient],
]) {
  test(`${name}: every program fits the 16 fragment uniform vectors of the floor`, (t) => {
    // The cap is reported once per process; keep it out of the test output.
    t.mock.method(console, 'warn', () => {});
    for (const radius of [0, 12]) {
      for (let colors = 1; colors <= 12; colors++) {
        const p = props(colors, radius);
        const fragment = type.fragment(ctx, p);
        const vertex = type.vertex(ctx, p);
        assert.ok(
          rows(fragment) + 1 <= FLOOR,
          `${colors} colours, radius ${radius}: ${rows(fragment) + 1} vectors`,
        );
        // Both stages declare the same array, or the program does not link.
        assert.equal(rows(vertex), rows(fragment));
        // `pack` writes exactly the rows the program declares.
        const u = writer();
        type.pack(p, 200, 100, u);
        assert.equal(Math.max(...u.written.keys()) + 1, rows(fragment));
      }
    }
  });

  test(`${name}: 9 colours square, 8 with a radius, and the mask is a program of its own`, (t) => {
    t.mock.method(console, 'warn', () => {});
    // The program is chosen by the colours it draws and whether it masks.
    assert.equal(type.variant(props(9, 0)), '9');
    assert.equal(type.variant(props(12, 0)), '9');
    assert.equal(type.variant(props(8, 12)), 'r8');
    assert.equal(type.variant(props(9, 12)), 'r8');
    assert.deepEqual(type.variantProps, ['colors', 'radius']);
    // A square gradient pays nothing for the mask: no varying, no distance.
    const square = type.fragment(ctx, props(2, 0));
    assert.equal(square.includes('v_mask'), false);
    assert.equal(square.includes('INV_EDGE_WIDTH'), false);
    assert.equal(type.vertex(ctx, props(2, 0)).includes('v_mask'), false);
    const rounded = type.fragment(ctx, props(2, 12));
    assert.equal(rounded.includes('v_mask'), true);
    assert.equal(type.vertex(ctx, props(2, 12)).includes('v_mask'), true);
  });

  test(`${name}: colours past the cap are dropped from the end, with their stops`, (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const p = props(9, 12);
    const u = writer();
    type.pack(p, 200, 100, u);
    const first = name === 'linearGradient' ? 1 : 2;
    // Eight colour rows, the first colour first.
    assert.deepEqual(u.written.get(first), [1, 0, 0, 1]);
    // Then four ramp rows for stops 1..7: the stops the app gave (eighths),
    // not seven colours spread evenly (sevenths).
    const ramp = u.written.get(first + 8);
    assert.equal(ramp[0], 0);
    assert.ok(Math.abs(ramp[1] - 8) < 1e-6, `first ramp scale ${ramp[1]}`);
    // The radii close the block; a linear gradient has half the size first.
    const last = Math.max(...u.written.keys());
    assert.deepEqual(u.written.get(last), [12, 12, 12, 12]);
    if (name === 'linearGradient') {
      assert.deepEqual(u.written.get(last - 1), [100, 50, 0, 0]);
    }
    assert.ok(warn.mock.callCount() <= 1);
  });
}

test('radii are factored to the node, as the rounded shaders factor them', () => {
  const u = writer();
  LinearGradient.pack(props(2, 80), 100, 100, u);
  // 80 + 80 does not fit a side of 100: each becomes 50.
  assert.deepEqual(u.written.get(Math.max(...u.written.keys())), [50, 50, 50, 50]);
});
