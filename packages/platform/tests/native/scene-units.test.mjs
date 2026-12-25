// The views a NativeScript host lays over the scene (hosts/nativescript):
// text fields, native controls and video surfaces get scene-unit rects, and
// place them in the root's own units (DIPs) at the scene's scale
// (scene-units.mjs). A 1080p TV at density 320 has a 960 dp root under a
// 1920-unit scene, so before, an editor landed at twice its position and
// size. Editor text is set in DIPs at the same scale: NativeScript's
// fontSize is SP, which applied the system font scale on top of the scene's.
//
// The modules import the NativeScript runtime and the platform: those
// resolve to stand-ins here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const runtime = `
class View {
  constructor() {
    this.listeners = {};
    this.textSizes = [];
    this.spSizes = [];
    // A stock EditText's options once NativeScript set the Return key.
    this.imeOptions = 6;
    const view = this;
    this.android = {
      setTextSize(...args) { view.textSizes.push(args); },
      getImeOptions: () => view.imeOptions,
      setImeOptions(value) { view.imeOptions = value; },
      setBackground() {}, setPadding() {}, setIncludeFontPadding() {},
      setGravity() {}, post() {}, clearFocus() {},
    };
  }
  on(name, fn) { this.listeners[name] = fn; }
  off(name) { delete this.listeners[name]; }
  // NativeScript's fontSize: TextView.setTextSize(number), which is SP.
  set fontSize(value) { this.spSizes.push(value); }
  get fontSize() { return this.spSizes.at(-1); }
}
export class TextField extends View {}
export class TextView extends View {}
export class Button extends View {}
export class Switch extends View {}
export class Slider extends View {}
export class Progress extends View {}
export class Label extends View {}
export class GridLayout {}
export class AbsoluteLayout {
  addChild(child) { (this.children ??= []).push(child); }
}
export class Color {}
`;
const stubs = {
  '@nativescript/core': runtime,
  '@solid-multiplatform/platform':
    'export const getRenderer = () => globalThis.sceneRenderer;',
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
const { sceneToHost } =
  await import('../../hosts/nativescript/scene-units.mjs');
const { nativeEditorHost } =
  await import('../../hosts/nativescript/editors.mjs');
const { nativeControls } =
  await import('../../hosts/nativescript/controls.mjs');
const { nativeVideoSurface } =
  await import('../../hosts/nativescript/video-surface.mjs');

const COMPLEX_UNIT_SP = 2;
const COMPLEX_UNIT_DIP = 1;
const IME_FLAG_NO_FULLSCREEN = 0x2000000;
const IME_FLAG_NO_EXTRACT_UI = 0x10000000;
globalThis.android = {
  util: { TypedValue: { COMPLEX_UNIT_DIP, COMPLEX_UNIT_SP } },
  view: {
    Gravity: { TOP: 48, CENTER_VERTICAL: 16, START: 8388611 },
    inputmethod: {
      EditorInfo: { IME_FLAG_NO_EXTRACT_UI, IME_FLAG_NO_FULLSCREEN },
    },
  },
  os: { Build: { VERSION: { SDK_INT: 36 } } },
};

/** The host's root layout, `width` x `height` DIPs, as NativeScript has it. */
function root(width, height) {
  const children = [];
  return {
    children,
    getActualSize: () => ({ width, height }),
    addChild(child) {
      children.push(child);
      // A child of a loaded layout is loaded as it is added.
      child.listeners?.loaded?.();
    },
    insertChild: (child, index) => children.splice(index, 0, child),
    removeChild: (child) => children.splice(children.indexOf(child), 1),
  };
}
/** The renderer of a `width` x `height` scene. */
const stage = (width, height) => () => ({ root: { w: width, h: height } });

const tv = () => ({ root: root(960, 540), renderer: stage(1920, 1080) });
const phone = () => ({ root: root(411, 914), renderer: stage(411, 914) });

const placement = (view) => ({
  x: view.marginLeft,
  y: view.marginTop,
  width: view.width,
  height: view.height,
});

test('a TV scene is half the root: 1920 units on 960 dp', () => {
  const { root: layout, renderer } = tv();
  assert.equal(sceneToHost(layout, renderer), 0.5);
  const handset = phone();
  assert.equal(sceneToHost(handset.root, handset.renderer), 1);
  // No scene, or a root not laid out yet: scene units are the root's.
  assert.equal(
    sceneToHost(layout, () => undefined),
    1,
  );
  assert.equal(sceneToHost({ getActualSize: () => undefined }, renderer), 1);
  // A scene of another shape is fitted at the smaller ratio, as drawn.
  assert.equal(sceneToHost(root(960, 600), renderer), 0.5);
});

test('a TV editor is placed on its scene rect at the scene scale', () => {
  const { root: layout, renderer } = tv();
  const editor = nativeEditorHost(layout, 'android-tv', renderer).createEditor({
    label: 'Search',
    overlay: true,
    onChange() {},
  });
  editor.setBounds({ x: 100, y: 50, width: 400, height: 60 });
  assert.deepEqual(placement(layout.children[0]), {
    x: 50,
    y: 25,
    width: 200,
    height: 30,
  });
});

test('a phone editor is placed one to one', () => {
  const { root: layout, renderer } = phone();
  const editor = nativeEditorHost(layout, 'android', renderer).createEditor({
    label: 'Name',
    onChange() {},
  });
  editor.setBounds({ x: 16, y: 120, width: 320, height: 44 });
  assert.deepEqual(placement(layout.children[0]), {
    x: 16,
    y: 120,
    width: 320,
    height: 44,
  });
});

test('editor text is the scene size in DIPs, never SP', () => {
  for (const [form, make, expected] of [
    ['android-tv', tv, 16],
    ['android', phone, 32],
  ]) {
    const { root: layout, renderer } = make();
    nativeEditorHost(layout, form, renderer).createEditor({
      label: 'Search',
      fontSize: 32,
      onChange() {},
    });
    const field = layout.children[0];
    assert.deepEqual(field.textSizes, [[COMPLEX_UNIT_DIP, expected]], form);
    assert.deepEqual(field.spSizes, [], `${form}: an SP size was set`);
  }
});

test("the keyboard never covers the scene with its own field: the IME flags join the field's options", () => {
  const { root: layout, renderer } = phone();
  nativeEditorHost(layout, 'android', renderer).createEditor({
    label: 'Name',
    onChange() {},
  });
  const field = layout.children[0];
  assert.equal(
    field.imeOptions,
    6 | IME_FLAG_NO_EXTRACT_UI | IME_FLAG_NO_FULLSCREEN,
  );
});

test('native controls are placed at the scene scale', () => {
  const { root: layout, renderer } = tv();
  globalThis.sceneRenderer = renderer();
  try {
    const button = nativeControls(layout, 'android-tv').create('button');
    button.update({
      bounds: { x: 100, y: 50, width: 400, height: 60 },
      label: 'Play',
    });
    assert.deepEqual(placement(layout.children[0]), {
      x: 50,
      y: 25,
      width: 200,
      height: 30,
    });
    // A text field of the control surface too.
    nativeControls(layout, 'android-tv')
      .createEditor({ label: 'Name', onChange() {} })
      .setBounds({ x: 10, y: 20, width: 30, height: 40 });
    assert.deepEqual(placement(layout.children[1]), {
      x: 5,
      y: 10,
      width: 15,
      height: 20,
    });
  } finally {
    delete globalThis.sceneRenderer;
  }
});

test('a video surface is placed at the scene scale', () => {
  const { root: layout, renderer } = tv();
  globalThis.sceneRenderer = {
    ...renderer(),
    registerShaderType() {},
  };
  try {
    const surface = nativeVideoSurface(layout, { android: {} }).create();
    surface.place({ x: 100, y: 50, width: 400, height: 60 });
    // The clipping layout is where the node is seen (all of it here); the
    // video fills it.
    const [clip] = layout.children;
    assert.deepEqual(placement(clip), {
      x: 50,
      y: 25,
      width: 200,
      height: 30,
    });
    assert.deepEqual(
      [
        surface.container.left,
        surface.container.top,
        surface.container.width,
        surface.container.height,
      ],
      [0, 0, 200, 30],
    );
  } finally {
    delete globalThis.sceneRenderer;
  }
});

test('the activity handles locale, layout direction and font scale changes itself', () => {
  for (const file of [
    '../../hosts/android/AndroidManifest.xml',
    '../../examples/android-tv/App_Resources/Android/src/main/AndroidManifest.xml',
  ]) {
    const manifest = readFileSync(new URL(file, import.meta.url), 'utf8');
    const changes = /android:configChanges="([^"]*)"/.exec(manifest)?.[1];
    assert.ok(changes, `${file}: no configChanges`);
    const handled = changes.split('|');
    for (const change of [
      'locale',
      'layoutDirection',
      'fontScale',
      'navigation',
      'uiMode',
      'density',
    ])
      assert.ok(handled.includes(change), `${file}: ${change} recreates`);
  }
});
