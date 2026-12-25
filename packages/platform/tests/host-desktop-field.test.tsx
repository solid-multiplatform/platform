// The desktop host's text fields (packages/host-desktop/src/editor.ts and
// field.tsx) under the TextField primitive, and its Back (back.ts), against
// the DOM backend. The field is drawn inside the TextField's own value box:
// it moves, clips and hides with the field, and nothing follows it per
// frame. Editing keeps only the keys it implements, so the app's shortcuts
// and a single line's Up and Down go on; words, lines and undo follow each
// system's rules. The runtime's own tests (host-desktop/tests/run.sh) drive
// the same code in a real window; jsdom has no `__solid`, so a stub stands
// in for the runtime's text input, clipboard and event loop.
import * as v from 'vitest';
import { createComponent, createRoot, createSignal } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  Button,
  Column,
  Row,
  TextField,
} from '@solid-multiplatform/platform/app';
import { appEntry } from '@solid-multiplatform/platform/app/entry';
import { backKeys, isBackButton } from '../../host-desktop/src/back.js';
import {
  desktopEditors,
  type DesktopEditorHost,
} from '../../host-desktop/src/editor.js';
import { DesktopKeyboardEvent } from '../../host-desktop/src/keys.js';
import { HostScope } from '../src/app/context.js';
import { focusVisible } from '../src/core/focusManager.js';
import { createMemoryHistory } from '../src/core/history.js';
import { layoutRect } from '../src/core/utils.js';
import { createScreenHistory } from '../src/primitives/screenHistory.js';
import { resetCapabilities, setCapabilities } from '../src/sdk/capabilities.js';
import type { Editor, EditorHost } from '../src/sdk/editor.js';
import { createBackDispatcher } from '../src/sdk/shortcuts.js';
import {
  darkTheme,
  lightTheme,
  setColorScheme,
  useColorScheme,
} from '../src/sdk/theme.jsx';
import { flush, mountTestApp, type TestApp } from './contract-focus-helpers.js';
import { expectNoOverflow } from './verify/overflow.ts';
import { renderer } from './setup.js';

type Os = 'windows' | 'linux' | 'macos';

// jsdom's backend measures no text: the field asks the renderer, as the
// WebGL one answers. Ten units a character.
const backend = renderer.renderer as unknown as {
  measureText?: (props: { text: string }) => { w: number } | null;
  on(event: string, listener: () => void): void;
};
const realMeasureText = backend.measureText;
backend.measureText = (props) => ({ w: props.text.length * 10 });
v.afterAll(() => {
  if (realMeasureText === undefined) delete backend.measureText;
  else backend.measureText = realMeasureText;
});

/** What `__solid.text.words` answers: letters, digits and apostrophes. */
function words(text: string): number[] {
  const result: number[] = [];
  for (const match of text.matchAll(/[\p{L}\p{N}']+/gu)) {
    result.push(match.index, match.index + match[0].length);
  }
  return result;
}

/**
 * The runtime's `__solid`, as far as the editor host reads it. The event
 * loop's `listen` is called once, by the first subscription: its deliverer
 * serves every stub after it.
 */
let deliver: ((events: unknown[], count: number) => void) | undefined;
const ime: string[] = [];
let clipboard = '';
function installSolidStub(): void {
  ime.length = 0;
  clipboard = '';
  (globalThis as { __solid?: unknown }).__solid = {
    text: {
      graphemes: (text: string) =>
        [...text].map((_, index) => index).concat(text.length),
      words,
      start: () => ime.push('start'),
      stop: () => ime.push('stop'),
      area: () => ime.push('area'),
    },
    clipboard: {
      write: (text: string) => (clipboard = text),
      read: () => clipboard,
    },
    input: {
      listen: (handler: (events: unknown[], count: number) => void) => {
        deliver = handler;
      },
    },
  };
}

/** Text the input method committed into the focused field. */
const type = (text: string): void => {
  deliver!([{ type: 'textinput', text }], 1);
};

interface Mods {
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
  repeat?: boolean;
  code?: string;
}
const keyEvent = (
  type: 'keydown' | 'keyup',
  key: string,
  mods: Mods = {},
): DesktopKeyboardEvent =>
  new DesktopKeyboardEvent(type, {
    key,
    code: mods.code ?? (key.length === 1 ? `Key${key.toUpperCase()}` : key),
    repeat: mods.repeat,
    ctrlKey: mods.ctrl,
    shiftKey: mods.shift,
    altKey: mods.alt,
    metaKey: mods.meta,
  });

let app: TestApp | undefined;
let host: DesktopEditorHost | undefined;

v.beforeEach(() => {
  setCapabilities('desktop');
  installSolidStub();
});

v.afterEach(() => {
  app?.dispose();
  app = undefined;
  host?.dispose();
  host = undefined;
  delete (globalThis as { __solid?: unknown }).__solid;
  resetCapabilities();
  v.vi.restoreAllMocks();
});

/** The first node under `from` that `match` accepts, depth first. */
function find(
  match: (node: lng.ElementNode) => boolean,
  from: lng.ElementNode = lng.rootNode,
): lng.ElementNode | undefined {
  for (const child of from.children) {
    if (!lng.isElementNode(child)) continue;
    if (match(child)) return child;
    const found = find(match, child);
    if (found) return found;
  }
  return undefined;
}

/** All the texts drawn under `node`. */
const texts = (node: lng.ElementNode): string[] =>
  node.children.flatMap((child) =>
    lng.isElementNode(child)
      ? typeof child.text === 'string' && child.text !== ''
        ? [child.text]
        : texts(child)
      : [],
  );

interface Opened {
  /** The TextField's node, its value box, its own value text and the host's view. */
  field: lng.ElementNode;
  box: lng.ElementNode;
  sceneText: lng.ElementNode;
  view: lng.ElementNode;
  form: lng.ElementNode;
  button: lng.ElementNode;
  editors: Editor[];
  setBounds: v.Mock;
  changes: string[];
  /** The caret's x in the view, ten units a character. */
  caretX(): number;
  key(key: string, mods?: Mods): boolean;
}

/** A form with a TextField and a Button on `os`'s editor host; the field is clicked. */
async function openField(
  os: Os,
  props: {
    value?: string;
    multiline?: boolean;
    password?: boolean;
    blurOnSubmit?: boolean;
    width?: () => number;
  } = {},
): Promise<Opened> {
  host = desktopEditors(os);
  const editors: Editor[] = [];
  const setBounds = v.vi.fn();
  const desktop = host;
  const recording: EditorHost = {
    drawsInScene: true,
    createEditor(options) {
      const editor = desktop.createEditor(options);
      const place = editor.setBounds.bind(editor);
      editor.setBounds = (...args) => {
        setBounds(...args);
        place(...args);
      };
      editors.push(editor);
      return editor;
    },
  };
  const changes: string[] = [];
  let form!: lng.ElementNode;
  let button!: lng.ElementNode;
  // The `/app` context gives TextField its editor host, as startApp does.
  const view = () => (
    <view ref={form} width={800} height={600}>
      <TextField
        label="Name"
        placeholder="Type here"
        width={props.width?.() ?? 300}
        value={props.value}
        multiline={props.multiline}
        password={props.password}
        blurOnSubmit={props.blurOnSubmit}
        onChange={(next) => changes.push(next)}
      />
      <Button ref={button} y={200}>
        Done
      </Button>
    </view>
  );
  app = await mountTestApp(() => appEntry(view, {}, {}).root(), {
    editors: recording,
  });
  const field = find((node) => node.role === 'textbox')!;
  const box = field.children[1] as lng.ElementNode;
  const sceneText = (box.children[0] as lng.ElementNode)
    .children[0] as lng.ElementNode;
  // A click on the value box starts editing.
  app.pointer.clickOn(box);
  await flush();
  const drawn = box.children.at(-1) as lng.ElementNode;
  const opened: Opened = {
    field,
    box,
    sceneText,
    view: drawn,
    form,
    button,
    editors,
    setBounds,
    changes,
    caretX: () => (drawn.children.at(-1) as lng.ElementNode).x ?? 0,
    key: (key, mods) => desktop.handleKey(keyEvent('keydown', key, mods)),
  };
  return opened;
}

v.test(
  'the field is drawn inside its TextField and moves with it',
  async () => {
    const on = v.vi.spyOn(backend, 'on');
    const [width, setWidth] = createSignal(300);
    const f = await openField('linux', { width });
    // The view is the TextField's own: a child of its value box, which clips
    // it, at its origin and its size. Nothing is added to the root.
    v.expect(f.view.parent).toBe(f.box);
    v.expect(f.view).not.toBe(f.sceneText.parent);
    v.expect([f.view.x ?? 0, f.view.y ?? 0]).toEqual([0, 0]);
    v.expect([f.view.width, f.view.height]).toEqual([
      f.box.width,
      f.box.height,
    ]);
    v.expect(f.box.clipping).toBe(true);
    v.expect(
      lng.rootNode.children.some(
        (child) => lng.isElementNode(child) && child.zIndex === 10000,
      ),
    ).toBe(false);
    // Editing: the view draws, the scene's value is hidden under it, and the
    // empty field shows its placeholder in the scene's muted colour.
    v.expect(ime).toContain('start');
    v.expect(f.view.alpha).toBe(1);
    v.expect(f.sceneText.alpha).toBe(0);
    v.expect(texts(f.view)).toEqual(['Type here']);
    type('abc');
    v.expect(f.changes).toEqual(['abc']);
    v.expect(texts(f.view)).toEqual(['abc']);
    // Nothing follows the field frame by frame: it moves with its parent.
    v.expect(on.mock.calls.map(([event]) => event)).not.toContain('frameTick');
    const before = layoutRect(f.view).y;
    const calls = f.setBounds.mock.calls.length;
    f.form.y = 200;
    await flush();
    v.expect(layoutRect(f.view).y).toBe(before + 200);
    v.expect(f.setBounds.mock.calls.length).toBe(calls);
    // The field's box changes size while it edits (a window resize): the
    // view fills it again.
    setWidth(200);
    await flush();
    v.expect(f.box.width).toBeLessThan(200);
    v.expect([f.view.width, f.view.height]).toEqual([
      f.box.width,
      f.box.height,
    ]);
    // Scene focus leaves: the field ends, the view hides (and so takes no
    // pointer), and the scene draws the value again.
    f.button.setFocus();
    await flush();
    v.expect(f.view.alpha).toBe(0);
    v.expect(f.sceneText.alpha).toBe(1);
    v.expect(f.sceneText.text).toBe('abc');
    v.expect(ime.at(-1)).toBe('stop');
  },
);

v.test('the field being edited follows its theme', async () => {
  const f = await openField('linux', { value: 'abc' });
  const scheme = useColorScheme();
  try {
    // The system turns dark (or light) while the field edits: its text is
    // drawn in the new theme's ink, as the scene's own value is.
    const next = scheme === 'dark' ? lightTheme : darkTheme;
    setColorScheme(next.colorScheme);
    await flush();
    const drawn = () =>
      find(
        (node) => typeof node.text === 'string' && node.text !== '',
        f.view,
      )!;
    v.expect(texts(f.view)).toEqual(['abc']);
    v.expect(drawn().color).toBe(f.sceneText.color);
    // Emptied, it draws its placeholder in the theme's muted ink.
    f.key('a', { ctrl: true });
    f.key('Backspace');
    await flush();
    v.expect(texts(f.view)).toEqual(['Type here']);
    v.expect(drawn().color).toBe(next.colors.textMuted);
  } finally {
    setColorScheme(scheme);
  }
});

v.test(
  'a long value being edited draws nothing outside the field',
  async () => {
    // The DOM backend sizes text from the element's box: ten units a character.
    v.vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: Element) {
        const props = (
          this as unknown as {
            _node?: { props?: { text?: unknown; lineHeight?: number } };
          }
        )._node?.props;
        const text = props?.text;
        const width = typeof text === 'string' ? text.length * 10 : 0;
        const height = typeof text === 'string' ? props?.lineHeight || 20 : 0;
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: width,
          bottom: height,
          width,
          height,
          toJSON() {},
        } as DOMRect;
      });
    const f = await openField('linux');
    type('x'.repeat(60));
    await flush();
    // The end, where the caret is, stays in view.
    v.expect(f.caretX()).toBeLessThan(f.box.width ?? 0);
    v.expect(f.caretX()).toBeGreaterThan(0);
    expectNoOverflow();
  },
);

v.test(
  'a click that starts editing puts the caret where it landed',
  async () => {
    const f = await openField('linux', { value: 'abc def' });
    f.button.setFocus();
    await flush();
    v.expect(f.view.alpha).toBe(0);
    // Between the second and the third character of the value.
    const box = layoutRect(f.box);
    app!.pointer.click(box.x + 22, box.y + box.height / 2);
    await flush();
    v.expect(f.view.alpha).toBe(1);
    v.expect(f.caretX()).toBe(20);
    type('X');
    v.expect(f.changes.at(-1)).toBe('abXc def');
    // A click in the field while it edits moves the caret.
    app!.pointer.click(box.x + 61, box.y + box.height / 2);
    await flush();
    v.expect(f.caretX()).toBe(60);
  },
);

v.test('the field keeps only the keys it implements (Ctrl)', async () => {
  const f = await openField('linux');
  // The app's shortcuts go on, press and release.
  v.expect(f.key('s', { ctrl: true })).toBe(false);
  v.expect(f.key('f', { ctrl: true })).toBe(false);
  v.expect(f.key('w', { ctrl: true })).toBe(false);
  v.expect(host!.handleKey(keyEvent('keyup', 's', { ctrl: true }))).toBe(false);
  v.expect(f.key('Enter', { ctrl: true })).toBe(false);
  // Alt with a letter is a menu's; AltGr (Ctrl+Alt) types.
  v.expect(f.key('f', { alt: true })).toBe(false);
  v.expect(f.key('@', { ctrl: true, alt: true })).toBe(true);
  // Typing keys are the field's, and so are their releases.
  v.expect(f.key('a')).toBe(true);
  v.expect(host!.handleKey(keyEvent('keyup', 'a'))).toBe(true);
  // A release whose press the field did not take goes on: the press went to
  // the scene before the field had the keyboard.
  v.expect(host!.handleKey(keyEvent('keyup', 'Enter'))).toBe(false);
  // A single line has no lines: Up and Down go on, and focus moves.
  v.expect(f.key('ArrowUp')).toBe(false);
  v.expect(f.key('ArrowDown')).toBe(false);
  v.expect(f.key('F5')).toBe(false);
});

/**
 * A field between buttons in a Row, in a Column, clicked: keys reach it as
 * host.ts sends them, the field first and the focus manager after it.
 */
async function openInRow(os: Os, multiline = false) {
  host = desktopEditors(os);
  const desktop = host;
  let field!: lng.ElementNode;
  app = await mountTestApp(
    () =>
      appEntry(
        () => (
          <Column width={800} height={600}>
            <Button>Up</Button>
            <Row width={800} height={120}>
              <Button>Left</Button>
              <TextField
                ref={field}
                label="Name"
                multiline={multiline}
                value={multiline ? 'one\ntwo' : 'abc def'}
              />
              <Button>Right</Button>
            </Row>
            <Button>Down</Button>
          </Column>
        ),
        {},
        {},
      ).root(),
    { editors: desktop },
  );
  app.pointer.clickOn(field.children[1] as lng.ElementNode);
  await flush();
  const press = (key: string, mods: Mods = {}): void => {
    for (const type of ['keydown', 'keyup'] as const) {
      const event = keyEvent(type, key, mods);
      if (desktop.handleKey(event)) continue;
      for (const listener of app!.keys.listeners[type].slice()) {
        listener(event as never);
      }
    }
  };
  return { field, press };
}

v.test('an arrow never moves focus out of a field being edited', async () => {
  const cases: [Os, boolean, string, Mods][] = [
    // Alt+Left at the root, where Back has nothing to pop.
    ['linux', false, 'ArrowLeft', { alt: true }],
    ['linux', false, 'ArrowLeft', { alt: true, shift: true }],
    ['windows', false, 'ArrowRight', { ctrl: true, alt: true }],
    ['macos', false, 'ArrowLeft', { ctrl: true }],
    ['macos', false, 'ArrowRight', { ctrl: true, shift: true }],
    ['linux', false, 'ArrowUp', { shift: true }],
    ['macos', false, 'ArrowDown', { meta: true }],
    ['linux', true, 'ArrowUp', { ctrl: true }],
    ['macos', true, 'ArrowDown', { alt: true }],
  ];
  for (const [os, multiline, key, mods] of cases) {
    const f = await openInRow(os, multiline);
    const what = `${os} ${multiline ? 'text area' : 'field'} ${key} ${JSON.stringify(mods)}`;
    v.expect(lng.isFocused(f.field), what).toBe(true);
    f.press(key, mods);
    await flush();
    v.expect(lng.isFocused(f.field), what).toBe(true);
    v.expect(ime.at(-1), what).not.toBe('stop');
    app!.dispose();
    app = undefined;
    host!.dispose();
    host = undefined;
  }
  // A plain Up or Down leaves a single line, and the edit ends.
  const f = await openInRow('linux');
  f.press('ArrowDown');
  await flush();
  v.expect(lng.isFocused(f.field)).toBe(false);
  v.expect(ime.at(-1)).toBe('stop');
});

v.test('a modifier pressed while typing stays in the field', async () => {
  const f = await openInRow('linux');
  // The click that started editing shows no focus ring; neither does Shift.
  v.expect(focusVisible()).toBe(false);
  f.press('Shift', { shift: true, code: 'ShiftLeft' });
  f.press('Control', { ctrl: true, code: 'ControlLeft' });
  v.expect(focusVisible()).toBe(false);
  v.expect(lng.isFocused(f.field)).toBe(true);
});

v.test('a press on the field’s label keeps the keyboard', async () => {
  const f = await openField('linux', { value: 'abc def' });
  type('X');
  const label = f.field.children[0] as lng.ElementNode;
  const at = { x: (label.absX ?? 0) + 5, y: (label.absY ?? 0) + 5 };
  const press = (point: { x: number; y: number }) => {
    // The editor hears the runtime's press before the scene's pointer does.
    deliver!([{ type: 'pointerdown', button: 0, ...point }], 1);
    app!.pointer.click(point.x, point.y);
  };
  press(at);
  await flush();
  v.expect(ime).not.toContain('stop');
  v.expect(f.view.alpha).toBe(1);
  // The caret stays where typing left it.
  type('Y');
  v.expect(f.changes.at(-1)).toBe('abc defXY');
  // A press outside the field takes the keyboard from it.
  press({ x: 700, y: 500 });
  await flush();
  v.expect(ime.at(-1)).toBe('stop');
  v.expect(f.view.alpha).toBe(0);
});

v.test('undo takes back a run of typing, redo puts it back', async () => {
  const f = await openField('linux');
  type('a');
  type('b');
  type('c');
  // Moving the caret ends the run.
  f.key('ArrowLeft');
  f.key('ArrowRight');
  type(' ');
  type('d');
  type('e');
  type('f');
  v.expect(f.changes.at(-1)).toBe('abc def');
  v.expect(f.key('z', { ctrl: true })).toBe(true);
  v.expect(f.changes.at(-1)).toBe('abc');
  v.expect(f.caretX()).toBe(30);
  v.expect(f.key('y', { ctrl: true })).toBe(true);
  v.expect(f.changes.at(-1)).toBe('abc def');
  f.key('z', { ctrl: true });
  v.expect(f.key('z', { ctrl: true, shift: true })).toBe(true);
  v.expect(f.changes.at(-1)).toBe('abc def');
  // A run of deleting is a step of its own.
  f.key('Backspace');
  f.key('Backspace');
  v.expect(f.changes.at(-1)).toBe('abc d');
  f.key('z', { ctrl: true });
  v.expect(f.changes.at(-1)).toBe('abc def');
  f.key('z', { ctrl: true });
  f.key('z', { ctrl: true });
  v.expect(f.changes.at(-1)).toBe('');
  // Nothing left: undo does nothing.
  const count = f.changes.length;
  v.expect(f.key('z', { ctrl: true })).toBe(true);
  v.expect(f.changes.length).toBe(count);
  // A new edit drops what was undone.
  type('x');
  f.key('y', { ctrl: true });
  v.expect(f.changes.at(-1)).toBe('x');
});

v.test('Ctrl moves and deletes by word', async () => {
  const f = await openField('linux', { value: 'abc def' });
  v.expect(f.caretX()).toBe(70);
  v.expect(f.key('ArrowLeft', { ctrl: true })).toBe(true);
  v.expect(f.caretX()).toBe(40);
  f.key('ArrowLeft', { ctrl: true });
  v.expect(f.caretX()).toBe(0);
  // On Linux, as on a Mac, Right goes to the word's end.
  f.key('ArrowRight', { ctrl: true });
  v.expect(f.caretX()).toBe(30);
  f.key('ArrowRight', { ctrl: true });
  v.expect(f.caretX()).toBe(70);
  // Ctrl+Shift selects by word: typing replaces it.
  f.key('ArrowLeft', { ctrl: true, shift: true });
  type('xyz');
  v.expect(f.changes.at(-1)).toBe('abc xyz');
  v.expect(f.key('Backspace', { ctrl: true })).toBe(true);
  v.expect(f.changes.at(-1)).toBe('abc ');
  f.key('Home');
  v.expect(f.key('Delete', { ctrl: true })).toBe(true);
  v.expect(f.changes.at(-1)).toBe(' ');
  // Ctrl+End and Ctrl+Home: the text's ends.
  v.expect(f.key('End', { ctrl: true })).toBe(true);
  v.expect(f.caretX()).toBe(10);
});

v.test('shortcuts work on a layout without Latin letters', async () => {
  const f = await openField('linux');
  type('abc');
  type(' def');
  // A Russian layout: the keys type Cyrillic, the shortcuts are the physical
  // keys' (KeyA, KeyC, KeyZ).
  v.expect(f.key('ф', { ctrl: true, code: 'KeyA' })).toBe(true);
  v.expect(f.key('с', { ctrl: true, code: 'KeyC' })).toBe(true);
  v.expect(clipboard).toBe('abc def');
  v.expect(f.key('я', { ctrl: true, code: 'KeyZ' })).toBe(true);
  v.expect(f.changes.at(-1)).toBe('');
  // A shortcut the field does not have still goes on.
  v.expect(f.key('ы', { ctrl: true, code: 'KeyS' })).toBe(false);
});

v.test('on Windows Ctrl+Right goes to the next word’s start', async () => {
  const f = await openField('windows', { value: 'abc def' });
  f.key('Home');
  f.key('ArrowRight', { ctrl: true });
  v.expect(f.caretX()).toBe(40);
  f.key('ArrowRight', { ctrl: true });
  v.expect(f.caretX()).toBe(70);
  f.key('Home');
  f.key('Delete', { ctrl: true });
  v.expect(f.changes.at(-1)).toBe('def');
});

v.test('Return submits; it ends editing when the field asks', async () => {
  const f = await openField('linux', { blurOnSubmit: true });
  type('go');
  v.expect(f.key('Enter')).toBe(true);
  v.expect(f.view.alpha).toBe(0);
  v.expect(f.sceneText.alpha).toBe(1);
  v.expect(ime.at(-1)).toBe('stop');
  app!.dispose();
  host!.dispose();
  // Without blurOnSubmit, Return submits and editing goes on.
  const g = await openField('linux');
  v.expect(g.key('Enter')).toBe(true);
  v.expect(g.view.alpha).toBe(1);
});

v.test('a password is one word and keeps no history', async () => {
  const f = await openField('linux', { password: true });
  type('pa55');
  type(' word');
  v.expect(texts(f.view)).toEqual(['•••••••••']);
  f.key('ArrowLeft', { ctrl: true });
  v.expect(f.caretX()).toBe(0);
  f.key('ArrowRight', { ctrl: true });
  v.expect(f.caretX()).toBe(90);
  v.expect(f.key('z', { ctrl: true })).toBe(true);
  v.expect(f.changes.at(-1)).toBe('pa55 word');
});

v.test('a Mac: Option by word, Cmd to the ends, Cmd+Z', async () => {
  const f = await openField('macos', { value: 'abc def' });
  v.expect(f.key('ArrowLeft', { alt: true })).toBe(true);
  v.expect(f.caretX()).toBe(40);
  f.key('ArrowLeft', { alt: true });
  f.key('ArrowRight', { alt: true });
  v.expect(f.caretX()).toBe(30);
  v.expect(f.key('ArrowLeft', { meta: true })).toBe(true);
  v.expect(f.caretX()).toBe(0);
  v.expect(f.key('ArrowRight', { meta: true })).toBe(true);
  v.expect(f.caretX()).toBe(70);
  v.expect(f.key('Backspace', { alt: true })).toBe(true);
  v.expect(f.changes.at(-1)).toBe('abc ');
  v.expect(f.key('z', { meta: true })).toBe(true);
  v.expect(f.changes.at(-1)).toBe('abc def');
  v.expect(f.key('z', { meta: true, shift: true })).toBe(true);
  v.expect(f.changes.at(-1)).toBe('abc ');
  // Cmd+Backspace: to the line's start.
  v.expect(f.key('Backspace', { meta: true })).toBe(true);
  v.expect(f.changes.at(-1)).toBe('');
  // The app's: Cmd+S, Cmd+Y, Ctrl with a letter. Option types.
  v.expect(f.key('s', { meta: true })).toBe(false);
  v.expect(f.key('y', { meta: true })).toBe(false);
  v.expect(f.key('a', { ctrl: true })).toBe(false);
  v.expect(f.key('e', { alt: true })).toBe(true);
  // Ctrl's word moves are not a Mac's: Ctrl+Left moves nothing, and stays in
  // the field (in the scene it would move focus out of it).
  f.key('ArrowRight', { meta: true });
  const caret = f.caretX();
  v.expect(f.key('ArrowLeft', { ctrl: true })).toBe(true);
  v.expect(f.caretX()).toBe(caret);
});

v.test('in several lines Up and Down are the field’s', async () => {
  const f = await openField('macos', { value: 'one\ntwo', multiline: true });
  v.expect(f.key('ArrowUp')).toBe(true);
  type('!');
  v.expect(f.changes.at(-1)).toBe('one!\ntwo');
  v.expect(f.key('ArrowDown', { meta: true })).toBe(true);
  type('?');
  v.expect(f.changes.at(-1)).toBe('one!\ntwo?');
  v.expect(f.key('ArrowUp', { meta: true })).toBe(true);
  type('>');
  v.expect(f.changes.at(-1)).toBe('>one!\ntwo?');
  // A line's start, with a line break first.
  f.key('ArrowDown');
  f.key('ArrowLeft', { meta: true });
  type('|');
  v.expect(f.changes.at(-1)).toBe('>one!\n|two?');
});

v.test('Back: Alt+Left, Cmd+[ and the mouse back button pop one screen', () => {
  const history = createMemoryHistory('/');
  const back = createBackDispatcher();
  const handle = v.vi.spyOn(back, 'handle');
  let dispose!: () => void;
  const screens = createRoot((stop) => {
    dispose = stop;
    let made!: ReturnType<typeof createScreenHistory>;
    createComponent(HostScope.Provider, {
      value: { history, back } as never,
      get children() {
        made = createScreenHistory({
          capture: () => ({}),
          restore: () => undefined,
          fallbackPath: '/',
        });
        return undefined as never;
      },
    });
    return made;
  });
  try {
    const linux = backKeys(back, 'linux');
    screens.push('/one', {});
    screens.push('/two', {});
    v.expect(history.read().path).toBe('/two');
    const altLeft = { alt: true, code: 'ArrowLeft' };
    v.expect(linux.keydown(keyEvent('keydown', 'ArrowLeft', altLeft))).toBe(
      true,
    );
    v.expect(handle).toHaveBeenCalledTimes(1);
    v.expect(history.read().path).toBe('/one');
    // Its repeats are swallowed and go back no further; so is its release.
    v.expect(
      linux.keydown(
        keyEvent('keydown', 'ArrowLeft', { ...altLeft, repeat: true }),
      ),
    ).toBe(true);
    v.expect(handle).toHaveBeenCalledTimes(1);
    v.expect(history.read().path).toBe('/one');
    v.expect(linux.keyup(keyEvent('keyup', 'ArrowLeft', altLeft))).toBe(true);
    // A plain Left is not Back.
    v.expect(linux.keydown(keyEvent('keydown', 'ArrowLeft'))).toBe(false);

    // A Mac: Cmd+[, while Option+Left is a word move for the field.
    const mac = backKeys(back, 'macos');
    screens.push('/two', {});
    v.expect(
      mac.keydown(
        keyEvent('keydown', 'ArrowLeft', { alt: true, code: 'ArrowLeft' }),
      ),
    ).toBe(false);
    v.expect(
      mac.keydown(
        keyEvent('keydown', '[', { meta: true, code: 'BracketLeft' }),
      ),
    ).toBe(true);
    v.expect(history.read().path).toBe('/one');
    v.expect(handle).toHaveBeenCalledTimes(2);

    // The mouse's back button (X1) and nothing else.
    v.expect(isBackButton({ pointerType: 'mouse', button: 3 })).toBe(true);
    v.expect(isBackButton({ pointerType: 'mouse', button: 4 })).toBe(false);
    v.expect(isBackButton({ pointerType: 'mouse', button: 0 })).toBe(false);
    v.expect(isBackButton({ pointerType: 'touch', button: 3 })).toBe(false);

    // At the root nothing is popped and the key goes on: closing the window
    // is what ends a desktop app.
    back.handle();
    v.expect(history.read().path).toBe('/');
    v.expect(linux.keydown(keyEvent('keydown', 'ArrowLeft', altLeft))).toBe(
      false,
    );
  } finally {
    dispose();
  }
});
