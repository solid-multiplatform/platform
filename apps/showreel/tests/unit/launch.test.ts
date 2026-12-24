/**
 * Launch parameters reach the app the same way on every target: as the
 * link the host passed (design 7.1).
 */
import * as v from 'vitest';
import {
  installServices,
  type LinksPort,
} from '@solid-multiplatform/platform/services';
import {
  defaultLaunch,
  parseLaunch,
  readLaunch,
} from '../../src/automation/launch';

v.describe('parseLaunch', () => {
  v.it('reads a web page URL query', () => {
    const params = parseLaunch(
      'http://localhost:5173/?route=%2Ftitle%2Ft0042%3Ffocus%3Dtitle.play&automation=1&seed=7&run=r1#x',
    );
    v.expect(params).toEqual({
      ...defaultLaunch,
      route: '/title/t0042?focus=title.play',
      automation: true,
      seed: 7,
      run: 'r1',
    });
  });

  v.it('reads the desktop argument vector', () => {
    v.expect(parseLaunch(['--', 'showreel://open?route=/browse']).route).toBe(
      '/browse',
    );
    const flags = parseLaunch(['--hud', '--seed=3', 'theme=light']);
    v.expect(flags.hud).toBe(true);
    v.expect(flags.seed).toBe(3);
    v.expect(flags.theme).toBe('light');
  });

  v.it('reads an Android or iOS launch link', () => {
    const params = parseLaunch(
      'showreel://open?route=%2Flabs&tour=smoke&motion=reduce&probe=1',
    );
    v.expect(params.route).toBe('/labs');
    v.expect(params.tour).toBe('smoke');
    v.expect(params.motion).toBe('reduce');
    v.expect(params.probe).toBe(true);
  });

  v.it('reads a Roku deep link', () => {
    const params = parseLaunch(
      'roku://deeplink?contentId=showreel&mediaType=special&route=%2Flab%2Fdiagnostics',
    );
    v.expect(params.route).toBe('/lab/diagnostics');
    v.expect(params.automation).toBe(false);
  });

  v.it('reads a record of key/value pairs', () => {
    const params = parseLaunch({
      route: '/search',
      automation: 'true',
      shotHoldMs: 800,
    });
    v.expect(params.route).toBe('/search');
    v.expect(params.automation).toBe(true);
    v.expect(params.shotHoldMs).toBe(800);
  });

  v.it(
    'keeps the defaults for nothing, and for values that do not parse',
    () => {
      v.expect(parseLaunch(null)).toEqual(defaultLaunch);
      v.expect(parseLaunch(undefined)).toEqual(defaultLaunch);
      v.expect(parseLaunch('https://example.test/')).toEqual(defaultLaunch);
      v.expect(
        parseLaunch(
          '?route=browse&seed=-4&theme=blue&motion=fast&automation=0&shotHoldMs=x&other=1',
        ),
      ).toEqual(defaultLaunch);
    },
  );
});

v.describe('readLaunch', () => {
  v.it("reads the links service's initial link", async () => {
    const links: LinksPort = {
      initial: () => 'showreel://open?route=%2Fsettings&automation=1',
      subscribe: () => () => {},
    };
    const uninstall = installServices({ links });
    try {
      const params = await readLaunch();
      v.expect(params.route).toBe('/settings');
      v.expect(params.automation).toBe(true);
    } finally {
      uninstall();
    }
  });
});
