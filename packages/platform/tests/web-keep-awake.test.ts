// The web keepAwake provider against a fake Screen Wake Lock API.
//
// A browser releases a screen wake lock by itself when the page is hidden
// (Screen Wake Lock spec, "release a wake lock" on visibility change) and
// fires `release` on its sentinel. While the app holds keepAwake the provider
// asks again when the page is shown, and after `set(false)` nothing of it is
// left attached.
import './setup.js';
import * as v from 'vitest';
import {
  keepAwake,
  tizenKeepAwake,
} from '../src/hosts/web-services/device.sync.js';

/** A sentinel as the browser hands it out: an EventTarget with release(). */
class FakeSentinel extends EventTarget {
  released = false;
  constructor(private readonly log: string[]) {
    super();
  }
  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    this.log.push('released');
    this.dispatchEvent(new Event('release'));
  }
  /** What the browser does when the page is hidden. */
  releaseByBrowser(): void {
    this.released = true;
    this.log.push('released by the browser');
    this.dispatchEvent(new Event('release'));
  }
}

const original = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
let log: string[];
let sentinels: FakeSentinel[];
let hidden = false;
let pendingRequests: ((sentinel: FakeSentinel) => void)[] | undefined;

const setHidden = (value: boolean) => {
  hidden = value;
  document.dispatchEvent(new Event('visibilitychange'));
};

/** Lets the provider's promise chains run. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

v.beforeEach(() => {
  log = [];
  sentinels = [];
  hidden = false;
  pendingRequests = undefined;
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request: (type: string) => {
        log.push('requested ' + type);
        // The browser refuses a hidden page.
        if (hidden)
          return Promise.reject(new DOMException('hidden', 'NotAllowedError'));
        const sentinel = new FakeSentinel(log);
        sentinels.push(sentinel);
        if (pendingRequests)
          return new Promise<FakeSentinel>((resolve) =>
            pendingRequests!.push(() => resolve(sentinel)),
          );
        return Promise.resolve(sentinel);
      },
    },
  });
});

v.afterEach(async () => {
  pendingRequests = undefined;
  await keepAwake.set(false);
  delete (document as { hidden?: boolean }).hidden;
  if (original) Object.defineProperty(navigator, 'wakeLock', original);
  else delete (navigator as { wakeLock?: unknown }).wakeLock;
});

v.test(
  'after the browser released the lock, set(true) asks again',
  async () => {
    await keepAwake.set(true);
    v.expect(log).toEqual(['requested screen']);
    sentinels[0]!.releaseByBrowser();
    await keepAwake.set(true);
    v.expect(log).toEqual([
      'requested screen',
      'released by the browser',
      'requested screen',
    ]);
  },
);

v.test(
  'hidden then shown while held: the lock is taken again without a call',
  async () => {
    await keepAwake.set(true);
    // The browser releases it as the page is hidden...
    setHidden(true);
    sentinels[0]!.releaseByBrowser();
    await settle();
    v.expect(log).toEqual(['requested screen', 'released by the browser']);
    // ...and the provider asks again once it is shown.
    setHidden(false);
    await settle();
    v.expect(log).toEqual([
      'requested screen',
      'released by the browser',
      'requested screen',
    ]);
    await keepAwake.set(false);
    v.expect(log.at(-1)).toBe('released');
    v.expect(sentinels[1]!.released).toBe(true);
  },
);

v.test(
  'set(true) while the page is hidden: the lock is taken when it is shown',
  async () => {
    // Playback starts in the background (the next episode, a cast session).
    setHidden(true);
    await keepAwake.set(true);
    v.expect(log).toEqual([]);
    setHidden(false);
    await settle();
    v.expect(log).toEqual(['requested screen']);
    await keepAwake.set(false);
    v.expect(log).toEqual(['requested screen', 'released']);
  },
);

v.test('nothing stays attached after set(false)', async () => {
  const add = v.vi.spyOn(document, 'addEventListener');
  const remove = v.vi.spyOn(document, 'removeEventListener');
  v.onTestFinished(() => {
    add.mockRestore();
    remove.mockRestore();
  });
  // Not held: nothing listens.
  v.expect(add).not.toHaveBeenCalled();
  await keepAwake.set(true);
  const attached = add.mock.calls.filter(
    ([type]) => type === 'visibilitychange',
  );
  v.expect(attached).toHaveLength(1);
  await keepAwake.set(false);
  v.expect(remove).toHaveBeenCalledWith('visibilitychange', attached[0]![1]);
  // Hidden and shown again: nobody asks for the lock.
  setHidden(true);
  setHidden(false);
  await settle();
  v.expect(log).toEqual(['requested screen', 'released']);
});

v.test('repeated calls hold one lock and release it once', async () => {
  await Promise.all([keepAwake.set(true), keepAwake.set(true)]);
  await keepAwake.set(true);
  await keepAwake.set(false);
  await keepAwake.set(false);
  v.expect(log).toEqual(['requested screen', 'released']);
});

v.test(
  'set(false) before the browser answered releases the lock it gives',
  async () => {
    pendingRequests = [];
    const asked = keepAwake.set(true);
    v.expect(log).toEqual(['requested screen']);
    await keepAwake.set(false);
    pendingRequests[0]!(sentinels[0]!);
    await asked;
    await settle();
    v.expect(log).toEqual(['requested screen', 'released']);
  },
);

v.test('a refused request leaves nothing held or attached', async () => {
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request: () =>
        Promise.reject(new DOMException('denied', 'NotAllowedError')),
    },
  });
  const add = v.vi.spyOn(document, 'addEventListener');
  const remove = v.vi.spyOn(document, 'removeEventListener');
  v.onTestFinished(() => {
    add.mockRestore();
    remove.mockRestore();
  });
  await v.expect(keepAwake.set(true)).rejects.toMatchObject({
    name: 'NotAllowedError',
  });
  const attached = add.mock.calls.filter(
    ([type]) => type === 'visibilitychange',
  );
  for (const [, listener] of attached)
    v.expect(remove).toHaveBeenCalledWith('visibilitychange', listener);
});

v.test("Tizen: the TV's screen saver is off while held", async () => {
  const calls: unknown[] = [];
  const port = tizenKeepAwake({
    AppCommonScreenSaverState: { SCREEN_SAVER_OFF: 0, SCREEN_SAVER_ON: 1 },
    setScreenSaver(state, onSuccess) {
      calls.push(state);
      onSuccess?.();
    },
  });
  await port.set(true);
  await port.set(false);
  v.expect(calls).toEqual([0, 1]);
  const failing = tizenKeepAwake({
    AppCommonScreenSaverState: { SCREEN_SAVER_OFF: 0, SCREEN_SAVER_ON: 1 },
    setScreenSaver(_state, _onSuccess, onError) {
      onError?.(new Error('refused'));
    },
  });
  await v.expect(failing.set(true)).rejects.toThrow('refused');
});
