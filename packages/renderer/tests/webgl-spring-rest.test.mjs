// The WebGL engine's spring rest (common/spring.ts `restDelta`), on the
// headless core: a colour rests on its 0..1 blend, also a shader colour whose
// name does not say so.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RendererCore } from '../dist/webgl/src/core/RendererCore.js';
import { RoundedWithBorder } from '../dist/webgl/src/core/shaders/builtin/Box.js';
import { Spring, restDelta } from '../dist/common/spring.js';

/** ms of 16 ms frames until `run` stops, at most 5 s. */
function restAfter(core, run) {
  let ms = 0;
  while (run.state !== 'stopped' && ms < 5000) {
    core.step(16);
    ms += 16;
  }
  return ms;
}

test('a spring on a shader colour rests on the colour blend, whatever its name', () => {
  // A full blend with the default spring: 0.002 of it.
  const blend = Spring.from({}).restTime(1, 0, restDelta('color'));
  const core = new RendererCore({ appWidth: 100, appHeight: 100 });
  core.registerShaderType('RoundedWithBorder', RoundedWithBorder);
  for (const [prop, from, to] of [
    // Flagged a colour by its type, not by its name.
    ['border-fill', 0x000000ff, 0xffffffff],
    ['border-color', 0x000000ff, 0xffffffff],
  ]) {
    const node = core.createNode({ w: 50, h: 50, parent: core.root });
    node.shader = core.createShader('RoundedWithBorder', { radius: 4, 'border-width': 2, [prop]: from });
    const run = node.animate({ shaderProps: { [prop]: to } }, { spring: {} }).start();
    const ms = restAfter(core, run);
    // Ended by half a unit of length, it stopped a third of the way, at
    // about 140 ms, and the colour jumped the rest.
    assert.ok(ms >= blend - 16 && ms <= blend + 32, `${prop} rested after ${ms} ms, not about ${blend.toFixed(0)}`);
    assert.equal(node.shader.props[prop], to, `${prop} at rest`);
  }
});
