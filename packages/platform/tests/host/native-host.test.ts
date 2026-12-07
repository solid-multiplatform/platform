// The NativeScript host definition: one `HostDefinition` per form, with the
// target's own keys, pointer and text supplied through `HostContext`.
import { expect, test, vi } from 'vitest';
// The host is a host module (plain MJS), so it imports without the package
// build. Its renderer import is resolved by Vite.
import { nativeFormOf, nativeHost } from '../../hosts/nativescript/host.mjs';
import { createMemoryHistory } from '../../src/core/history.js';

const keyboard = () => ({
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
});

test('each form is one target with the input its host really delivers', () => {
  const forms = {
    phone: { target: 'android', inputs: ['touch'] },
    tv: { target: 'android-tv', inputs: ['remote'] },
    ios: { target: 'ios', inputs: ['touch'] },
    tvOS: { target: 'apple-tv', inputs: ['remote'] },
  };
  for (const [form, expected] of Object.entries(forms)) {
    const host = nativeHost({ form });
    expect(host.target).toBe(expected.target);
    expect(host.capabilities?.inputs).toEqual(expected.inputs);
    // No keyboard or remote claim where no native key binding feeds one.
    expect(host.capabilities?.inputs).not.toContain('keyboard');
    expect(nativeFormOf(form).target).toBe(expected.target);
  }
});

test('an unknown form is refused at construction', () => {
  expect(() => nativeHost({ form: 'watch' })).toThrow(TypeError);
  expect(() => nativeFormOf('desktop')).toThrow(TypeError);
});

test('launch adopts the surface and input the target bootstrap made', () => {
  const canvas = {};
  const root = {};
  const keys = keyboard();
  const input = { connect: () => () => {} };
  const text = { createEditor: () => ({}) };
  const history = createMemoryHistory();
  let context;
  const released = vi.fn();
  const stop = nativeHost({
    form: 'tv',
    host: { canvas, root, keys, input, text, history, target: 'android-tv' },
  }).launch((launched) => {
    context = launched;
    return released;
  });

  expect(context.target).toBe('android-tv');
  expect(context.surface).toBe(canvas);
  expect(context.native).toBe(root);
  // Keys come from the host's KeyBridge, not from a `document`.
  expect(context.keys).toBe(keys);
  // The touch scope is the pointer source and carries no gestures of its own.
  expect(context.pointer).toBe(input);
  expect(context.text).toBe(text);
  // Assistive-technology semantics are omitted, not stubbed.
  expect(context.semantics).toBeUndefined();
  // The bootstrap's history reaches the router through the context.
  expect(context.history).toBe(history);
  expect(typeof context.createRenderer).toBe('function');

  expect(typeof stop).toBe('function');
  stop();
  expect(released).toHaveBeenCalledTimes(1);
});

test('standalone launch adopts the target bootstrap and disposes the mounted scene once', async () => {
  const disposeApp = vi.fn();
  let releaseTarget;
  const launch = vi.fn(async (loadApp) => {
    const app = await loadApp({ canvas: {}, keys: keyboard() });
    releaseTarget = app.mount();
  });
  vi.doMock('../../hosts/nativescript/application.mjs', () => ({
    loadNativeLauncher: async () => (loadApp, options) => {
      void launch(loadApp, options);
      return () => releaseTarget?.();
    },
  }));
  try {
    const history = createMemoryHistory();
    const stop = nativeHost({ form: 'phone', history }).launch((context) => {
      expect(context.target).toBe('android');
      expect(context.history).toBe(history);
      return disposeApp;
    });
    await vi.waitFor(() => expect(releaseTarget).toBeTypeOf('function'));
    stop();
    stop();
    expect(disposeApp).toHaveBeenCalledTimes(1);
  } finally {
    vi.doUnmock('../../hosts/nativescript/application.mjs');
  }
});

test('a host with no history from its bootstrap makes one itself', () => {
  let context;
  nativeHost({
    form: 'ios',
    host: { canvas: {}, root: {}, keys: keyboard() },
  }).launch((launched) => {
    context = launched;
    return () => {};
  });
  // Never a `window.history` shim: the host owns the router's stack.
  expect(typeof context.history.read).toBe('function');
  expect(typeof context.history.push).toBe('function');
});

test('a touch form has no pointer when its bootstrap did not bind touch', () => {
  let context;
  const surface = {};
  nativeHost({
    form: 'ios',
    host: { canvas: surface, root: {}, keys: keyboard() },
  }).launch((launched) => {
    context = launched;
    return () => {};
  });
  expect(context.pointer).toBeUndefined();
});
