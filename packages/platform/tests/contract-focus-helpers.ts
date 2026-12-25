// Shared fixtures for the contract-focus and contract-keys tests.
//
// Vitest runs with `isolate: false`, so the focus manager's module state
// (focus path, active element, key map, last key) is shared with every other
// test file in the worker, and some of those leave listeners on `document`.
// These helpers keep a test's key events off `document`: each mount gets its
// own KeyTarget, and only the focus manager mounted with it hears its events.
import * as v from 'vitest';
import type { JSX } from 'solid-js';
import type { SceneRenderer } from '@solid-multiplatform/renderer/contracts';
import type { ElementNode } from '@solid-multiplatform/platform';
import {
  useFocusManager,
  type KeyEventLike,
  type KeyEventTarget,
  type KeyMap,
} from '@solid-multiplatform/platform/primitives';
import { mountApp, type AppOptions } from '../src/host.js';
import { getRenderer, setRendererFactory } from '../src/core/lightningInit.js';
import type { EditorHost } from '../src/sdk/editor.js';
import { bindBackKey, type BackDispatcher } from '../src/sdk/shortcuts.js';
import type {
  PointerSink,
  PointerSource,
  ScenePointer,
} from '../src/sdk/input.js';
import { renderer } from './setup.js';

type KeyEventType = 'keydown' | 'keyup';
type Listener = (event: KeyEventLike) => void;

export interface TestKeyEvent extends KeyEventLike {
  preventDefault: v.Mock<() => void>;
  shiftKey?: boolean;
  /** As the DOM's: the listeners after the one that calls it do not hear the event. */
  stopImmediatePropagation(): void;
}

export interface KeyOptions {
  keyCode?: number;
  repeat?: boolean;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

/** A key-event host only one focus manager listens on. */
export class KeyTarget implements KeyEventTarget {
  listeners: Record<KeyEventType, Listener[]> = { keydown: [], keyup: [] };

  addEventListener(type: KeyEventType, listener: Listener) {
    this.listeners[type].push(listener);
  }

  removeEventListener(type: KeyEventType, listener: Listener) {
    const list = this.listeners[type];
    const idx = list.indexOf(listener);
    if (idx !== -1) list.splice(idx, 1);
  }

  fire(type: KeyEventType, key: string, opts: KeyOptions = {}): TestKeyEvent {
    let stopped = false;
    const event: TestKeyEvent = {
      key,
      keyCode: opts.keyCode ?? 0,
      repeat: opts.repeat ?? false,
      shiftKey: opts.shiftKey ?? false,
      ctrlKey: opts.ctrlKey ?? false,
      altKey: opts.altKey ?? false,
      metaKey: opts.metaKey ?? false,
      preventDefault: v.vi.fn<() => void>(),
      stopImmediatePropagation: () => {
        stopped = true;
      },
    };
    for (const listener of this.listeners[type].slice()) {
      listener(event);
      if (stopped) break;
    }
    return event;
  }

  down(key: string, opts?: KeyOptions) {
    return this.fire('keydown', key, opts);
  }

  up(key: string, opts?: KeyOptions) {
    return this.fire('keyup', key, opts);
  }
}

/** Lets queued post-mutation work (layout, then focus) run. */
export const flush = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Renders `view` under a focus manager bound to a fresh KeyTarget. */
export async function mount(
  view: () => JSX.Element,
  keyMap?: Partial<KeyMap>,
): Promise<{ target: KeyTarget; dispose: () => void }> {
  const target = new KeyTarget();
  const dispose = renderer.render(() => {
    useFocusManager(keyMap, target);
    return view();
  }) as unknown as () => void;
  await flush();
  return { target, dispose };
}

/**
 * A host's pointer, driven in scene units: what the scene hears from a mouse,
 * a touch screen or a pointer remote. Connected by `mountApp`.
 */
export class TestPointer implements PointerSource {
  sink: PointerSink | undefined;

  connect(sink: PointerSink) {
    this.sink = sink;
    return () => {
      if (this.sink === sink) this.sink = undefined;
    };
  }

  /** The scene pointer `mountApp` connected: Tab order and hover focus. */
  get scene(): ScenePointer {
    return this.sink as ScenePointer;
  }

  down(x: number, y: number, id = 1) {
    return this.sink!.down(id, { x, y });
  }

  move(x: number, y: number, id = 1) {
    this.sink!.move(id, { x, y });
  }

  up(x: number, y: number, id = 1) {
    this.sink!.up(id, { x, y });
  }

  click(x: number, y: number) {
    this.down(x, y);
    this.up(x, y);
  }

  /** Clicks the middle of `node` where it is laid out. */
  clickOn(node: ElementNode) {
    const [x, y] = centre(node);
    this.click(x, y);
  }

  /** Moves the pointer over the middle of `node`, as a hover does. */
  moveOver(node: ElementNode) {
    const [x, y] = centre(node);
    this.move(x, y);
  }
}

const centre = (node: ElementNode): [number, number] => [
  (node.absX || 0) + (node.width || 0) / 2,
  (node.absY || 0) + (node.height || 0) / 2,
];

export interface TestApp {
  keys: KeyTarget;
  pointer: TestPointer;
  dispose(): void;
}

/**
 * Mounts `view` as `startApp` does, through `mountApp`: a focus manager on its
 * own KeyTarget, the scene pointer on a TestPointer, and the given editor
 * host. `hostPointer: false` mounts a host with no pointer (a TV). With
 * `back`, the dispatcher is the host's and takes its keys from the KeyTarget
 * before the focus manager does, as the web and iOS hosts bind it
 * (`bindBackKey`). The scene renders on the test worker's one renderer.
 */
export async function mountTestApp(
  view: () => JSX.Element,
  options: {
    editors?: EditorHost;
    keyMap?: Partial<KeyMap>;
    pointer?: AppOptions['pointer'];
    hostPointer?: boolean;
    back?: BackDispatcher;
  } = {},
): Promise<TestApp> {
  const keys = new KeyTarget();
  const pointer = new TestPointer();
  const back = options.back;
  const unbindBack =
    back === undefined
      ? undefined
      : bindBackKey(keys as unknown as EventTarget, back);
  // mountApp builds its renderer through the factory: hand it the worker's.
  const shared = getRenderer() as SceneRenderer;
  setRendererFactory(() => shared);
  let unmount: () => void;
  try {
    unmount = mountApp(
      view,
      {
        keys,
        pointer: options.hostPointer === false ? undefined : pointer,
        text: options.editors,
        back,
      },
      { keyMap: options.keyMap, pointer: options.pointer },
    );
  } finally {
    setRendererFactory(undefined);
  }
  await flush();
  const dispose = () => {
    unmount();
    unbindBack?.();
  };
  return { keys, pointer, dispose };
}

export interface HandlerCall {
  /** `id` of the node the handler was called on (read from `this`). */
  node: string | undefined;
  /** `id` of the node the handler was set on, when given to `handler`. */
  owner: string | undefined;
  handler: string;
  self: ElementNode;
  args: unknown[];
}

/**
 * Records handler calls in order. `handler(name, ret, owner)` returns a plain
 * function (not an arrow, so `this` is the node) that logs and returns `ret`.
 * Pass `owner` (the id of the node it is set on) to check the `this` binding.
 */
export function recorder() {
  const calls: HandlerCall[] = [];
  // Typed loosely (any) so one recorder fits every handler prop's signature.
  const handler = (name: string, ret?: unknown, owner?: string) =>
    function (this: ElementNode, ...args: any[]): any {
      calls.push({ node: this.id, owner, handler: name, self: this, args });
      return ret;
    };
  const order = () => calls.map((c) => `${c.node}.${c.handler}`);
  const clear = () => {
    calls.length = 0;
  };
  return { calls, handler, order, clear };
}
