// The NativeScript host definition: one `HostDefinition` per form, with the
// target's own keys, pointer and text supplied through `HostContext`; and the
// bootstrap's history, which outlives the scenes an activity recreation
// remounts and the process the system kills in the background.
import { expect, test, vi } from 'vitest';
// The host is a host module (plain MJS), so it imports without the package
// build. Its renderer import is resolved by Vite.
import { nativeFormOf, nativeHost } from '../../hosts/nativescript/host.mjs';
import { runNativeApp } from '../../hosts/nativescript/boot.mjs';
import { createMemoryHistory } from '../../src/core/history.js';

// NativeScript's application, as the bootstrap uses it: events, and `run`,
// which keeps the main entry for the test to create the root from.
const device = vi.hoisted(() => {
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  const on = (name: string, listener: (data: unknown) => void) => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name)!.add(listener);
  };
  const off = (name: string, listener: (data: unknown) => void) =>
    listeners.get(name)?.delete(listener);
  const device = {
    entry: undefined as undefined | { create(): unknown },
    emit(name: string, data: unknown) {
      for (const listener of Array.from(listeners.get(name) ?? []))
        listener(data);
    },
    listening: (name: string) => listeners.get(name)?.size ?? 0,
    application: {
      on,
      off,
      run(entry: { create(): unknown }) {
        device.entry = entry;
      },
      android: { on, off },
    },
  };
  return device;
});

// `@nativescript/canvas` and the canvas polyfill resolve to the same stub
// (vitest.config.ts).
vi.mock('@nativescript/core', () => {
  class Events {
    listeners = new Map<string, (data?: unknown) => void>();
    on(name: string, listener: (data?: unknown) => void) {
      this.listeners.set(name, listener);
    }
    once(name: string, listener: (data?: unknown) => void) {
      this.on(name, listener);
    }
    off(name: string) {
      this.listeners.delete(name);
    }
  }
  return {
    Application: device.application,
    Color: class {},
    GridLayout: class extends Events {
      children: unknown[] = [];
      addChild(child: unknown) {
        this.children.push(child);
      }
      removeChild(child: unknown) {
        this.children.splice(this.children.indexOf(child), 1);
      }
      initNativeView() {}
      disposeNativeView() {}
    },
    Canvas: class extends Events {
      disposeNativeView() {}
    },
  };
});
vi.mock('@solid-multiplatform/platform/nativescript', () => ({
  bindCanvas() {},
  bindLifecycle: () => ({ unbind() {} }),
  installShims() {},
  KeyBridge: class {},
  releaseRenderer() {},
}));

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

interface Scene {
  listeners: Map<string, () => void>;
}
interface SceneRoot {
  scene?: Scene;
  initNativeView(): void;
  disposeNativeView(): void;
}
interface SavedHistory {
  read(): { path: string };
  push(path: string): void;
  go(delta: number): void;
  canGoBack(): boolean;
}

/**
 * Starts an Android app through the bootstrap, as a process does: the first
 * activity's `launch` with its saved state (none on a fresh start), then the
 * root's native view and the scene's canvas. Returns the root, the history
 * each mounted scene got, and the bootstrap's stop.
 */
async function startAndroid(savedInstanceState: unknown = null) {
  const histories: SavedHistory[] = [];
  const stop = runNativeApp(
    'android',
    () => Promise.resolve({ mount: () => () => {} }),
    (...args: unknown[]) => {
      histories.push(args[4] as SavedHistory);
      return () => {};
    },
  );
  device.emit('launch', { savedInstanceState });
  const root = device.entry!.create() as SceneRoot;
  const mount = async () => {
    root.initNativeView();
    const mounted = histories.length;
    root.scene!.listeners.get('ready')!();
    await vi.waitFor(() => expect(histories.length).toBe(mounted + 1));
  };
  await mount();
  return { root, histories, stop, mount };
}

test('an activity recreation remounts the scene on the same history', async () => {
  const { root, histories, stop, mount } = await startAndroid();
  histories[0]!.push('/details/3');
  // The activity is destroyed and created again in the same process: the
  // root view is kept, its native view and the scene are made again.
  root.disposeNativeView();
  await mount();
  expect(histories).toHaveLength(2);
  expect(histories[1]).toBe(histories[0]);
  expect(histories[1]!.read().path).toBe('/details/3');
  stop();
  expect(device.listening('saveActivityState')).toBe(0);
});

test('a launch after the user left the app starts a new stack in the same process', async () => {
  const { root, histories, stop } = await startAndroid();
  histories[0]!.push('/settings');
  // The activity finishes (Back at the root, or the app's `exit`): its scene
  // stops, and NativeScript raises `exit` once no activity is left. The
  // process stays, and the next launch makes a new root from the main entry
  // without a second `launch` event.
  root.disposeNativeView();
  device.emit('exit', {});
  const relaunched = device.entry!.create() as SceneRoot;
  relaunched.initNativeView();
  relaunched.scene!.listeners.get('ready')!();
  await vi.waitFor(() => expect(histories).toHaveLength(2));
  expect(histories[1]).not.toBe(histories[0]);
  expect(histories[1]!.read().path).toBe('');
  expect(histories[1]!.canGoBack()).toBe(false);
  stop();
  expect(device.listening('exit')).toBe(0);
});

test("the activity's saved state restores the stack after the process was killed", async () => {
  const first = await startAndroid();
  const history = first.histories[0]!;
  history.push('/library');
  history.push('/details/3');
  const bundle = new Map<string, string>();
  device.emit('saveActivityState', {
    bundle: {
      putString: (key: string, value: string) => bundle.set(key, value),
    },
  });
  expect(bundle.size).toBe(1);
  first.stop();

  // A new process, relaunched from recents with that saved state.
  const second = await startAndroid({
    getString: (key: string) => bundle.get(key) ?? null,
  });
  const restored = second.histories[0]!;
  expect(restored).not.toBe(history);
  expect(restored.read().path).toBe('/details/3');
  expect(restored.canGoBack()).toBe(true);
  restored.go(-1);
  expect(restored.read().path).toBe('/library');
  second.stop();

  // A fresh start, or state the history cannot read, starts at the root.
  for (const saved of [null, { getString: () => 'not json' }]) {
    const fresh = await startAndroid(saved);
    expect(fresh.histories[0]!.read().path).toBe('');
    expect(fresh.histories[0]!.canGoBack()).toBe(false);
    fresh.stop();
  }
});
