import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const run = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assert.equal(run.scenario, 'scene-motion');
assert.deepEqual(run.errors, []);
assert.equal(run.state.cycleOk, true, 'the cover returns to its original pose');
assert.ok(run.ops.length > 0, 'the benchmark recorded no operations');

// 120 ms of motion draws about 8 frames at 60 Hz. Allow 120 Hz plus
// the wake and final draw, while still rejecting repeated work after rest.
const frameBudget = 20;
for (const op of run.ops) {
  assert.equal(op.timedOut, false, `operation ${op.i} did not settle`);
  assert.ok(
    op.frames > 0 && op.frames <= frameBudget,
    `operation ${op.i} drew ${op.frames} frames (budget ${frameBudget})`,
  );
}
const peak = Math.max(...run.ops.map((op) => op.frames));
console.log(
  `Scene motion drew at most ${peak} frames per operation (${frameBudget} allowed).`,
);
