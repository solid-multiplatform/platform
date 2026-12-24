// Instant Resume: a key held as the app is suspended never sends its release
// to the app, so the suspend handler forgets the held keys and stops the
// host's key repeat (hosts/roku/services.ts, hosts/roku/keys.ts).
import { afterEach, expect, test, vi } from 'vitest';
import { createKeySource } from '../../hosts/roku/keys.js';
import { rokuServices } from '../../hosts/roku/services.js';

vi.mock('@roku-sdk/rsg-ts/runtime', () => ({
  getAppInfo: () => ({
    getManifestValue: (key: string) =>
      key === 'sdk_instant_resume' ? '1' : '',
  }),
  getDeviceInfo: () => undefined,
  getRegistry: () => Promise.reject(new Error('no registry in this test')),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('suspend stops a held key repeating and forgets its release', async () => {
  vi.useFakeTimers({ now: 0 });
  let suspend: (() => void) | null = null;
  const api = {
    setSuspendHandler: (handler: (() => void) | null) => (suspend = handler),
    setResumeHandler() {},
    completeSuspend: vi.fn(),
    completeResume() {},
  };
  vi.stubGlobal('roku', { getRuntimeSingleton: () => Promise.resolve(api) });

  const keys = createKeySource();
  const seen: string[] = [];
  keys.addEventListener('keydown', (event) => {
    seen.push('down' + (event.repeat ? ' repeat' : ''));
    event.preventDefault?.();
  });
  keys.addEventListener('keyup', () => seen.push('up'));
  const providers = rokuServices('app', keys) as unknown as {
    lifecycle(): Promise<{ active(): boolean }>;
  };
  const lifecycle = await providers.lifecycle();

  keys.dispatch('down', true);
  vi.advanceTimersByTime(400);
  expect(seen).toEqual(['down', 'down repeat']);
  expect(vi.getTimerCount()).toBe(1);

  suspend!();
  expect(lifecycle.active()).toBe(false);
  expect(api.completeSuspend).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(2000);
  // The release went to whatever had the remote while the app was away.
  expect(keys.dispatch('down', false)).toBe(false);
  expect(seen).toEqual(['down', 'down repeat']);
});
