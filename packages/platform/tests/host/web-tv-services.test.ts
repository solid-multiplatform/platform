// The services a browser host installs. On a TV's browser the phone-only ones
// (haptics, orientation, systemBars) are absent, so the SDK reports them
// unavailable. Haptics and keepAwake follow the browser's API: a service the
// browser cannot perform is not installed, rather than doing nothing or
// throwing on use.
import { afterEach, expect, test, vi } from 'vitest';
import { createWebHost } from '../../src/hosts/web.js';
import {
  loadService,
  serviceAvailable,
  type ServiceName,
} from '../../src/sdk/registry.js';

const phoneOnly: ServiceName[] = ['haptics', 'orientation', 'systemBars'];
// Installed on every browser: a sample.
const kept: ServiceName[] = ['colorScheme', 'lifecycle', 'links'];
const targets = ['web', 'tizen', 'webos', 'vizio', 'ps4'] as const;

let stop: (() => void) | void;
afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  for (const name of ['wakeLock', 'vibrate'])
    delete (navigator as unknown as Record<string, unknown>)[name];
});

/** A browser with these APIs. */
function browser(apis: {
  wakeLock?: boolean;
  vibrate?: boolean;
  pointer?: 'coarse' | 'fine';
  tizen?: (state: unknown) => void;
}) {
  if (apis.wakeLock)
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: () => Promise.reject(new Error('not in this test')) },
    });
  if (apis.vibrate)
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: () => true,
    });
  if (apis.pointer)
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === `(pointer: ${apis.pointer})`,
    }));
  const onState = apis.tizen;
  if (onState)
    vi.stubGlobal('webapis', {
      appcommon: {
        AppCommonScreenSaverState: { SCREEN_SAVER_OFF: 0, SCREEN_SAVER_ON: 1 },
        setScreenSaver: (state: unknown, done: () => void) => {
          onState(state);
          done();
        },
      },
    });
}

/** Launches the host and reads availability while it runs. */
function availability(target: (typeof targets)[number]) {
  const root = document.body.appendChild(document.createElement('div'));
  let seen: Record<string, string> = {};
  stop = createWebHost(
    // The TV's stage binding needs a real window size: not under test here.
    { target, root, viewport: () => ({ dispose() {} }) },
    () => {
      throw new Error('no renderer is created in this test');
    },
  ).launch(() => {
    seen = Object.fromEntries(
      [...phoneOnly, ...kept, 'keepAwake'].map((name) => [
        name,
        serviceAvailable(name as ServiceName),
      ]),
    );
    return () => {};
  });
  return seen;
}

test.each(['tizen', 'webos', 'vizio', 'ps4'] as const)(
  '%s reports the phone-only services unavailable',
  (target) => {
    browser({ wakeLock: true, vibrate: true, pointer: 'coarse' });
    const seen = availability(target);
    for (const name of phoneOnly) expect(seen[name]).toBe('unavailable');
    for (const name of kept) expect(seen[name]).toBe('available');
  },
);

test('a phone browser with a vibration motor keeps them', () => {
  browser({ vibrate: true, pointer: 'coarse' });
  const seen = availability('web');
  for (const name of [...phoneOnly, ...kept])
    expect(seen[name]).toBe('available');
});

test('haptics needs navigator.vibrate on a touch screen', () => {
  // Safari: no Vibration API.
  browser({ pointer: 'coarse' });
  expect(availability('web').haptics).toBe('unavailable');
  stop?.();
  // A desktop browser has the API and no motor.
  browser({ vibrate: true, pointer: 'fine' });
  const seen = availability('web');
  expect(seen.haptics).toBe('unavailable');
  expect(seen.orientation).toBe('available');
});

test.each(targets)(
  '%s: keepAwake follows the Screen Wake Lock API',
  (target) => {
    expect(availability(target).keepAwake).toBe('unavailable');
    stop?.();
    browser({ wakeLock: true });
    expect(availability(target).keepAwake).toBe('available');
  },
);

test("tizen: keepAwake turns the TV's screen saver off, ahead of the wake lock", async () => {
  const states: unknown[] = [];
  browser({ tizen: (state) => states.push(state) });
  expect(availability('tizen').keepAwake).toBe('available');
  stop?.();
  browser({ wakeLock: true, tizen: (state) => states.push(state) });
  availability('tizen');
  const port = await loadService('keepAwake');
  await port.set(true);
  await port.set(false);
  expect(states).toEqual([0, 1]);
  // Only Tizen's own browser has the switch.
  stop?.();
  delete (navigator as { wakeLock?: unknown }).wakeLock;
  expect(availability('webos').keepAwake).toBe('unavailable');
});
