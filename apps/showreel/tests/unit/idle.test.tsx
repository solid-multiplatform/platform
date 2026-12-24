/**
 * Rule 5: without `automation=1` the app adds nothing that runs while a
 * scene is idle: no global, no link subscription, no frame listener. With
 * it, one subscription, gone when the app is.
 */
import * as v from 'vitest';
import { getRenderer } from '@solid-multiplatform/platform';
import {
  installServices,
  type LinksPort,
} from '@solid-multiplatform/platform/services';
import App from '../../src/app';
import { mount, profile, until } from './harness';

function fakeLinks(initial: string | null) {
  const unsubscribe = v.vi.fn();
  const subscribe = v.vi.fn((_listener: (link: string) => void) => unsubscribe);
  const links: LinksPort = { initial: () => initial, subscribe };
  return { links, subscribe, unsubscribe };
}

function frameListeners() {
  const renderer = getRenderer() as unknown as {
    on(event: string, listener: () => void): void;
  };
  const on = v.vi.spyOn(renderer, 'on');
  return {
    count: () =>
      on.mock.calls.filter(
        ([event]) => event === 'frameTick' || event === 'idle',
      ).length,
    restore: () => on.mockRestore(),
  };
}

v.test('without automation the app installs nothing', async () => {
  const fake = fakeLinks('showreel://open?route=%2Flabs');
  const uninstall = installServices({ links: fake.links });
  const frames = frameListeners();
  const log = v.vi.spyOn(console, 'log');
  const mounted = mount(() => <App />, { profile: profile('desktop-odd') });
  try {
    await until(() => mounted.node('labs.diagnostics')?.focused === true);
    v.expect(globalThis.__showreel).toBeUndefined();
    v.expect(fake.subscribe).not.toHaveBeenCalled();
    v.expect(frames.count()).toBe(0);
    v.expect(
      log.mock.calls.filter(([line]) => String(line).startsWith('APP_')),
    ).toEqual([]);
  } finally {
    mounted.dispose();
    log.mockRestore();
    frames.restore();
    uninstall();
  }
});

v.test(
  'with automation=1 the app subscribes once, until it is gone',
  async () => {
    const fake = fakeLinks('showreel://open?route=%2Flabs&automation=1&run=t1');
    const uninstall = installServices({ links: fake.links });
    const frames = frameListeners();
    const lines: string[] = [];
    const log = v.vi
      .spyOn(console, 'log')
      .mockImplementation((line: unknown) => {
        lines.push(String(line));
      });
    const mounted = mount(() => <App />, { profile: profile('desktop-odd') });
    try {
      await until(() => mounted.node('labs.diagnostics')?.focused === true);
      await until(() => fake.subscribe.mock.calls.length > 0);
      v.expect(fake.subscribe).toHaveBeenCalledTimes(1);
      v.expect(globalThis.__showreel).toBeDefined();
      v.expect(globalThis.__showreel!.state().route.path).toBe('/labs');
      v.expect(frames.count()).toBe(0);
      v.expect(
        lines.some((line) => line.startsWith('APP_EVENT {"v":1,"run":"t1",')),
      ).toBe(true);

      // An `op=` link runs a command and answers it.
      fake.subscribe.mock.calls[0]![0](
        'showreel://cmd?op=go&route=%2Flab%2Fmotion',
      );
      await until(() => mounted.node('lab:motion') !== undefined);
      await until(() => lines.some((line) => line.startsWith('APP_RESULT')));
      v.expect(lines.find((line) => line.startsWith('APP_RESULT'))).toContain(
        '"step":"cmd:1","ok":true',
      );
    } finally {
      mounted.dispose();
      log.mockRestore();
      frames.restore();
      uninstall();
    }
    v.expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
    v.expect(globalThis.__showreel).toBeUndefined();
  },
);
