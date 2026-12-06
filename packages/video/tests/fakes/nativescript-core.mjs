// Stands in for @nativescript/core in Node: what android.mjs uses of it.
const listeners = new Map();
export const Application = {
  android: {
    context: {
      // No packaged layout: the adapter makes a plain PlayerView.
      getResources: () => ({ getIdentifier: () => 0 }),
      getPackageName: () => 'test',
      // Whether the device has picture-in-picture: ./media3.mjs sets it.
      getPackageManager: () => ({
        hasSystemFeature: () => Application.android.pictureInPicture === true,
      }),
    },
    foregroundActivity: undefined,
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(listener);
    },
    off(name, listener) {
      listeners.get(name)?.delete(listener);
    },
    notify(event) {
      for (const listener of listeners.get(event.eventName) ?? [])
        listener(event);
    },
  },
};

export class View {
  #native;
  #loaded = new Set();
  get android() {
    return this.#native;
  }
  once(event, listener) {
    if (event === 'loaded') this.#loaded.add(listener);
  }
  off(event, listener) {
    this.#loaded.delete(listener);
  }
  /** What a layout does when the view is attached. */
  attach(parent) {
    this.parent = parent;
    this.#native ??= this.createNativeView();
    for (const listener of this.#loaded) listener();
    this.#loaded.clear();
  }
}

/** A layout: the host's root, or a video surface's container. */
export function layout() {
  const root = {
    children: [],
    insertChild(view, index) {
      root.children.splice(index, 0, view);
      view.attach(root);
    },
    removeChild(view) {
      root.children.splice(root.children.indexOf(view), 1);
      view.parent = undefined;
    },
  };
  return root;
}
