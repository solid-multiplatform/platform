/**
 * The web host's services, observed in a real browser.
 *
 * The host is launched as an app's entry launches it (`createWebHost`, here
 * with no renderer: no scene is needed), so each service is the provider the
 * web target really installs. The browser is driven from outside the page
 * through the commands of ./service-commands.ts: offline and online, the
 * system colour scheme, reduced motion and contrast, a granted permission, a
 * routed request; the keyboard through Vitest's `userEvent`.
 *
 * Each probe throws when the service misbehaves. It runs twice: on the web
 * host's provider, where it must pass, and on a broken twin, a provider of the
 * same shape that does nothing or answers constants, where it must fail. A
 * probe that passes on its twin cannot tell a working service from a dead
 * one, and fails the suite.
 *
 * A probe the engine cannot drive is skipped there with its reason; the
 * `browser` job of test.yml runs this file in Chromium, Firefox and WebKit.
 * Not probed here: lifecycle (a headless browser's page cannot be hidden
 * from outside), sensors (DevTools' sensor overrides do not reach the test
 * frame's `devicemotion`), haptics and keepAwake (nothing in the page can
 * observe a motor or a screen lock; keepAwake's provider is tested against a
 * fake API in tests/web-keep-awake.test.ts), speech (nothing in the page
 * hears what the synthesizer says; the announcer drives its provider over a
 * fake Web Speech API in tests/announcer-speech-errors.spec.ts), and the
 * services that need a person: share, openExternal, orientation,
 * notifications, media and files.
 *
 * Every probe below runs with its twin in Chromium:
 * feature-matrix verifies on web: settings, connectivity, colorScheme, preferences, keyEvents, systemBars, links, request, clipboard, memory, battery, deviceInfo, locale, mediaCapabilities
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { commands, server, userEvent } from 'vitest/browser';
import type {} from './service-commands.js';
import { createWebHost } from '../../src/hosts/web.js';
import {
  applySystemBarStyle,
  batteryState,
  deviceInfo,
  deviceMemory,
} from '../../src/sdk/device.js';
import { createI18n, useHighContrast } from '../../src/sdk/i18n.js';
import {
  bindPreferences,
  wantsReducedMotion,
} from '../../src/sdk/preferences.js';
import {
  installServices,
  loadService,
  serviceAvailable,
  type ServiceName,
  type ServiceProviders,
} from '../../src/sdk/registry.js';
import { createShortcuts } from '../../src/sdk/shortcuts.js';

const engine = server.browser;
const chromiumOnly = (why: string) =>
  engine === 'chromium' ? undefined : `${why} (Chromium only)`;
// Verified in Chromium and Firefox; WebKit cannot run where this suite was
// written, and a driver that misbehaved there could stall the job.
const notWebKit = (driver: string) =>
  engine === 'webkit' ? `${driver} is unverified in WebKit` : undefined;
// The codecs the mediaCapabilities probe can expect a browser to take.
const commonVideo = [
  'video/mp4; codecs="avc1.42E01E"',
  'video/webm; codecs="vp9"',
].filter(
  (codec) =>
    typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(codec),
);

/** Waits until `ready()` holds; throws after `ms`. */
async function until(ready: () => boolean, what: string, ms = 2000) {
  const end = performance.now() + ms;
  while (!ready()) {
    if (performance.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Lets late events arrive, so that a second call would be seen. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 150));

interface Probe<K extends ServiceName> {
  /** Why this engine cannot drive the probe: it is skipped there. */
  skip?: string | undefined;
  /** Same shape as the port; does nothing or answers constants. */
  twin: ServiceProviders[K];
  /**
   * Throws when `port`, installed as the app's service, misbehaves. Probes
   * that call an SDK function reach the port through the registry.
   */
  run(port: ServiceProviders[K]): Promise<void>;
}

const probes: { [K in ServiceName]?: Probe<K> } = {
  settings: {
    twin: {
      get: async () => null,
      set: async () => {},
      remove: async () => {},
    },
    async run(store) {
      const key = 'probe-' + Math.random().toString(36).slice(2);
      try {
        await store.set(key, 'kept');
        expect(await store.get(key)).toBe('kept');
        // Under the host's namespace (`app` by default).
        expect(localStorage.getItem('app:' + key)).toBe('kept');
        await store.remove(key);
        expect(await store.get(key)).toBeNull();
        expect(localStorage.getItem('app:' + key)).toBeNull();
      } finally {
        localStorage.removeItem('app:' + key);
      }
    },
  },

  connectivity: {
    skip: notWebKit("Playwright's offline emulation"),
    twin: { online: () => true, subscribe: () => () => {} },
    async run(port) {
      // What `online()` says when each event arrives.
      const heard: [event: boolean, online: boolean][] = [];
      const stop = port.subscribe((online) =>
        heard.push([online, port.online()]),
      );
      try {
        expect(port.online()).toBe(true);
        await commands.blinkOffline(300);
        await until(() => heard.length > 1, 'the offline and online events');
        await quiet();
        expect(heard).toEqual([
          [false, false],
          [true, true],
        ]);
      } finally {
        stop();
      }
    },
  },

  colorScheme: {
    skip: notWebKit("Playwright's colour scheme emulation"),
    twin: { current: () => 'light', subscribe: () => () => {} },
    async run(port) {
      const heard: string[] = [];
      await commands.emulateMedia({ colorScheme: 'light' });
      const stop = port.subscribe((scheme) => heard.push(scheme));
      try {
        expect(port.current()).toBe('light');
        await commands.emulateMedia({ colorScheme: 'dark' });
        await until(() => heard.length > 0, 'the change to dark');
        expect(port.current()).toBe('dark');
        await commands.emulateMedia({ colorScheme: 'light' });
        await until(() => heard.length > 1, 'the change to light');
        expect(port.current()).toBe('light');
        await quiet();
        expect(heard).toEqual(['dark', 'light']);
      } finally {
        stop();
        await commands.emulateMedia({ colorScheme: null });
      }
    },
  },

  preferences: {
    skip: notWebKit("Playwright's reduced-motion emulation"),
    // Reads the setting, and does not tell of a change.
    twin: {
      get: () => ({
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      }),
      subscribe: () => () => {},
    },
    async run(port) {
      // Through the binding every app gets from `mountApp`: the framework's
      // own signals follow the system while the page runs.
      await commands.emulateMedia({ reducedMotion: 'no-preference' });
      const unbind = bindPreferences();
      try {
        expect(port.get().reducedMotion).toBe(false);
        expect(wantsReducedMotion()).toBe(false);
        await commands.emulateMedia({ reducedMotion: 'reduce' });
        await until(() => wantsReducedMotion(), 'reduced motion on');
        expect(port.get().reducedMotion).toBe(true);
        await commands.emulateMedia({ reducedMotion: 'no-preference' });
        await until(() => !wantsReducedMotion(), 'reduced motion off');
        // A browser does not tell a page the system's text size.
        expect(port.get().textScale).toBeUndefined();
        if (engine === 'chromium') {
          await commands.emulateMedia({ contrast: 'more' });
          await until(() => useHighContrast(), 'more contrast');
          await commands.emulateMedia({ contrast: 'no-preference' });
          await until(() => !useHighContrast(), 'standard contrast');
        }
      } finally {
        unbind();
        await commands.emulateMedia({ reducedMotion: null, contrast: null });
      }
    },
  },

  keyEvents: {
    twin: { target: () => new EventTarget(), primaryModifier: () => 'ctrl' },
    async run() {
      // Without a target, shortcuts listen where keyEvents delivers keys.
      const heard: string[] = [];
      const layer = createShortcuts([
        { combo: 'Mod+K', handler: () => void heard.push('Mod+K') },
      ]);
      try {
        // `Mod` is Command on Apple keyboards and Control elsewhere.
        const mac = /Mac|iPhone|iPad/.test(navigator.platform);
        await userEvent.keyboard(
          mac ? '{Meta>}k{/Meta}' : '{Control>}k{/Control}',
        );
        expect(heard).toEqual(['Mod+K']);
      } finally {
        layer.dispose();
      }
    },
  },

  systemBars: {
    twin: { apply: () => () => {} },
    async run() {
      const meta = () =>
        document.head.querySelector<HTMLMetaElement>(
          'meta[name="theme-color"]',
        );
      meta()?.remove();
      // No tag yet: one is added, and removed with the style.
      let withdraw = applySystemBarStyle({ statusBar: { color: 0x123456ff } });
      expect(meta()?.content).toBe('#123456');
      withdraw();
      expect(meta()).toBeNull();
      // The page's own tag: its colour comes back.
      const own = document.head.appendChild(document.createElement('meta'));
      own.name = 'theme-color';
      own.content = '#000000';
      try {
        withdraw = applySystemBarStyle({ statusBar: { color: 0xa0b0c0ff } });
        expect(meta()?.content).toBe('#a0b0c0');
        withdraw();
        expect(meta()?.content).toBe('#000000');
      } finally {
        own.remove();
      }
    },
  },

  links: {
    twin: { initial: () => null, subscribe: () => () => {} },
    async run(port) {
      const start = location.href;
      expect(port.initial()).toBe(start);
      const heard: string[] = [];
      const stop = port.subscribe((link) => heard.push(link));
      try {
        // A fragment navigation raises popstate and hashchange: one link.
        location.hash = '#probe-link';
        await until(() => heard.length > 0, 'the link');
        await quiet();
        expect(heard).toEqual([location.href]);
        expect(location.hash).toBe('#probe-link');
        // Back to where it started: one more.
        history.back();
        await until(() => heard.length > 1, 'the Back');
        await quiet();
        expect(heard).toEqual([heard[0], start]);
      } finally {
        stop();
        if (location.href !== start) {
          const back = new Promise((resolve) =>
            window.addEventListener('popstate', resolve, { once: true }),
          );
          history.back();
          await back;
        }
      }
    },
  },

  request: {
    twin: { fetch: async () => new Response('') },
    async run(port) {
      const found = new URL('/__probe/found', location.origin).href;
      const missing = new URL('/__probe/missing', location.origin).href;
      const slow = new URL('/__probe/slow', location.origin).href;
      await commands.route(found, {
        status: 201,
        headers: { 'content-type': 'text/plain', 'x-probe': 'answered' },
        body: 'the body',
      });
      await commands.route(missing, { status: 404, headers: {}, body: '' });
      await commands.route(slow, {
        status: 200,
        headers: {},
        body: 'late',
        delayMs: 3000,
      });
      try {
        const response = await port.fetch(found);
        expect(response.status).toBe(201);
        expect(response.headers.get('X-Probe')).toBe('answered');
        expect(await response.text()).toBe('the body');
        // An HTTP error is a response, not a rejection.
        const absent = await port.fetch(missing);
        expect([absent.status, absent.ok]).toEqual([404, false]);
        // The deadline: the server answers after 3 s.
        let started = performance.now();
        await expect(
          port.fetch(slow, { timeoutMs: 300 }),
        ).rejects.toMatchObject({ name: 'TimeoutError' });
        const waited = performance.now() - started;
        expect(waited).toBeGreaterThanOrEqual(290);
        expect(waited).toBeLessThan(1500);
        // An abort rejects at once.
        const caller = new AbortController();
        const aborted = port.fetch(slow, { signal: caller.signal });
        await new Promise((resolve) => setTimeout(resolve, 100));
        started = performance.now();
        caller.abort();
        await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
        expect(performance.now() - started).toBeLessThan(100);
      } finally {
        await commands.unroute(found);
        await commands.unroute(missing);
        await commands.unroute(slow);
      }
    },
  },

  clipboard: {
    skip: chromiumOnly('a test can grant the clipboard permissions'),
    twin: { readText: async () => '', writeText: async () => {} },
    async run(port) {
      expect(
        await commands.grantPermissions(['clipboard-read', 'clipboard-write']),
      ).toBe(true);
      // Chromium lets only the focused document use the clipboard.
      window.focus();
      try {
        const text = 'probe ' + Math.random().toString(36).slice(2);
        await port.writeText(text);
        expect(await port.readText()).toBe(text);
      } finally {
        await commands.clearPermissions();
      }
    },
  },

  memory: {
    skip: chromiumOnly('navigator.deviceMemory'),
    twin: { get: () => ({ deviceMemoryGb: undefined, lowMemory: false }) },
    async run() {
      const gb = (navigator as { deviceMemory?: number }).deviceMemory;
      expect(typeof gb).toBe('number');
      expect(deviceMemory().deviceMemoryGb).toBe(gb);
      // Low at or under the threshold.
      expect(deviceMemory(gb).lowMemory).toBe(true);
      expect(deviceMemory(gb! / 2).lowMemory).toBe(false);
    },
  },

  battery: {
    skip: chromiumOnly('navigator.getBattery'),
    twin: { get: async () => undefined, subscribe: () => () => {} },
    async run() {
      const manager = await (
        navigator as unknown as {
          getBattery(): Promise<{ level: number; charging: boolean }>;
        }
      ).getBattery();
      expect(await batteryState()).toEqual({
        level: manager.level,
        charging: manager.charging,
      });
    },
  },

  deviceInfo: {
    twin: { get: async () => ({ platform: 'web', model: 'unknown' }) },
    async run() {
      expect(await deviceInfo()).toEqual({
        platform: 'web',
        model: navigator.userAgent,
        userAgent: navigator.userAgent,
      });
    },
  },

  locale: {
    twin: { current: () => 'en', apply: () => {} },
    async run() {
      const root = document.documentElement;
      const before = [root.lang, root.dir] as const;
      try {
        const i18n = createI18n();
        expect(i18n.locale()).toBe(navigator.language);
        expect(root.lang).toBe(navigator.language);
        i18n.setLocale('ar-EG');
        expect([root.lang, root.dir]).toEqual(['ar-EG', 'rtl']);
      } finally {
        [root.lang, root.dir] = before;
      }
    },
  },

  mediaCapabilities: {
    skip:
      commonVideo.length === 0
        ? "this browser's Media Source takes neither H.264 nor VP9"
        : undefined,
    twin: {
      get: async () => ({
        drm: [],
        codecs: [
          'video/mp4; codecs="avc1.42E01E"',
          'video/x-probe; codecs="none"',
        ],
        hdr: false,
      }),
    },
    async run(port) {
      const { codecs } = await port.get();
      // Every codec listed is one this browser's Media Source takes...
      for (const codec of codecs)
        expect(MediaSource.isTypeSupported(codec), codec).toBe(true);
      // ...and the ones it takes are listed.
      for (const codec of commonVideo) expect(codecs).toContain(codec);
    },
  },
};

let stopHost: (() => void) | undefined;

beforeAll(() => {
  const root = document.body.appendChild(document.createElement('div'));
  const stop = createWebHost({ target: 'web', root, namespace: 'app' }, () => {
    throw new Error('no scene in this test');
  }).launch(() => () => {});
  stopHost = () => {
    stopHost = undefined;
    stop();
    root.remove();
  };
});

afterAll(() => stopHost?.());

for (const [name, probe] of Object.entries(probes) as [
  ServiceName,
  Probe<ServiceName>,
][]) {
  describe(name, () => {
    test.skipIf(probe.skip !== undefined)(
      `the web host's provider passes${probe.skip ? ` (skipped: ${probe.skip})` : ''}`,
      async () => {
        expect(serviceAvailable(name)).toBe('available');
        await probe.run(await loadService(name));
      },
    );

    test.skipIf(probe.skip !== undefined)(
      'a broken twin fails the probe',
      async () => {
        const remove = installServices({ [name]: probe.twin });
        let passed = false;
        try {
          await probe.run(await loadService(name));
          passed = true;
        } catch {
          // The probe told the twin from the provider.
        } finally {
          remove();
        }
        expect(
          passed,
          `the ${name} probe passes on a provider that does nothing: it cannot fail`,
        ).toBe(false);
      },
    );
  });
}

test('with the host stopped, nothing answers', () => {
  stopHost?.();
  expect(serviceAvailable('memory')).toBe('unavailable');
  expect(deviceMemory().deviceMemoryGb).toBeUndefined();
});
