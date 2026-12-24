/**
 * The framework screen corpus: every primitive specimen and every overlay,
 * opened through its own props. Three invariants walk the same list: scene
 * idle (tests/verify/scene-idle-dom.test.tsx and
 * tests/webgl/verify/scene-idle-*.test.tsx), the overflow matrix (verify-u03)
 * and the fidelity checks (verify-u05).
 *
 * The corpus holds framework screens only, never an application's. An entry
 * mounts on whatever backend is current, presses keys through its own key
 * target (never `document`), and loads only data-URI images.
 * scripts/lab/README-verify.md says how to add one.
 */
import { createRoot, untrack, type JSX } from 'solid-js';
import { insert, isElementNode, rootNode } from '@solid-multiplatform/platform';
import type {
  KeyEventLike,
  KeyEventTarget,
} from '@solid-multiplatform/platform/primitives';

/** The tracks that own findings (the burn-down's owners). */
export type Track =
  | 'layout'
  | 'scroll'
  | 'roku'
  | 'roku-host'
  | 'images'
  | 'renderers'
  | 'insets'
  | 'input'
  | 'motion'
  | 'primitives'
  | 'android'
  | 'apple'
  | 'desktop'
  | 'webtv-cli'
  | 'services'
  | 'video'
  | 'app'
  | 'verify';

export type Variant = 'default' | 'long';

export interface CorpusEntry {
  /** `menu.open`, `row.images`, `screen-transition.push`: the key's entry part. */
  id: string;
  /** The default owner of findings in it. */
  owner: Track;
  /** The screen. `long` (verify-u03) has 40-character words and 600-character messages. */
  mount(variant: Variant): JSX.Element;
  /** What puts the screen in the state to check: open, press keys, fling. */
  act?(): Promise<void>;
  /** Has text: the overflow matrix also runs it at textScale 2 (verify-u03). */
  text?: boolean;
}

type Listener = (event: KeyEventLike) => void;

/**
 * A key source only the entry's own focus manager listens to: tests share
 * one scene (`isolate: false`), and keys on `document` reach every manager
 * a file left behind.
 */
export class CorpusKeys implements KeyEventTarget {
  private listeners: Record<string, Listener[]> = { keydown: [], keyup: [] };

  addEventListener(type: string, listener: Listener) {
    (this.listeners[type] ??= []).push(listener);
  }

  removeEventListener(type: string, listener: Listener) {
    const list = this.listeners[type] ?? [];
    const at = list.indexOf(listener);
    if (at !== -1) list.splice(at, 1);
  }

  /** A press and its release. */
  press(key: string) {
    for (const type of ['keydown', 'keyup'])
      for (const listener of (this.listeners[type] ?? []).slice())
        listener({ key, keyCode: 0, repeat: false, preventDefault() {} });
  }
}

/** 4x4 PNGs: images that load from no network on every backend. */
export const IMAGES = [
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR42mMwSVoMRwzEcQD18xORLtoXGAAAAABJRU5ErkJggg==',
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR42mO4WaUNRwzEcQB38hfhX6lUtQAAAABJRU5ErkJggg==',
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR42mOwmRsLRwzEcQD18xNhmqsoqQAAAABJRU5ErkJggg==',
] as const;

export const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Waits until `read()` gives the same value three times 50 ms apart, or `maxMs` passes. */
export async function waitStable(
  read: () => number,
  maxMs: number,
): Promise<void> {
  let last = read();
  let same = 0;
  for (let t = 0; t < maxMs && same < 3; t += 50) {
    await wait(50);
    const value = read();
    same = value === last ? same + 1 : 0;
    last = value;
  }
}

/**
 * Mounts `entry` at the scene root on the current backend. The returned
 * function disposes it and removes what it left at the root (disposing
 * leaves the nodes in the scene, which the unit project shares).
 */
export function mountEntry(
  entry: Pick<CorpusEntry, 'mount'>,
  variant: Variant = 'default',
): () => void {
  const before = new Set(rootNode.children);
  const dispose = createRoot((done) => {
    insert(
      rootNode,
      untrack(() => entry.mount(variant)),
    );
    return done;
  });
  return () => {
    dispose();
    for (const child of [...rootNode.children]) {
      if (before.has(child)) continue;
      rootNode.removeChild(child);
      if (isElementNode(child)) child.destroy();
    }
  };
}
