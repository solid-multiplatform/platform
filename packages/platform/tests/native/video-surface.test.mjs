// The NativeScript video surface (hosts/nativescript/video-surface.mjs): on
// iOS and tvOS the scene's canvas layer lets the video under it through
// only while a surface is live, and is opaque again, as it was, once the
// last one is released. An opaque layer is not blended by the compositor.
//
// The module imports the NativeScript runtime, the platform and the shader:
// those resolve to stand-ins here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const stubs = {
  '@nativescript/core':
    'export class GridLayout {} export class AbsoluteLayout { android = globalThis.clipView; children = []; addChild(child) { this.children.push(child); } }',
  '@solid-multiplatform/platform':
    'export const getRenderer = () => globalThis.videoSurfaceRenderer;',
  '@solid-multiplatform/renderer/webgl/shaders': 'export const Cutout = {};',
};
registerHooks({
  resolve(specifier, context, next) {
    const source = stubs[specifier];
    if (source === undefined) return next(specifier, context);
    return {
      url: 'data:text/javascript,' + encodeURIComponent(source),
      shortCircuit: true,
    };
  },
});
const { nativeVideoSurface } =
  await import('../../hosts/nativescript/video-surface.mjs');

const registered = [];
globalThis.videoSurfaceRenderer = {
  registerShaderType: (name) => registered.push(name),
};

/** The host's root layout: it holds the surfaces' containers. */
function fakeRoot() {
  const children = [];
  return {
    children,
    insertChild: (child, index) => children.splice(index, 0, child),
    removeChild: (child) => children.splice(children.indexOf(child), 1),
  };
}

/** The scene's Canvas view on Apple: `ios` is its UIView. */
function appleCanvas() {
  return { opacity: 1, ios: { opaque: true, layer: { opaque: true } } };
}

const opacity = (canvas) => ({
  view: canvas.ios.opaque,
  layer: canvas.ios.layer.opaque,
});

test('the scene layer is opaque again once the last surface is released', () => {
  registered.length = 0;
  const root = fakeRoot();
  const canvas = appleCanvas();
  const service = nativeVideoSurface(root, canvas);
  assert.deepEqual(opacity(canvas), { view: true, layer: true });

  const first = service.create();
  assert.deepEqual(opacity(canvas), { view: false, layer: false });
  const second = service.create();
  assert.equal(root.children.length, 2);
  // The shader is registered once, with the first surface.
  assert.deepEqual(registered, ['cutout']);

  first.release();
  // A surface is still live: video may still show under the scene.
  assert.deepEqual(opacity(canvas), { view: false, layer: false });
  first.release();
  assert.deepEqual(opacity(canvas), { view: false, layer: false });
  second.release();
  assert.deepEqual(opacity(canvas), { view: true, layer: true });
  assert.equal(root.children.length, 0);

  // A later video makes it transparent again, and its release restores it.
  const third = service.create();
  assert.deepEqual(opacity(canvas), { view: false, layer: false });
  third.release();
  assert.deepEqual(opacity(canvas), { view: true, layer: true });
  assert.deepEqual(registered, ['cutout']);
});

test('a full-window surface shows the scene again when released', () => {
  const canvas = appleCanvas();
  const surface = nativeVideoSurface(fakeRoot(), canvas).create();
  surface.fullWindow(true);
  assert.equal(canvas.visibility, 'hidden');
  surface.release();
  assert.equal(canvas.visibility, 'visible');
  assert.equal(canvas.opacity, 1, 'opacity is not how the scene hides');
  assert.deepEqual(opacity(canvas), { view: true, layer: true });
});

test("an Android SurfaceView scene is hidden by the SurfaceView's own visibility", () => {
  globalThis.android = { view: { View: { VISIBLE: 0, INVISIBLE: 4 } } };
  const shown = [];
  const surfaceView = {
    getParent: () => ({}),
    setVisibility: (value) => shown.push(value),
  };
  const canvas = { opacity: 1, android: { getSurfaceView: () => surfaceView } };
  const surface = nativeVideoSurface(fakeRoot(), canvas).create();
  surface.fullWindow(true);
  // Below Android 10 a SurfaceView ignores its alpha: the scene would draw
  // over the video in the small window.
  assert.deepEqual(shown, [4]);
  surface.fullWindow(true);
  surface.fullWindow(false);
  assert.deepEqual(shown, [4, 0]);
  surface.fullWindow(true);
  surface.release();
  assert.deepEqual(shown, [4, 0, 4, 0], 'shown again when released');
  assert.deepEqual(canvas.opacity, 1);
  assert.equal(canvas.visibility, undefined);
  delete globalThis.android;
});

test('an Android TextureView scene hides its canvas view', () => {
  const canvas = {
    android: { getSurfaceView: () => ({ getParent: () => null }) },
  };
  const surface = nativeVideoSurface(fakeRoot(), canvas).create();
  surface.fullWindow(true);
  assert.equal(canvas.visibility, 'hidden');
  surface.fullWindow(false);
  assert.equal(canvas.visibility, 'visible');
});

test('the video is cut off where the node is clipped, and hidden when none of it is seen', () => {
  // A 1920-unit stage drawn at 960 dp: half a dp per scene unit.
  globalThis.videoSurfaceRenderer.root = { w: 1920, h: 1080 };
  const root = {
    ...fakeRoot(),
    getActualSize: () => ({ width: 960, height: 540 }),
  };
  const surface = nativeVideoSurface(root, { android: {} }).create();
  const [clip] = root.children;
  assert.deepEqual(clip.children, [surface.container]);
  assert.equal(clip.clipToBounds, true);
  assert.equal(clip.iosIgnoreSafeArea, true);
  assert.equal(clip.visibility, 'collapse', 'hidden until placed');
  const at = (view, ...keys) =>
    Object.fromEntries(keys.map((key) => [key, view[key]]));
  const box = ['marginLeft', 'marginTop', 'width', 'height', 'visibility'];
  const inside = ['left', 'top', 'width', 'height'];

  // Scrolled half out of the top of its viewport: the lower half is seen.
  const node = { x: 100, y: 200, width: 640, height: 360 };
  surface.place({ ...node, clip: { x: 100, y: 380, width: 640, height: 180 } });
  assert.deepEqual(at(clip, ...box), {
    marginLeft: 50,
    marginTop: 190,
    width: 320,
    height: 90,
    visibility: 'visible',
  });
  // The whole video, its top half above the clip's edge.
  assert.deepEqual(at(surface.container, ...inside), {
    left: 0,
    top: -90,
    width: 320,
    height: 180,
  });

  surface.place({ ...node, clip: { x: 100, y: 200, width: 0, height: 0 } });
  assert.equal(clip.visibility, 'collapse', 'nothing of it is seen');

  surface.place(node);
  assert.deepEqual(at(clip, ...box), {
    marginLeft: 50,
    marginTop: 100,
    width: 320,
    height: 180,
    visibility: 'visible',
  });
  assert.deepEqual(at(surface.container, ...inside), {
    left: 0,
    top: 0,
    width: 320,
    height: 180,
  });

  surface.release();
  assert.deepEqual(root.children, []);
});

test("an Android SurfaceView is cropped to what its parents leave, which don't clip it", () => {
  const before = globalThis.android;
  const crops = [];
  class SurfaceView {
    callbacks = [];
    visible = { bottom: 90 };
    isAttachedToWindow = () => true;
    getHolder = () => ({ addCallback: (next) => this.callbacks.push(next) });
    getSurfaceControl = () => ({ isValid: () => true });
    getRootSurfaceControl = () => ({
      applyTransactionOnDraw: (transaction) =>
        crops.push(transaction.crop.bottom),
    });
    getLocalVisibleRect = (rect) => !!Object.assign(rect, this.visible);
  }
  class Implemented {
    constructor(methods) {
      Object.assign(this, methods);
    }
  }
  const view = (...children) => ({
    listeners: [],
    getChildCount: () => children.length,
    getChildAt: (i) => children[i],
    addOnLayoutChangeListener(next) {
      this.listeners.push(next);
    },
  });
  const build = { VERSION: { SDK_INT: 33 } };
  globalThis.android = {
    os: { Build: build },
    graphics: { Rect: class {} },
    view: {
      SurfaceView,
      SurfaceControl: {
        Transaction: class {
          setCrop(_control, rect) {
            this.crop = rect;
            return this;
          }
        },
      },
      SurfaceHolder: { Callback: Implemented },
      View: { OnLayoutChangeListener: Implemented },
    },
  };
  const make = (native) => {
    globalThis.clipView = native;
    return nativeVideoSurface(fakeRoot(), { android: {} }).create();
  };
  try {
    // The engine's surface is some layouts down, as in a PlayerView.
    const surface = new SurfaceView();
    const clip = view(view(view(), view(surface)));
    make(clip);
    assert.equal(clip.listeners.length, 1);
    const laidOut = clip.listeners[0].onLayoutChange;
    laidOut();
    assert.deepEqual(crops, [90]);
    // Android sets the crop itself when it makes or resizes the surface.
    surface.visible = { bottom: 40 };
    surface.callbacks[0].surfaceChanged();
    laidOut();
    assert.deepEqual(crops, [90, 40, 40]);
    assert.equal(surface.callbacks.length, 1);

    // No engine view yet: nothing to crop.
    const empty = view();
    make(empty);
    empty.listeners[0].onLayoutChange();
    assert.equal(crops.length, 3);

    // Before Android 13 there is no call for it.
    build.VERSION.SDK_INT = 32;
    const old = view(new SurfaceView());
    make(old);
    assert.equal(old.listeners.length, 0);
  } finally {
    delete globalThis.clipView;
    if (before) globalThis.android = before;
    else delete globalThis.android;
  }
});

test('an Android canvas has no layer to change', () => {
  const canvas = { opacity: 1, android: {} };
  const service = nativeVideoSurface(fakeRoot(), canvas);
  const surface = service.create();
  surface.release();
  assert.deepEqual(canvas, { opacity: 1, android: {} });
});
