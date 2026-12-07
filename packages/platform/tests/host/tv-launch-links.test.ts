import { afterEach, expect, it, vi } from 'vitest';
import { tvLaunchLinks } from '../../src/hosts/tv-launch-links.js';

afterEach(() => vi.unstubAllGlobals());

it('reads a Smart Hub payload at launch and a later Tizen app-control URI', () => {
  let request: { uri?: string; data?: { key: string; value: string[] }[] } = {
    data: [
      {
        key: 'PAYLOAD',
        value: [JSON.stringify({ values: JSON.stringify({ videoIdx: 12 }) })],
      },
    ],
  };
  vi.stubGlobal('tizen', {
    application: {
      getCurrentApplication: () => ({
        getRequestedAppControl: () => ({ appControl: request }),
      }),
    },
  });
  const service = tvLaunchLinks('tizen');
  expect(service.port.initial()).toBe('tizen://deeplink?videoIdx=12');
  const changed = vi.fn();
  service.port.subscribe(changed);
  request = { uri: 'sona://watch/24' };
  window.dispatchEvent(new Event('appcontrol'));
  expect(changed).toHaveBeenCalledWith('sona://watch/24');
  service.dispose();
  window.dispatchEvent(new Event('appcontrol'));
  expect(changed).toHaveBeenCalledTimes(1);
});

it('keeps a webOS launch until a consumer listens and delivers each relaunch', () => {
  vi.stubGlobal('PalmSystem', {
    launchParams: JSON.stringify({ url: 'sona://watch/4' }),
  });
  const service = tvLaunchLinks('webos');
  expect(service.port.initial()).toBe('sona://watch/4');
  const changed = vi.fn();
  const off = service.port.subscribe(changed);
  document.dispatchEvent(
    new CustomEvent('webOSLaunch', { detail: { url: 'sona://watch/4' } }),
  );
  document.dispatchEvent(
    new CustomEvent('webOSRelaunch', { detail: { page: 'recent shows' } }),
  );
  expect(changed.mock.calls).toEqual([
    ['webos://deeplink?page=recent%20shows'],
  ]);
  off();
  document.dispatchEvent(
    new CustomEvent('webOSRelaunch', { detail: { url: 'sona://next' } }),
  );
  expect(service.port.initial()).toBe('sona://next');
  service.dispose();
});

it('preserves browser navigation when no native launch parameters exist', () => {
  const service = tvLaunchLinks('webos');
  expect(service.port.initial()).toBe(location.href);
  const changed = vi.fn();
  service.port.subscribe(changed);
  window.dispatchEvent(new Event('popstate'));
  expect(changed).toHaveBeenCalledWith(location.href);
  service.dispose();
});
