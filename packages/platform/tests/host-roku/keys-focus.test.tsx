// The Roku key source driving the real focus manager: a held Down walks a
// Column at the host's cadence, and the repeat ends by itself where the
// list does, because the focus manager leaves the repeat it cannot use
// unconsumed (hosts/roku/keys.ts, src/core/focusManager.ts).
import * as v from 'vitest';
import * as lng from '@solid-multiplatform/platform';
import {
  Column,
  useFocusManager,
} from '@solid-multiplatform/platform/primitives';
import { setFocusPath } from '../../src/core/focusManager.js';
import { setActiveElement } from '../../src/core/activeElement.js';
import { setCapabilities } from '../../src/sdk/capabilities.js';
import { createKeySource } from '../../hosts/roku/keys.js';
import { flush } from '../contract-focus-helpers.js';
import { renderer } from '../setup.js';

const animationsEnabled = lng.Config.animationsEnabled;
let dispose: (() => void) | undefined;

v.beforeAll(() => {
  lng.Config.animationsEnabled = false;
});

v.afterEach(() => {
  v.vi.useRealTimers();
  dispose?.();
  dispose = undefined;
  setCapabilities('web');
  lng.Config.preventDefaultOnHandledKeys = false;
  setFocusPath([]);
  setActiveElement(undefined);
});

v.afterAll(() => {
  lng.Config.animationsEnabled = animationsEnabled;
});

const focusedId = () => lng.activeElement()?.id;

/** A Column of `n` items under a focus manager listening to a Roku key source. */
async function column(n: number) {
  setCapabilities('roku');
  // As the anchor does: the source learns what the app consumed from this.
  lng.Config.preventDefaultOnHandledKeys = true;
  const keys = createKeySource();
  const moves: string[] = [];
  dispose = renderer.render(() => {
    useFocusManager(undefined, keys);
    return (
      <Column autofocus>
        {Array.from({ length: n }, (_, i) => (
          <view
            id={`c${i}`}
            width={400}
            height={100}
            onFocus={() => moves.push(`c${i}`)}
          />
        ))}
      </Column>
    );
  }) as unknown as () => void;
  await flush();
  v.expect(focusedId()).toBe('c0');
  moves.length = 0;
  // `performance.now()` too: the focus manager coalesces repeats by it.
  v.vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'],
  });
  return { keys, moves };
}

v.describe('Roku key repeat through the focus manager', () => {
  v.it(
    'a 3 s hold of Down moves (3000-400)/110 items after the press, and stops at the release',
    async () => {
      const { keys, moves } = await column(40);
      v.expect(keys.dispatch('down', true)).toBe(true);
      await v.vi.advanceTimersByTimeAsync(3000);
      v.expect(keys.dispatch('down', false)).toBe(false);
      // The press, then repeats at 400, 510, ... 2930 ms.
      const repeats = Math.floor((3000 - 400) / 110) + 1;
      v.expect(moves).toHaveLength(1 + repeats);
      v.expect(focusedId()).toBe(`c${1 + repeats}`);
      v.expect(v.vi.getTimerCount()).toBe(0);
      await v.vi.advanceTimersByTimeAsync(2000);
      v.expect(moves).toHaveLength(1 + repeats);
    },
  );

  v.it(
    'the repeat ends by itself at the end of the list, with the key still down',
    async () => {
      const { keys, moves } = await column(5);
      keys.dispatch('down', true);
      // c1 at the press, c2..c4 at 400, 510, 620; the 730 ms repeat finds
      // nothing below c4 and nothing consumes it.
      await v.vi.advanceTimersByTimeAsync(730);
      v.expect(moves).toEqual(['c1', 'c2', 'c3', 'c4']);
      v.expect(v.vi.getTimerCount()).toBe(0);
      await v.vi.advanceTimersByTimeAsync(3000);
      v.expect(moves).toHaveLength(4);
      // Up still works from there, and its own hold repeats.
      keys.dispatch('down', false);
      keys.dispatch('up', true);
      await v.vi.advanceTimersByTimeAsync(400);
      keys.dispatch('up', false);
      v.expect(moves).toEqual(['c1', 'c2', 'c3', 'c4', 'c3', 'c2']);
      v.expect(v.vi.getTimerCount()).toBe(0);
    },
  );

  v.it('a held OK on a list acts once and arms nothing', async () => {
    const { keys, moves } = await column(5);
    keys.dispatch('OK', true);
    v.expect(v.vi.getTimerCount()).toBe(0);
    await v.vi.advanceTimersByTimeAsync(2000);
    keys.dispatch('OK', false);
    v.expect(moves).toEqual([]);
    v.expect(v.vi.getTimerCount()).toBe(0);
  });
});
