// runIOS feeds a hardware keyboard to the scene: the scene controller's
// presses go to the key bridge (hosts/ios/keys.ts), Escape on the bridge is
// Back through the dispatcher, and the keyEvents service listens on the
// bridge, so shortcuts and media keys hear the keyboard. Before, runIOS
// ignored the bridge: nothing fed it, and iOS had no keyEvents.
import { afterEach, expect, it, vi } from 'vitest';
import { runIOS } from '../../hosts/ios/index.mjs';
import { KeyBridge } from '../../src/hosts/nativescript/KeyBridge.js';
import { peekService } from '../../src/sdk/registry.js';
import { setCapabilities } from '../../src/sdk/capabilities.js';

const device = vi.hoisted(() => ({
  application: {
    ios: { addDelegateHandler() {}, on() {}, window: {} },
    on() {},
    off() {},
  },
  keys: [] as { controller: unknown; bridge: unknown; unbound: boolean }[],
  launched: {} as {
    bridge?: KeyBridge;
    back?: { handle: (options?: object) => boolean };
  },
}));

vi.mock('@nativescript/core', () => ({
  Application: device.application,
  GridLayout: class {},
  Canvas: {},
}));
// The NativeScript boot: binds the host to a fake scene whose root carries
// the scene controller, with a real key bridge and a Back dispatcher.
vi.mock('../../hosts/nativescript/boot.mjs', async () => {
  const { KeyBridge } =
    await import('../../src/hosts/nativescript/KeyBridge.js');
  return {
    runNativeApp(
      _target: string,
      _loadApp: unknown,
      bindDevice: (...args: unknown[]) => { dispose(): void },
    ) {
      const bridge = new KeyBridge();
      const back = { handle: vi.fn(() => true) };
      device.launched = { bridge, back };
      const platform = { Config: { rendererOptions: {} } };
      const root = { ios: {}, viewController: { name: 'scene controller' } };
      const bound = bindDevice({}, bridge, platform, root, undefined, back);
      return () => bound.dispose();
    },
  };
});
vi.mock('../../hosts/nativescript/viewport.mjs', () => ({
  bindMobileViewport: () => ({ dispose() {}, refresh() {} }),
}));
vi.mock('../../hosts/nativescript/touch.mjs', () => ({
  bindSceneTouch: () => ({ input: {}, dispose() {} }),
}));
vi.mock('../../hosts/apple/platform.ts', () => ({
  bindAppleCanvas: () => () => {},
}));
vi.mock('../../hosts/nativescript/providers/apple/accessibility.ts', () => ({
  bindAppleTextPreferences: () => () => {},
}));
vi.mock('../../hosts/ios/system-bars.mjs', () => ({
  createPhoneRoot: () => ({}),
  phoneSystemBars: () => ({ apply: () => () => {} }),
}));
vi.mock('../../hosts/ios/back.mjs', () => ({
  bindIOSEdgeBack: () => () => {},
}));
vi.mock('../../hosts/ios/keys.ts', () => ({
  bindIOSKeys(controller: unknown, bridge: unknown) {
    const entry = { controller, bridge, unbound: false };
    device.keys.push(entry);
    return () => {
      entry.unbound = true;
    };
  },
}));

afterEach(() => {
  device.keys.length = 0;
  setCapabilities('web');
  vi.unstubAllGlobals();
});

it('feeds the keyboard to the bridge, Escape to the dispatcher and keyEvents to shortcuts, until the app stops', () => {
  vi.stubGlobal('UIApplication', {
    sharedApplication: { delegate: { respondsToSelector: () => true } },
  });
  vi.stubGlobal('NSBundle', {
    mainBundle: { objectForInfoDictionaryKey: () => null },
  });
  setCapabilities('ios');
  const stop = runIOS(() => Promise.resolve({ mount: () => () => {} }));
  const { bridge, back } = device.launched;

  expect(device.keys).toHaveLength(1);
  expect(device.keys[0]!.controller).toEqual({ name: 'scene controller' });
  expect(device.keys[0]!.bridge).toBe(bridge);
  expect(peekService('keyEvents')?.target()).toBe(bridge);
  expect(peekService('keyEvents')?.primaryModifier?.()).toBe('meta');

  // Escape is Back, once per press, and consumed; a later listener (the
  // app's focus manager) never sees it.
  const later = vi.fn();
  bridge!.addEventListener('keydown', later);
  expect(bridge!.tap('Escape')).toBe(false);
  expect(back!.handle).toHaveBeenCalledTimes(1);
  expect(later).not.toHaveBeenCalled();
  // On iOS Backspace is a text key, not Back.
  expect(bridge!.tap('Backspace')).toBe(true);
  expect(back!.handle).toHaveBeenCalledTimes(1);

  stop();
  expect(device.keys[0]!.unbound).toBe(true);
  expect(peekService('keyEvents')).toBeUndefined();
  expect(bridge!.tap('Escape')).toBe(true);
  expect(back!.handle).toHaveBeenCalledTimes(1);
});
