// The browser's text editor (src/hosts/web-services/editor.ts) and the web
// surface's touch styles (bindPointerEvents).
//
// The scene's key consumers (the focus manager, the Back dispatcher, Tab)
// listen on `document` in the bubble phase, and the editor's <input> is a
// child of the surface: a key the input stops never reaches them. A 5-way
// remote has no pointer to click elsewhere, so the keys that end an edit must
// end it, and the keys that leave a field must reach the scene. Every case
// here listens on the real document.
import * as v from 'vitest';
import './setup.js';
import { browserEditorHost } from '../src/hosts/web-services/editor.js';
import { bindPointerEvents } from '../src/hosts/web-services/pointer.js';
import type { EditorHost, EditorOptions } from '../src/sdk/editor.js';
import type { PointerSink } from '../src/sdk/input.js';

let parent: HTMLElement;
let downs: string[];
let ups: string[];
const onDown = (e: Event) => downs.push((e as KeyboardEvent).key);
const onUp = (e: Event) => ups.push((e as KeyboardEvent).key);

v.beforeEach(() => {
  parent = document.createElement('div');
  document.body.appendChild(parent);
  downs = [];
  ups = [];
  document.addEventListener('keydown', onDown);
  document.addEventListener('keyup', onUp);
});
v.afterEach(() => {
  document.removeEventListener('keydown', onDown);
  document.removeEventListener('keyup', onUp);
  parent.remove();
  Reflect.deleteProperty(navigator, 'maxTouchPoints');
});

function edit(
  options: Partial<EditorOptions> = {},
  host: EditorHost = browserEditorHost(parent),
) {
  const onBlur = v.vi.fn();
  const editor = host.createEditor({
    label: 'Name',
    overlay: true,
    onChange() {},
    onBlur,
    ...options,
  });
  editor.focus();
  const input = parent.querySelector('input, textarea') as HTMLInputElement;
  v.expect(document.activeElement).toBe(input);
  return { editor, input, onBlur };
}

interface KeyInit {
  keyCode?: number;
  isComposing?: boolean;
  shiftKey?: boolean;
}

function key(
  type: 'keydown' | 'keyup',
  target: EventTarget,
  name: string,
  init: KeyInit = {},
): KeyboardEvent {
  const event = new KeyboardEvent(type, {
    key: name,
    bubbles: true,
    cancelable: true,
    isComposing: init.isComposing === true,
    shiftKey: init.shiftKey === true,
  });
  // jsdom's KeyboardEvent has no keyCode init.
  if (init.keyCode !== undefined)
    Object.defineProperty(event, 'keyCode', { value: init.keyCode });
  target.dispatchEvent(event);
  return event;
}
const press = (target: EventTarget, name: string, init?: KeyInit) =>
  key('keydown', target, name, init);

v.describe('a remote can leave the field', () => {
  v.test(
    'single-line ArrowUp and ArrowDown end the edit and reach the scene',
    () => {
      for (const name of ['ArrowDown', 'ArrowUp']) {
        downs = [];
        const { editor, input, onBlur } = edit();
        const event = press(input, name);
        v.expect(document.activeElement).not.toBe(input);
        v.expect(onBlur).toHaveBeenCalledTimes(1);
        v.expect(downs).toEqual([name]);
        v.expect(event.defaultPrevented).toBe(false);
        editor.dispose();
      }
    },
  );

  v.test(
    'Escape, GoBack and the remote Back and IME keys end the edit without navigating',
    () => {
      const backs: Array<[string, number?]> = [
        ['Escape'],
        ['GoBack'],
        ['BrowserBack'],
        // web-tv's fixKey renames Tizen's and webOS's Back to Backspace before
        // the input sees it: the code decides.
        ['Backspace', 10009],
        ['Backspace', 461],
        // Tizen's IME Done and Cancel.
        ['Unidentified', 65376],
        ['Unidentified', 65385],
      ];
      for (const [name, keyCode] of backs) {
        downs = [];
        const { editor, input, onBlur } = edit();
        const event = press(input, name, { keyCode });
        v.expect(document.activeElement, `${name} ${keyCode}`).not.toBe(input);
        v.expect(onBlur).toHaveBeenCalledTimes(1);
        v.expect(downs, `${name} ${keyCode}`).toEqual([]);
        v.expect(event.defaultPrevented).toBe(true);
        editor.dispose();
      }
    },
  );

  v.test('Tab and Shift+Tab end the edit and reach the scene', () => {
    for (const shiftKey of [false, true]) {
      downs = [];
      const { editor, input } = edit();
      press(input, 'Tab', { shiftKey });
      v.expect(document.activeElement).not.toBe(input);
      v.expect(downs).toEqual(['Tab']);
      editor.dispose();
    }
  });

  v.test('the keys the input uses stay in it', () => {
    const { editor, input, onBlur } = edit();
    const used: Array<[string, number?]> = [
      ['a'],
      ['é'],
      [' '],
      ['ArrowLeft'],
      ['ArrowRight'],
      ['Home'],
      ['End'],
      ['Delete'],
      // A keyboard's Backspace deletes, on a TV too.
      ['Backspace', 8],
      ['Backspace'],
      ['Enter'],
    ];
    for (const [name, keyCode] of used) press(input, name, { keyCode });
    v.expect(downs).toEqual([]);
    v.expect(document.activeElement).toBe(input);
    v.expect(onBlur).not.toHaveBeenCalled();
    editor.dispose();
  });

  v.test('modifiers stay in the input, with their key-ups', () => {
    // A Shift that reached the focus manager would turn the focus ring on
    // along the focus path in the middle of typing a capital.
    const { editor, input } = edit();
    for (const name of ['Shift', 'Control', 'Alt', 'AltGraph', 'Meta']) {
      press(input, name);
      key('keyup', input, name);
    }
    press(input, 'CapsLock');
    v.expect(downs).toEqual([]);
    v.expect(ups).toEqual([]);
    v.expect(document.activeElement).toBe(input);
    editor.dispose();
  });

  v.test('every key while composing belongs to the IME', () => {
    const { editor, input } = edit();
    press(input, 'ArrowDown', { isComposing: true });
    press(input, 'Escape', { isComposing: true });
    press(input, 'Process', { keyCode: 229 });
    press(input, 'Tab', { keyCode: 229 });
    v.expect(downs).toEqual([]);
    v.expect(document.activeElement).toBe(input);
    editor.dispose();
  });

  v.test('in a multiline field Up and Down move the caret', () => {
    const { editor, input } = edit({ multiline: true });
    press(input, 'ArrowDown');
    press(input, 'ArrowUp');
    v.expect(document.activeElement).toBe(input);
    v.expect(downs).toEqual([]);
    editor.dispose();
  });

  v.test('Shift with Up or Down selects in the field', () => {
    const { editor, input } = edit();
    press(input, 'ArrowDown', { shiftKey: true });
    v.expect(document.activeElement).toBe(input);
    v.expect(downs).toEqual([]);
    editor.dispose();
  });

  v.test(
    'a key the input has no use for reaches the scene while the edit goes on',
    () => {
      const { editor, input } = edit();
      press(input, 'MediaPlayPause');
      v.expect(downs).toEqual(['MediaPlayPause']);
      v.expect(document.activeElement).toBe(input);
      editor.dispose();
    },
  );

  v.test('a key-up is stopped only when its key-down was', () => {
    // OK pressed on the scene opens the editor: its key-up then reaches the
    // input, and the scene, which saw the key go down, must see it go up.
    press(document.body, 'Enter');
    const { editor, input } = edit();
    key('keyup', input, 'Enter');
    v.expect(ups).toEqual(['Enter']);
    press(input, 'a');
    key('keyup', input, 'a');
    v.expect(ups).toEqual(['Enter']);
    editor.dispose();
  });

  v.test("a soft keyboard's key-ups stay in the input too", () => {
    // Chrome on Android with Gboard (recorded on the phone emulator): each
    // character goes down as 229 'Unidentified' and comes up as 229 and as
    // the character. 'l' and ' ' are mapped scene keys (Last, Space).
    const { editor, input } = edit();
    for (const [name, code] of [
      ['l', 76],
      [' ', 32],
    ] as const) {
      press(input, 'Unidentified', { keyCode: 229 });
      key('keyup', input, 'Unidentified', { keyCode: 229 });
      key('keyup', input, name, { keyCode: code });
    }
    v.expect(downs).toEqual([]);
    v.expect(ups).toEqual([]);
    // A named key the scene saw go down still comes up there.
    press(input, 'MediaPlayPause');
    key('keyup', input, 'MediaPlayPause');
    v.expect(ups).toEqual(['MediaPlayPause']);
    editor.dispose();
  });

  v.test('focus never scrolls the page', () => {
    const focus = v.vi.spyOn(HTMLElement.prototype, 'focus');
    try {
      const { editor } = edit();
      v.expect(focus).toHaveBeenCalledWith({ preventScroll: true });
      editor.dispose();
    } finally {
      focus.mockRestore();
    }
  });

  v.test('Enter submits; the field ends only when asked to', () => {
    const onSubmit = v.vi.fn();
    const kept = edit({ onSubmit });
    kept.input.value = 'abc';
    const event = press(kept.input, 'Enter');
    v.expect(onSubmit).toHaveBeenCalledWith('abc');
    v.expect(event.defaultPrevented).toBe(true);
    v.expect(document.activeElement).toBe(kept.input);
    kept.editor.dispose();
    const ended = edit({ onSubmit, blurOnSubmit: true });
    press(ended.input, 'Enter');
    v.expect(document.activeElement).not.toBe(ended.input);
    ended.editor.dispose();
  });

  v.test('an Enter that commits a composition does not submit', () => {
    const onSubmit = v.vi.fn();
    const { editor, input } = edit({ onSubmit });
    // Firefox flags it; Safari sends 229 with isComposing false.
    const flagged = press(input, 'Enter', { isComposing: true });
    const safari = press(input, 'Enter', { keyCode: 229 });
    v.expect(onSubmit).not.toHaveBeenCalled();
    v.expect(flagged.defaultPrevented).toBe(false);
    v.expect(safari.defaultPrevented).toBe(false);
    v.expect(downs).toEqual([]);
    v.expect(document.activeElement).toBe(input);
    // The Enter after the composition submits.
    press(input, 'Enter', { keyCode: 13 });
    v.expect(onSubmit).toHaveBeenCalledTimes(1);
    editor.dispose();
  });
});

v.describe('the input looks like the field', () => {
  v.test('font, line, colour and no box of its own', () => {
    const { editor, input } = edit({
      fontSize: 24,
      lineHeight: 32,
      color: 0xff0000ff,
    });
    editor.setBounds({ x: 10, y: 20, width: 300, height: 32 });
    const style = input.style;
    v.expect(style.fontSize).toBe('24px');
    v.expect(style.lineHeight).toBe('32px');
    // A browser serialises an opaque rgba() as rgb().
    v.expect(style.color).toBe('rgb(255, 0, 0)');
    v.expect(style.caretColor).toBe('rgba(255, 0, 0, 1)');
    v.expect(style.backgroundColor || style.background).toBe('transparent');
    v.expect(style.borderWidth || style.border).toMatch(/^0(px)?$/);
    v.expect(style.outline).toMatch(/^0(px)?$/);
    v.expect(style.padding).toMatch(/^0(px)?$/);
    v.expect(style.userSelect).toBe('text');
    v.expect([style.left, style.top, style.width, style.height]).toEqual([
      '10px',
      '20px',
      '300px',
      '32px',
    ]);
    editor.dispose();
    const half = edit({ color: 0x00ff0080 });
    v.expect(half.input.style.color).toBe('rgba(0, 255, 0, 0.502)');
    half.editor.dispose();
  });

  v.test(
    'on a touch screen the text is never below 16 px (iOS zooms the page)',
    () => {
      const desk = edit({ fontSize: 10 });
      desk.editor.setBounds({ x: 0, y: 0, width: 100, height: 14 });
      v.expect(desk.input.style.fontSize).toBe('10px');
      desk.editor.dispose();
      Object.defineProperty(navigator, 'maxTouchPoints', {
        value: 5,
        configurable: true,
      });
      const phone = edit({ fontSize: 10 });
      phone.editor.setBounds({ x: 0, y: 0, width: 100, height: 14 });
      v.expect(phone.input.style.fontSize).toBe('16px');
      phone.editor.dispose();
      const large = edit({ fontSize: 24 });
      v.expect(large.input.style.fontSize).toBe('24px');
      large.editor.dispose();
    },
  );
});

v.describe('text traits', () => {
  const attrs = (input: Element, names: string[]) =>
    Object.fromEntries(names.map((name) => [name, input.getAttribute(name)]));
  const traits = [
    'type',
    'inputmode',
    'autocomplete',
    'autocapitalize',
    'autocorrect',
    'spellcheck',
    'enterkeyhint',
    'maxlength',
  ];

  v.test(
    'a number is text with a numeric keyboard and no autocomplete token',
    () => {
      const { editor, input } = edit({ purpose: 'number' });
      v.expect(attrs(input, traits)).toEqual({
        type: 'text',
        inputmode: 'numeric',
        autocomplete: 'off',
        autocapitalize: 'none',
        autocorrect: 'off',
        spellcheck: 'false',
        enterkeyhint: null,
        maxlength: null,
      });
      editor.dispose();
    },
  );

  v.test(
    'credentials, email and codes are not capitalised or corrected',
    () => {
      for (const purpose of [
        'email',
        'username',
        'current-password',
        'new-password',
        'one-time-code',
      ] as const) {
        const { editor, input } = edit({ purpose });
        v.expect(
          attrs(input, ['autocapitalize', 'autocorrect', 'spellcheck']),
          purpose,
        ).toEqual({
          autocapitalize: 'none',
          autocorrect: 'off',
          spellcheck: 'false',
        });
        v.expect(input.getAttribute('autocomplete')).toBe(purpose);
        editor.dispose();
      }
      const email = edit({ purpose: 'email' });
      v.expect(email.input.type).toBe('email');
      email.editor.dispose();
      const code = edit({ purpose: 'one-time-code' });
      v.expect(code.input.getAttribute('inputmode')).toBe('numeric');
      code.editor.dispose();
    },
  );

  v.test('plain text keeps the platform defaults', () => {
    const { editor, input } = edit({ purpose: 'text' });
    v.expect(
      attrs(input, [
        'autocapitalize',
        'autocorrect',
        'spellcheck',
        'enterkeyhint',
      ]),
    ).toEqual({
      autocapitalize: null,
      autocorrect: null,
      spellcheck: null,
      enterkeyhint: null,
    });
    editor.dispose();
  });

  v.test('explicit traits win over the purpose', () => {
    const { editor, input } = edit({
      purpose: 'text',
      autocapitalize: 'words',
      autocorrect: false,
      returnKey: 'next',
      maxLength: 6,
    });
    v.expect(attrs(input, traits)).toMatchObject({
      autocapitalize: 'words',
      autocorrect: 'off',
      // Spell checking follows autocorrection unless set, as in UIKit.
      spellcheck: 'false',
      enterkeyhint: 'next',
      maxlength: '6',
    });
    editor.dispose();
    const search = edit({ purpose: 'search' });
    v.expect(search.input.getAttribute('enterkeyhint')).toBe('search');
    search.editor.dispose();
  });
});

v.describe('scene to page', () => {
  const tv = () =>
    browserEditorHost(parent, {
      // A 1920x1080 stage at half size, centred in a 1280x540 window.
      sceneToPage: () => ({ scale: 0.5, x: 160, y: 0 }),
    });

  v.test('a TV stage maps the rect and the font', () => {
    const { editor, input } = edit({ fontSize: 24, lineHeight: 32 }, tv());
    editor.setBounds({ x: 100, y: 100, width: 400, height: 50 });
    const style = input.style;
    v.expect([style.left, style.top, style.width, style.height]).toEqual([
      '210px',
      '50px',
      '200px',
      '25px',
    ]);
    v.expect(style.fontSize).toBe('12px');
    v.expect(style.lineHeight).toBe('16px');
    editor.dispose();
  });

  v.test(
    'the input is clipped to the visible rect, and hidden without ending the edit',
    () => {
      const { editor, input, onBlur } = edit({}, tv());
      const rect = { x: 100, y: 100, width: 400, height: 50 };
      // A clipping ancestor leaves the middle 200 x 30 on screen.
      editor.setBounds(rect, { x: 200, y: 110, width: 200, height: 30 });
      v.expect(input.style.clipPath).toBe('inset(5px 50px 5px 50px)');
      // Out of sight: clipped whole. Not visibility:hidden, which makes
      // Chromium blur a focused input (tests/webgl/web-editor-host.test.tsx).
      editor.setBounds(rect, { x: 100, y: 100, width: 0, height: 0 });
      v.expect(input.style.clipPath).toBe('inset(50%)');
      v.expect(input.style.visibility).toBe('');
      v.expect(document.activeElement).toBe(input);
      v.expect(onBlur).not.toHaveBeenCalled();
      editor.setBounds(rect, rect);
      v.expect(input.style.clipPath).toBe('');
      editor.dispose();
    },
  );
});

v.describe('the surface belongs to the scene on a touch screen', () => {
  /** jsdom's CSSStyleDeclaration drops touch-action and the -webkit- names. */
  function styleDouble(initial: Record<string, string>) {
    const values = new Map(Object.entries(initial));
    return {
      values,
      style: {
        getPropertyValue: (name: string) => values.get(name) ?? '',
        getPropertyPriority: () => '',
        setProperty: (name: string, value: string) =>
          void values.set(name, value),
        removeProperty: (name: string) => {
          const old = values.get(name) ?? '';
          values.delete(name);
          return old;
        },
      },
    };
  }
  const sink: PointerSink = {
    down: () => false,
    move() {},
    up() {},
    cancel() {},
    cancelAll() {},
    leave() {},
    wheel: () => false,
  };

  v.test(
    'no browser pan, zoom, overscroll, selection or callout; restored on dispose',
    () => {
      const surface = document.createElement('div');
      document.body.appendChild(surface);
      const { values, style } = styleDouble({
        'touch-action': 'pan-y',
        'user-select': 'auto',
      });
      Object.defineProperty(surface, 'style', { value: style });
      const stop = bindPointerEvents(surface, sink, (x, y) => ({ x, y }));
      v.expect(Object.fromEntries(values)).toEqual({
        'touch-action': 'none',
        'overscroll-behavior': 'none',
        'user-select': 'none',
        '-webkit-user-select': 'none',
        '-webkit-touch-callout': 'none',
        '-webkit-tap-highlight-color': 'transparent',
      });
      stop();
      v.expect(Object.fromEntries(values)).toEqual({
        'touch-action': 'pan-y',
        'user-select': 'auto',
      });
      surface.remove();
    },
  );
});
