// The Roku remote's key source (hosts/roku/keys.ts). SceneGraph reports a held
// key as one press and one release, so the source repeats a held arrow
// itself: keydown with `repeat` set after 400 ms, then every 110 ms, while the
// app consumes the repeats. Its one timer exists only then.
import * as v from 'vitest';
import type { KeyEventLike } from '@solid-multiplatform/platform';
import { createKeySource, type RokuKeySource } from '../../hosts/roku/keys.js';

type Seen = { type: string; key: string; repeat: boolean; at: number };

/**
 * A key source with one listener that records every event and, like the focus
 * manager with `Config.preventDefaultOnHandledKeys`, marks the key-downs it
 * consumes. `consume` decides which; by default every key-down.
 */
function setup(
  options?: Parameters<typeof createKeySource>[0],
  consume: (event: KeyEventLike) => boolean = () => true,
) {
  const keys = createKeySource(options);
  const seen: Seen[] = [];
  const start = Date.now();
  const record = (type: string) => (event: KeyEventLike) => {
    seen.push({
      type,
      key: event.key,
      repeat: event.repeat,
      at: Date.now() - start,
    });
    if (type === 'keydown' && consume(event)) event.preventDefault?.();
  };
  keys.addEventListener('keydown', record('keydown'));
  keys.addEventListener('keyup', record('keyup'));
  const repeats = () => seen.filter((event) => event.repeat);
  return { keys, seen, repeats };
}

v.beforeEach(() => {
  v.vi.useFakeTimers({ now: 0 });
});
v.afterEach(() => {
  v.vi.useRealTimers();
});

v.describe('Roku key repeat', () => {
  v.it('repeats a handled Down at 400 ms, then every 110 ms', () => {
    const { keys, seen, repeats } = setup();
    v.expect(keys.dispatch('down', true)).toBe(true);
    v.expect(seen).toEqual([
      { type: 'keydown', key: 'ArrowDown', repeat: false, at: 0 },
    ]);
    v.expect(v.vi.getTimerCount()).toBe(1);

    v.vi.advanceTimersByTime(399);
    v.expect(repeats()).toHaveLength(0);
    v.vi.advanceTimersByTime(1);
    v.expect(repeats().map((event) => event.at)).toEqual([400]);
    v.vi.advanceTimersByTime(110 * 4);
    v.expect(repeats().map((event) => event.at)).toEqual([
      400, 510, 620, 730, 840,
    ]);
    v.expect(
      repeats().every(
        (event) => event.type === 'keydown' && event.key === 'ArrowDown',
      ),
    ).toBe(true);
    // One timer at a time, never more.
    v.expect(v.vi.getTimerCount()).toBe(1);
  });

  v.it('stops at the release, and the keyup follows', () => {
    const { keys, seen } = setup();
    keys.dispatch('down', true);
    v.vi.advanceTimersByTime(600);
    const before = seen.length;
    keys.dispatch('down', false);
    v.expect(v.vi.getTimerCount()).toBe(0);
    v.expect(seen.slice(before)).toEqual([
      { type: 'keyup', key: 'ArrowDown', repeat: false, at: 600 },
    ]);
    v.vi.advanceTimersByTime(2000);
    v.expect(seen.slice(before)).toHaveLength(1);
  });

  v.it('stops when a repeat is not consumed (a list end)', () => {
    let room = 3;
    const { keys, repeats } = setup(undefined, (event) =>
      event.repeat ? room-- > 0 : true,
    );
    keys.dispatch('down', true);
    v.vi.advanceTimersByTime(400 + 110 * 3);
    v.expect(repeats()).toHaveLength(4);
    // The fourth repeat went unconsumed: nothing is left to repeat.
    v.expect(v.vi.getTimerCount()).toBe(0);
    v.vi.advanceTimersByTime(2000);
    v.expect(repeats()).toHaveLength(4);
    // Its release still reaches the app, and a new press starts again.
    keys.dispatch('down', false);
    room = 10;
    keys.dispatch('down', true);
    v.expect(v.vi.getTimerCount()).toBe(1);
    v.vi.advanceTimersByTime(400);
    v.expect(repeats()).toHaveLength(5);
  });

  v.it('does not arm for a press nothing consumed', () => {
    const { keys, repeats } = setup(undefined, () => false);
    v.expect(keys.dispatch('up', true)).toBe(false);
    v.expect(v.vi.getTimerCount()).toBe(0);
    v.vi.advanceTimersByTime(2000);
    v.expect(repeats()).toHaveLength(0);
  });

  v.it('releaseAll and dispose stop the repeat', () => {
    const first = setup();
    first.keys.dispatch('left', true);
    v.vi.advanceTimersByTime(450);
    first.keys.releaseAll();
    v.expect(v.vi.getTimerCount()).toBe(0);
    v.vi.advanceTimersByTime(2000);
    v.expect(first.repeats()).toHaveLength(1);
    // The release of a key that was forgotten is not the app's.
    v.expect(first.keys.dispatch('left', false)).toBe(false);
    v.expect(first.seen.filter((event) => event.type === 'keyup')).toEqual([]);

    const second = setup();
    second.keys.dispatch('right', true);
    v.vi.advanceTimersByTime(450);
    second.keys.dispose();
    v.expect(v.vi.getTimerCount()).toBe(0);
    v.vi.advanceTimersByTime(2000);
    v.expect(second.repeats()).toHaveLength(1);
    // A disposed source raises nothing and arms nothing.
    v.expect(second.keys.dispatch('right', true)).toBe(false);
    v.expect(v.vi.getTimerCount()).toBe(0);
  });

  v.it('never repeats OK, Back or the media keys', () => {
    const { keys, repeats } = setup();
    for (const key of ['OK', 'back', 'play', 'fastforward', 'rewind']) {
      keys.dispatch(key, true);
      v.expect(v.vi.getTimerCount()).toBe(0);
      v.vi.advanceTimersByTime(2000);
      keys.dispatch(key, false);
    }
    v.expect(repeats()).toHaveLength(0);
  });

  v.it("takes the firmware's own repeat without doubling the cadence", () => {
    const { keys, repeats } = setup();
    keys.dispatch('down', true);
    v.vi.advanceTimersByTime(300);
    // A remote that repeats on its own sends another press while held.
    keys.dispatch('down', true);
    v.expect(repeats().map((event) => event.at)).toEqual([300]);
    v.expect(v.vi.getTimerCount()).toBe(1);
    // The timer restarted from it: the next repeat is one interval later,
    // not at the 400 ms the first press armed.
    v.vi.advanceTimersByTime(109);
    v.expect(repeats()).toHaveLength(1);
    v.vi.advanceTimersByTime(1);
    v.expect(repeats().map((event) => event.at)).toEqual([300, 410]);
    // Firmware repeats at the interval keep replacing the timer.
    v.vi.advanceTimersByTime(50);
    keys.dispatch('down', true);
    v.vi.advanceTimersByTime(100);
    keys.dispatch('down', true);
    v.expect(repeats().map((event) => event.at)).toEqual([300, 410, 460, 560]);
    v.expect(v.vi.getTimerCount()).toBe(1);
  });

  v.it("another key's press stops the first; only the newest repeats", () => {
    const { keys, seen } = setup();
    keys.dispatch('down', true);
    v.vi.advanceTimersByTime(500);
    keys.dispatch('right', true);
    v.expect(v.vi.getTimerCount()).toBe(1);
    v.vi.advanceTimersByTime(400 + 110);
    const after = seen.filter((event) => event.at > 500 && event.repeat);
    v.expect(after.map((event) => event.key)).toEqual([
      'ArrowRight',
      'ArrowRight',
    ]);
    // Down is still down: its release reaches the app and leaves Right's
    // repeat alone.
    keys.dispatch('down', false);
    v.expect(seen.at(-1)).toMatchObject({ type: 'keyup', key: 'ArrowDown' });
    v.expect(v.vi.getTimerCount()).toBe(1);
    keys.dispatch('right', false);
    v.expect(v.vi.getTimerCount()).toBe(0);

    // A non-repeating key stops the held arrow as well.
    keys.dispatch('up', true);
    v.vi.advanceTimersByTime(450);
    keys.dispatch('OK', true);
    v.expect(v.vi.getTimerCount()).toBe(0);
  });

  v.it('stops when a handler releases every key mid-repeat', () => {
    let keys!: RokuKeySource;
    // A repeat whose handler opens the keyboard dialog (anchor text.open).
    const fixture = setup(undefined, (event) => {
      if (event.repeat) keys.releaseAll();
      return true;
    });
    keys = fixture.keys;
    keys.dispatch('down', true);
    v.vi.advanceTimersByTime(400);
    v.expect(fixture.repeats()).toHaveLength(1);
    v.expect(v.vi.getTimerCount()).toBe(0);
  });

  v.it('holds no timer while no key is held', () => {
    const { keys } = setup();
    v.expect(v.vi.getTimerCount()).toBe(0);
    keys.dispatch('down', true);
    keys.dispatch('down', false);
    v.expect(v.vi.getTimerCount()).toBe(0);
    keys.dispatch('left', true);
    v.vi.advanceTimersByTime(1000);
    keys.dispatch('left', false);
    v.expect(v.vi.getTimerCount()).toBe(0);
    keys.dispatch('OK', true);
    keys.dispatch('OK', false);
    v.expect(v.vi.getTimerCount()).toBe(0);
  });

  v.it('takes its delay, interval and keys from the host options', () => {
    const { keys, repeats } = setup({
      delay: 250,
      interval: 50,
      keys: ['MediaFastForward'],
    });
    keys.dispatch('down', true);
    v.expect(v.vi.getTimerCount()).toBe(0);
    keys.dispatch('down', false);
    keys.dispatch('fastforward', true);
    v.vi.advanceTimersByTime(250 + 50 * 2);
    v.expect(repeats().map((event) => [event.key, event.at])).toEqual([
      ['MediaFastForward', 250],
      ['MediaFastForward', 300],
      ['MediaFastForward', 350],
    ]);
    keys.dispatch('fastforward', false);

    const off = setup(false);
    off.keys.dispatch('down', true);
    v.expect(v.vi.getTimerCount()).toBe(0);
    v.vi.advanceTimersByTime(2000);
    v.expect(off.repeats()).toHaveLength(0);
  });
});
