// Browsers older than Chrome 99 have no ctx.roundRect, and the legacy TV
// build runs on Chromium 38 to 84: there the Canvas shaders trace rounded
// rects with lines and quarter ellipses. The trace stays inside the box and
// is one closed outline, each corner starting where the edge before it ends.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roundRect } from '../dist/canvas/src/core/shaders/canvas/utils/render.js';

/** A path recorder without roundRect, as on Chrome < 99. */
function tracer() {
  const steps = [];
  return {
    steps,
    moveTo: (x, y) => steps.push({ op: 'moveTo', x, y }),
    lineTo: (x, y) => steps.push({ op: 'lineTo', x, y }),
    ellipse: (cx, cy, rx, ry, rotation, start, end) =>
      steps.push({ op: 'ellipse', cx, cy, rx, ry, start, end }),
  };
}

const near = (a, b) => Math.abs(a - b) < 1e-9;

for (const [name, radius] of [
  ['equal radii', [10, 10, 10, 10]],
  ['different radii', [4, 12, 20, 8]],
  ['square corners', [0, 0, 0, 0]],
]) {
  test(`the roundRect fallback stays inside the box (${name})`, () => {
    const x = 30;
    const y = 50;
    const width = 200;
    const height = 120;
    const ctx = tracer();
    assert.equal(ctx.roundRect, undefined);
    roundRect(ctx, x, y, width, height, radius);

    const lines = ctx.steps.filter((step) => step.op === 'lineTo');
    assert.equal(lines.length, 4);
    for (const line of lines) {
      assert.ok(line.y >= y && line.y <= y + height, `lineTo y ${line.y}`);
      assert.ok(line.x >= x && line.x <= x + width, `lineTo x ${line.x}`);
    }

    // One outline: every corner arc starts where the path is, and the last
    // one ends where the path began.
    const [first, ...rest] = ctx.steps;
    assert.equal(first.op, 'moveTo');
    let at = { x: first.x, y: first.y };
    for (const step of rest) {
      if (step.op === 'lineTo') {
        at = { x: step.x, y: step.y };
        continue;
      }
      const from = {
        x: step.cx + step.rx * Math.cos(step.start),
        y: step.cy + step.ry * Math.sin(step.start),
      };
      assert.ok(
        near(from.x, at.x) && near(from.y, at.y),
        `arc starts at (${from.x}, ${from.y}), path is at (${at.x}, ${at.y})`,
      );
      at = {
        x: step.cx + step.rx * Math.cos(step.end),
        y: step.cy + step.ry * Math.sin(step.end),
      };
    }
    assert.ok(near(at.x, first.x) && near(at.y, first.y));
  });
}
