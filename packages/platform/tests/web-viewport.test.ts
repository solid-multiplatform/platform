// The browser's viewport binding: the keyboard through the VirtualKeyboard
// API where the browser has it, else through the visual viewport, which
// reports the keyboard at any page zoom.
import * as v from 'vitest';
import { createEffect, createRoot } from 'solid-js';
import { bindBrowserViewport } from '../src/hosts/web-services/viewport.js';
import {
  keyboard,
  updateViewport,
  windowSize,
  zeroInsets,
} from '../src/sdk/viewport.js';

type Listener = (event: Event) => void;

/** An EventTarget that counts what is registered on it. */
class Target {
  readonly listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, listener: Listener) {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }
  dispatch(type: string) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(new Event(type));
    }
  }
  count(type?: string): number {
    let n = 0;
    for (const [name, set] of this.listeners) {
      if (type === undefined || name === type) n += set.size;
    }
    return n;
  }
}

class VirtualKeyboard extends Target {
  overlaysContent = false;
  boundingRect = new DOMRect(0, 0, 0, 0);
}

class VisualViewport extends Target {
  scale = 1;
  height = 844;
  width = 390;
  offsetTop = 0;
}

const media: Target[] = [];
let observed = 0;
let root: HTMLElement;

v.beforeEach(() => {
  media.length = 0;
  observed = 0;
  v.vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {
        observed++;
      }
      disconnect() {
        observed = 0;
      }
    },
  );
  v.vi.stubGlobal('matchMedia', (query: string) => {
    const list = Object.assign(new Target(), { matches: false, media: query });
    media.push(list);
    return list;
  });
  root = document.createElement('div');
  root.getBoundingClientRect = () => new DOMRect(0, 0, 390, 844);
  document.body.appendChild(root);
});

v.afterEach(() => {
  root.remove();
  v.vi.unstubAllGlobals();
  delete (navigator as { virtualKeyboard?: unknown }).virtualKeyboard;
  delete (window as { visualViewport?: unknown }).visualViewport;
  updateViewport({
    width: 1920,
    height: 1080,
    scale: 1,
    safeArea: zeroInsets,
    keyboard: { height: 0 },
    reducedMotion: false,
  });
});

const install = (name: 'virtualKeyboard' | 'visualViewport', value: object) =>
  Object.defineProperty(name === 'virtualKeyboard' ? navigator : window, name, {
    configurable: true,
    value,
  });

v.describe('web viewport', () => {
  v.it(
    'reads the keyboard from the VirtualKeyboard API and keeps the page from resizing',
    () => {
      const virtual = new VirtualKeyboard();
      const visual = new VisualViewport();
      install('virtualKeyboard', virtual);
      install('visualViewport', visual);
      const dispose = bindBrowserViewport(root);
      v.expect(virtual.overlaysContent).toBe(true);
      v.expect(windowSize()).toMatchObject({ width: 390, height: 844 });
      v.expect(keyboard().height).toBe(0);
      // The visual viewport no longer moves for the keyboard on this path.
      v.expect(visual.count('scroll')).toBe(0);
      v.expect(visual.count()).toBe(0);

      virtual.boundingRect = new DOMRect(0, 544, 390, 300);
      virtual.dispatch('geometrychange');
      v.expect(keyboard().height).toBe(300);
      v.expect(keyboard().animation).toMatchObject({
        duration: 285,
        easing: 'cubic-bezier(0.2, 0, 0, 1)',
      });

      virtual.boundingRect = new DOMRect(0, 0, 0, 0);
      virtual.dispatch('geometrychange');
      v.expect(keyboard().height).toBe(0);

      dispose();
      v.expect(virtual.count()).toBe(0);
      v.expect(virtual.overlaysContent).toBe(false);
      v.expect(media.reduce((n, list) => n + list.count(), 0)).toBe(0);
      v.expect(observed).toBe(0);
    },
  );

  v.it('reports the keyboard through the visual viewport at any zoom', () => {
    const visual = new VisualViewport();
    install('visualViewport', visual);
    const dispose = bindBrowserViewport(root);
    v.expect(keyboard().height).toBe(0);

    visual.height = 508;
    visual.dispatch('resize');
    v.expect(keyboard().height).toBe(336);
    // No timing: the browser reports the keyboard after it has moved.
    v.expect(keyboard().animation).toBeUndefined();

    // Zoomed in with no keyboard: the visual viewport is the page / scale.
    visual.scale = 1.5;
    visual.height = 562.67;
    visual.dispatch('resize');
    v.expect(keyboard().height).toBeCloseTo(0, 0);

    // Zoomed in with the keyboard up: reported, not zeroed.
    visual.height = 400;
    visual.dispatch('resize');
    v.expect(keyboard().height).toBe(244);

    v.expect(visual.count('resize')).toBe(1);
    dispose();
    v.expect(visual.count()).toBe(0);
    v.expect(media.reduce((n, list) => n + list.count(), 0)).toBe(0);
    v.expect(observed).toBe(0);
  });

  v.it('a pinch zoom with no keyboard publishes no keyboard', () => {
    const visual = new VisualViewport();
    install('visualViewport', visual);
    const dispose = bindBrowserViewport(root);
    let runs = 0;
    const stop = createRoot((stop) => {
      createEffect(() => {
        void keyboard();
        runs++;
      });
      return stop;
    });
    // The visual viewport is the page divided by the zoom, and the product
    // misses the page by a rounding error at some zooms (2.3: 1e-13 px).
    for (const scale of [1.1, 1.5, 2.3, 3, 4.7]) {
      visual.scale = scale;
      visual.height = 844 / scale;
      visual.dispatch('resize');
      v.expect(keyboard().height).toBe(0);
    }
    v.expect(runs).toBe(1);
    stop();
    dispose();
  });
});
