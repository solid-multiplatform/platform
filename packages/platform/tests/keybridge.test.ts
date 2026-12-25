// KeyBridge: a native host's presses as key events. Only the arrows repeat
// (a held OK or Menu is one key-down and one key-up), modifiers ride on every
// event, a host with native repeats raises them itself, and no timer outlives
// a press.
import * as v from 'vitest';
import {
  ALT,
  CTRL,
  KeyBridge,
  META,
  SHIFT,
  type KeyBridgeEvent,
} from '../src/hosts/nativescript/KeyBridge.js';

function record(bridge: KeyBridge) {
  const events: KeyBridgeEvent[] = [];
  bridge.addEventListener('keydown', (e) => events.push(e));
  bridge.addEventListener('keyup', (e) => events.push(e));
  return events;
}

const summary = (events: KeyBridgeEvent[]) =>
  events.map((e) => `${e.type} ${e.key}${e.repeat ? ' repeat' : ''}`);

v.describe('KeyBridge', () => {
  v.beforeEach(() => {
    v.vi.useFakeTimers();
  });
  v.afterEach(() => {
    v.vi.useRealTimers();
  });

  v.it('a held Enter is one key-down and one key-up', () => {
    const bridge = new KeyBridge();
    const events = record(bridge);
    bridge.down('Enter');
    v.expect(v.vi.getTimerCount()).toBe(0);
    v.vi.advanceTimersByTime(1000);
    bridge.up('Enter');
    v.expect(summary(events)).toEqual(['keydown Enter', 'keyup Enter']);
  });

  v.it('a held arrow repeats after the delay, then every interval', () => {
    const bridge = new KeyBridge();
    const events = record(bridge);
    bridge.down('ArrowDown');
    v.vi.advanceTimersByTime(1000);
    const downs = events.filter((e) => e.type === 'keydown');
    v.expect(downs.length).toBe(1 + 1 + Math.floor((1000 - 400) / 80));
    v.expect(downs[0]!.repeat).toBe(false);
    v.expect(downs.slice(1).every((e) => e.repeat)).toBe(true);
    bridge.up('ArrowDown');
    v.expect(v.vi.getTimerCount()).toBe(0);
  });

  v.it('Backspace (Menu, Back) does not repeat', () => {
    const bridge = new KeyBridge();
    const events = record(bridge);
    bridge.down('Backspace');
    v.vi.advanceTimersByTime(1000);
    bridge.up('Backspace');
    v.expect(summary(events)).toEqual(['keydown Backspace', 'keyup Backspace']);
  });

  v.it('repeatKeys chooses the keys that repeat', () => {
    const bridge = new KeyBridge({ repeatKeys: ['Enter'] });
    const events = record(bridge);
    bridge.down('ArrowDown');
    bridge.down('Enter');
    v.vi.advanceTimersByTime(400);
    v.expect(summary(events)).toEqual([
      'keydown ArrowDown',
      'keydown Enter',
      'keydown Enter repeat',
    ]);
    bridge.releaseAll();
    v.expect(v.vi.getTimerCount()).toBe(0);
  });

  v.it('carries the modifiers held with the key', () => {
    const bridge = new KeyBridge();
    const events = record(bridge);
    bridge.down('Tab', 9, SHIFT);
    v.expect(events[0]!.shiftKey).toBe(true);
    v.expect(events[0]!.ctrlKey).toBe(false);
    v.expect(events[0]!.altKey).toBe(false);
    v.expect(events[0]!.metaKey).toBe(false);
    bridge.up('Tab', 9);
    // The key-up reports what the press held.
    v.expect(events[1]!.shiftKey).toBe(true);

    bridge.tap('s', 83, CTRL | META);
    v.expect([events[2]!.ctrlKey, events[2]!.metaKey]).toEqual([true, true]);
    v.expect([events[2]!.shiftKey, events[2]!.altKey]).toEqual([false, false]);
    bridge.down('ArrowLeft', 37, ALT);
    v.vi.advanceTimersByTime(400);
    v.expect(events[events.length - 1]!.repeat).toBe(true);
    v.expect(events[events.length - 1]!.altKey).toBe(true);
    bridge.up('ArrowLeft');
  });

  v.it('raiseRepeat raises one repeat for a held key, with no timer', () => {
    const bridge = new KeyBridge({ repeatDelay: 0 });
    const events = record(bridge);
    bridge.down('ArrowRight');
    v.expect(v.vi.getTimerCount()).toBe(0);
    v.expect(bridge.raiseRepeat('ArrowRight')).toBe(true);
    v.expect(bridge.raiseRepeat('Enter')).toBe(true); // not down: nothing
    bridge.up('ArrowRight');
    v.expect(summary(events)).toEqual([
      'keydown ArrowRight',
      'keydown ArrowRight repeat',
      'keyup ArrowRight',
    ]);
    v.expect(events[1]!.keyCode).toBe(39);
    v.expect(v.vi.getTimerCount()).toBe(0);
  });

  v.it('raiseRepeat returns false when a listener consumed the repeat', () => {
    const bridge = new KeyBridge({ repeatDelay: 0 });
    bridge.addEventListener('keydown', (e) => {
      if (e.repeat) e.preventDefault();
    });
    bridge.down('ArrowUp');
    v.expect(bridge.raiseRepeat('ArrowUp')).toBe(false);
    bridge.up('ArrowUp');
  });

  v.it(
    'hold is a press with no repeat timer, whose repeats the host raises',
    () => {
      // A bridge that repeats held arrows itself: a touch surface's glide
      // steps in its own rhythm on it all the same.
      const bridge = new KeyBridge();
      const events = record(bridge);
      v.expect(bridge.hold('ArrowRight', undefined, SHIFT)).toBe(true);
      v.expect(v.vi.getTimerCount()).toBe(0);
      v.vi.advanceTimersByTime(1000);
      v.expect(bridge.isDown('ArrowRight')).toBe(true);
      bridge.raiseRepeat('ArrowRight');
      bridge.up('ArrowRight');
      v.expect(summary(events)).toEqual([
        'keydown ArrowRight',
        'keydown ArrowRight repeat',
        'keyup ArrowRight',
      ]);
      v.expect(events.every((e) => e.shiftKey && e.keyCode === 39)).toBe(true);
      // A press that starts over with `down` repeats on the timer again, and
      // one held over a timed press stops its timer.
      bridge.hold('ArrowLeft');
      bridge.down('ArrowLeft');
      v.expect(v.vi.getTimerCount()).toBe(1);
      bridge.hold('ArrowLeft');
      v.expect(v.vi.getTimerCount()).toBe(0);
      bridge.up('ArrowLeft');
    },
  );

  v.it(
    'stopImmediatePropagation keeps the event from later listeners and the target',
    () => {
      const target = { dispatchEvent: v.vi.fn(() => true) };
      const bridge = new KeyBridge({ target });
      const later = v.vi.fn();
      bridge.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopImmediatePropagation();
      });
      bridge.addEventListener('keydown', later);
      v.expect(bridge.tap('Escape')).toBe(false);
      v.expect(later).not.toHaveBeenCalled();
      v.expect(target.dispatchEvent).toHaveBeenCalledTimes(1); // the keyup only
      v.expect(bridge.tap('Enter')).toBe(true);
      v.expect(later).toHaveBeenCalledTimes(1);
    },
  );
});
