// The Media3 adapter (android.mjs) in Node, against stand-ins for
// NativeScript and Media3 (./fakes). It runs on an emulator through
// packages/platform/tests/cli/android-smoke.sh; this is what CI can check on
// every pull request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { playerConformance } from '../conformance.mjs';
import { installMedia3 } from './fakes/media3.mjs';
import { layout } from './fakes/nativescript-core.mjs';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@nativescript/core')
      return {
        url: new URL('./fakes/nativescript-core.mjs', import.meta.url).href,
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
const { androidVideo } = await import('../android.mjs');

const source = { src: 'asset:///app/film.mp4' };
const missing = { src: 'asset:///app/missing.mp4' };

// The live timers of this file: counted for the idle rule, and the
// intervals run by hand so that the adapter's one-second poll follows the
// simulated clock, not the wall. A zero-delay timeout is not counted: the
// adapter releases an engine that way, one turn after the frame that
// disposed it, and it is gone by itself.
const timers = new Map();
for (const kind of ['Timeout', 'Interval']) {
  const set = globalThis['set' + kind];
  const clear = globalThis['clear' + kind];
  globalThis['set' + kind] = (callback, delay, ...rest) => {
    const handle = set(
      (...args) => {
        if (kind === 'Timeout') timers.delete(handle);
        callback(...args);
      },
      delay,
      ...rest,
    );
    if (kind === 'Interval') timers.set(handle, callback);
    else if (delay > 0) timers.set(handle, undefined);
    return handle;
  };
  globalThis['clear' + kind] = (handle) => {
    timers.delete(handle);
    clear(handle);
  };
}
const intervals = () => Array.from(timers.values()).filter(Boolean);
const turn = () => new Promise((resolve) => setImmediate(resolve));

function harness() {
  let media3;
  return {
    get media3() {
      return media3;
    },
    create() {
      media3 = installMedia3({ failures: [missing.src] });
      return androidVideo.create({ container: layout() });
    },
    source,
    missing,
    async elapse(seconds) {
      media3.current?.advance(seconds);
      for (const tick of intervals()) tick();
      await turn();
    },
    tolerance: 0,
    scheduled: () => timers.size,
  };
}

test('the Media3 engine passes the conformance suite', async (t) => {
  const h = harness();
  for (const c of playerConformance(h)) await t.test(c.name, c.run);
});

test('the position is polled only while it moves', async () => {
  const h = harness();
  const player = await h.create();
  assert.equal(intervals().length, 0, 'a new player');
  await player.load(source);
  assert.equal(intervals().length, 0, 'loaded and paused');
  await player.play();
  assert.equal(intervals().length, 1, 'playing');
  await h.elapse(2);
  assert.equal(player.snapshot.position, 2);
  await player.pause();
  assert.equal(intervals().length, 0, 'paused');
  // A seek while paused is reported at once, without a poll, and leaves
  // the player paused while Media3 buffers.
  await player.seek(7);
  assert.equal(player.snapshot.position, 7);
  assert.equal(player.snapshot.state, 'paused');
  await h.elapse(0);
  assert.equal(player.snapshot.state, 'paused');
  assert.equal(intervals().length, 0, 'after a seek');
  await player.play();
  await h.elapse(5);
  assert.equal(player.snapshot.state, 'ended');
  assert.equal(intervals().length, 0, 'ended');
  await player.dispose();
  assert.equal(intervals().length, 0, 'disposed');
});

test('the rate reaches the engine of each source', async () => {
  const h = harness();
  const player = await h.create();
  assert.equal(player.capabilities.rate, true);
  await player.setRate(2);
  await player.load(source);
  assert.equal(h.media3.current.speed, 2, 'set before the source');
  await player.setRate(1.5);
  assert.equal(h.media3.current.speed, 1.5, 'set on the loaded source');
  await player.load(source);
  assert.equal(h.media3.players.length, 2);
  assert.equal(h.media3.current.speed, 1.5, 'kept for the next source');
  await player.play();
  await h.elapse(2);
  assert.equal(player.snapshot.position, 3);
  await player.dispose();
});

test("the player's view fills the host's surface, under what is there", async () => {
  const h = harness();
  const container = layout();
  container.children.push('something the host put there');
  installMedia3();
  const player = androidVideo.create({ container });
  await player.load(source);
  assert.equal(container.children.length, 2);
  assert.equal(container.children[1], 'something the host put there');
  assert.ok(container.children[0].android.player, 'a PlayerView with a player');
  await player.dispose();
  assert.deepEqual(container.children, ['something the host put there']);
  void h;
});
