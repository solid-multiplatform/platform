// The services a browser host installs: on a TV's browser the phone-only ones
// (haptics, orientation, systemBars) are absent, so the SDK reports them
// unavailable; on the web they stay.
import { afterEach, expect, test } from 'vitest';
import { createWebHost } from '../../src/hosts/web.js';
import { serviceAvailable, type ServiceName } from '../../src/sdk/registry.js';

const phoneOnly: ServiceName[] = ['haptics', 'orientation', 'systemBars'];
// Still installed on a TV: a sample of the rest.
const kept: ServiceName[] = ['keepAwake', 'colorScheme', 'lifecycle', 'links'];

let stop: (() => void) | void;
afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.innerHTML = '';
});

/** Launches the host and reads availability while it runs. */
function availability(target: 'web' | 'tizen' | 'webos' | 'vizio' | 'ps4') {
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
      [...phoneOnly, ...kept].map((name) => [name, serviceAvailable(name)]),
    );
    return () => {};
  });
  return seen;
}

test.each(['tizen', 'webos', 'vizio', 'ps4'] as const)(
  '%s reports the phone-only services unavailable',
  (target) => {
    const seen = availability(target);
    for (const name of phoneOnly) expect(seen[name]).toBe('unavailable');
    for (const name of kept) expect(seen[name]).toBe('available');
  },
);

test('the web keeps them', () => {
  const seen = availability('web');
  for (const name of [...phoneOnly, ...kept])
    expect(seen[name]).toBe('available');
});
