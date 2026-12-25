// The NativeScript editor host (hosts/nativescript/editors.mjs): ending an
// edit hides the keyboard. NativeScript's dismissSoftInput hides it only for
// a view that has focus, and a collapsed (GONE) view has none, so the field
// must dismiss before it collapses. On an Android phone the IME stayed up
// after a tap on a button took the scene's focus from an editing field.
//
// The module imports the NativeScript runtime: a stand-in field models
// Android's focus rules here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const runtime = `
class Field {
  constructor() {
    this.listeners = {};
    this.focused = false;
    this._visibility = 'visible';
    this.keyboard = false;
    const field = this;
    this.android = {
      clearFocus() { field._lose(); },
      setBackground() {}, setPadding() {}, setIncludeFontPadding() {},
      setGravity() {}, post() {},
    };
  }
  on(name, fn) { this.listeners[name] = fn; }
  off(name) { delete this.listeners[name]; }
  _lose() {
    if (!this.focused) return;
    this.focused = false;
    this.listeners.blur?.();
  }
  get visibility() { return this._visibility; }
  // A GONE view cannot keep focus.
  set visibility(value) {
    this._visibility = value;
    if (value === 'collapsed') this._lose();
  }
  focus() { this.focused = true; this.keyboard = true; }
  // NativeScript: ad.dismissSoftInput returns unless the view has focus.
  dismissSoftInput() { if (this.focused) this.keyboard = false; }
}
export class TextField extends Field {}
export class TextView extends Field {}
export class Color {}
`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== '@nativescript/core') return next(specifier, context);
    return {
      url: 'data:text/javascript,' + encodeURIComponent(runtime),
      shortCircuit: true,
    };
  },
});
const { nativeEditorHost } =
  await import('../../hosts/nativescript/editors.mjs');

// focus() posts showSoftInput in a Runnable.
globalThis.java = {
  lang: {
    Runnable: class {
      constructor(body) {
        Object.assign(this, body);
      }
    },
  },
};

function root() {
  const children = [];
  return {
    children,
    addChild: (child) => children.push(child),
    removeChild: (child) => children.splice(children.indexOf(child), 1),
  };
}

test('ending an edit hides the keyboard and collapses the overlay', () => {
  const parent = root();
  let blurs = 0;
  const editor = nativeEditorHost(parent, 'android').createEditor({
    label: 'Email',
    overlay: true,
    onChange() {},
    onBlur: () => blurs++,
  });
  const field = parent.children[0];
  editor.focus();
  assert.equal(field.keyboard, true);
  editor.blur();
  assert.equal(field.keyboard, false, 'the keyboard is still up');
  assert.equal(field.visibility, 'collapsed');
  assert.equal(field.focused, false);
  assert.equal(blurs, 1);
});
