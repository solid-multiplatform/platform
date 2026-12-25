// TextField and SearchField on `/app`: the host's editor comes from the app
// context, so an app needs no Controls wrapper and no bounds.
import * as v from 'vitest';
import { createComponent, createSignal } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  Button,
  SearchField,
  TextField,
} from '@solid-multiplatform/platform/app';
import { appEntry } from '@solid-multiplatform/platform/app/entry';
import { useFocusManager } from '@solid-multiplatform/platform/focusManager';
import {
  Column,
  FocusGroup,
  Modal,
  Select,
} from '@solid-multiplatform/platform/primitives';
import type { Editor, EditorHost, EditorOptions } from '../src/sdk/editor.js';
import type { Rect } from '../src/sdk/input.js';
import { HostScope } from '../src/app/context.js';
import { activeElement } from '../src/core/activeElement.js';
import { hideFocusVisible } from '../src/core/focusManager.js';
import { sceneRect } from '../src/core/utils.js';
import { resetCapabilities, setCapabilities } from '../src/sdk/capabilities.js';
import {
  flush,
  KeyTarget,
  mountTestApp,
  type TestApp,
} from './contract-focus-helpers.js';
import { expectNoOverflow } from './verify/overflow.ts';
import { renderer } from './setup.js';

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

/**
 * A host whose editors record what the field asks of them. `focus`, `blur`
 * and `setBounds` count over every editor; `editors` keeps each one's own.
 * With `handOff`, focusing an editor ends the one that had the keyboard, as
 * the web input, a native field and the desktop editor do: its `onBlur` runs
 * then, before the scene's focus moves.
 */
function fakeEditorHost({ handOff = false } = {}) {
  const calls: EditorOptions[] = [];
  const focus = v.vi.fn();
  const blur = v.vi.fn();
  const setBounds = v.vi.fn<(rect: Rect, visible?: Rect) => void>();
  const dispose = v.vi.fn();
  const editors: Array<{ focus: v.Mock; blur: v.Mock }> = [];
  let active: EditorOptions | undefined;
  const host: EditorHost = {
    createEditor(options) {
      calls.push(options);
      let value = options.value ?? '';
      const own = { focus: v.vi.fn(), blur: v.vi.fn() };
      editors.push(own);
      return {
        focus() {
          own.focus();
          focus();
          if (!handOff || active === options) return;
          const previous = active;
          active = options;
          previous?.onBlur?.();
        },
        blur() {
          own.blur();
          blur();
          if (!handOff || active !== options) return;
          active = undefined;
          options.onBlur?.();
        },
        value: () => value,
        setValue(next) {
          value = next;
        },
        setBounds,
        dispose,
      } satisfies Editor;
    },
  };
  return { host, calls, editors, focus, blur, dispose, setBounds };
}

let stop: (() => void) | undefined;
let keys: KeyTarget;

async function mount(
  app: (host: EditorHost) => lng.JSX.Element,
  editors: EditorHost,
) {
  keys = new KeyTarget();
  const entry = appEntry(() => app(editors), {}, {});
  const before = lng.rootNode.children.slice();
  const dispose = renderer.render(() => {
    useFocusManager(undefined, keys);
    return createComponent(HostScope.Provider, {
      value: { target: 'web', text: editors },
      get children() {
        return entry.root();
      },
    });
  });
  stop = () => {
    dispose();
    for (const child of lng.rootNode.children.slice()) {
      if (before.includes(child)) continue;
      lng.rootNode.removeChild(child);
      (child as lng.ElementNode).destroy();
    }
  };
  await settle();
}

async function press(key: string) {
  keys.down(key);
  keys.up(key);
  await settle();
}

/** Mounts through `mountApp` (keys, scene pointer with Tab) with the `/app` context. */
async function mountApp(
  view: () => lng.JSX.Element,
  editors: EditorHost,
): Promise<TestApp> {
  const app = await mountTestApp(() => appEntry(view, {}, {}).root(), {
    editors,
  });
  stop = app.dispose;
  await settle();
  return app;
}

async function tap(app: TestApp, node: lng.ElementNode) {
  app.pointer.clickOn(node);
  await settle();
}

async function key(app: TestApp, name: string) {
  app.keys.down(name);
  app.keys.up(name);
  await settle();
}

/** The first node under the root that `match` accepts, depth first. */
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

const field = (label: string) =>
  find((n) => n.role === 'textbox' && n.ariaLabel === label)!;
/** The field's value box (the clip), its moving line and its text. */
const parts = (label: string) => {
  const outer = field(label);
  const box = outer.children[1] as lng.ElementNode;
  const line = box.children[0] as lng.ElementNode;
  return {
    outer,
    label: outer.children[0] as lng.ElementNode,
    box,
    line,
    text: line.children[0] as lng.ElementNode,
  };
};

v.beforeEach(() => {
  // Focus modality is module state: start each test with no key pressed.
  setCapabilities('web');
  hideFocusVisible();
});

v.afterEach(() => {
  stop?.();
  stop = undefined;
  resetCapabilities();
  v.vi.restoreAllMocks();
});

v.test(
  'a TextField opens the host editor on Enter and reports changes',
  async () => {
    const { host, calls, focus, dispose } = fakeEditorHost();
    const [value, setValue] = createSignal('initial');
    await mount(
      () => (
        <TextField
          label="Name"
          placeholder="Type here"
          autofocus
          value={value()}
          onChange={setValue}
        />
      ),
      host,
    );
    // Focus alone does not edit: autofocus at mount raised no editor (it would
    // raise the phone keyboard, or Roku's dialog, before anyone asked).
    v.expect(focus).not.toHaveBeenCalled();
    // Enter (OK on a remote) starts editing.
    await press('Enter');
    v.expect(calls).toHaveLength(1);
    v.expect(calls[0]).toMatchObject({
      label: 'Name',
      value: 'initial',
      purpose: 'text',
    });
    v.expect(focus).toHaveBeenCalledTimes(1);
    // While it edits, Enter again does not focus the editor a second time
    // (Roku's focus() would close and reopen its dialog).
    await press('Enter');
    v.expect(calls).toHaveLength(1);
    v.expect(focus).toHaveBeenCalledTimes(1);
    // Once the editor has ended, Enter opens the same editor again.
    calls[0]!.onBlur!();
    await press('Enter');
    v.expect(calls).toHaveLength(1);
    v.expect(focus).toHaveBeenCalledTimes(2);

    calls[0]!.onChange('Ada');
    v.expect(value()).toBe('Ada');
    v.expect(dispose).not.toHaveBeenCalled();
  },
);

v.test(
  'password, numeric and search fields ask for the right keyboard',
  async () => {
    const cases: Array<{
      app: () => lng.JSX.Element;
      purpose: string;
    }> = [
      {
        app: () => <TextField label="Secret" password autofocus />,
        purpose: 'new-password',
      },
      {
        app: () => <TextField label="Code" numeric autofocus />,
        purpose: 'number',
      },
      { app: () => <SearchField label="Find" autofocus />, purpose: 'search' },
    ];
    for (const { app, purpose } of cases) {
      const { host, calls } = fakeEditorHost();
      await mount(app, host);
      await press('Enter');
      v.expect(calls[0]?.purpose).toBe(purpose);
      stop?.();
      stop = undefined;
    }
  },
);

v.test(
  'an editing overlay follows a moved parent and stops following on blur',
  async () => {
    const { host, calls, setBounds } = fakeEditorHost();
    host.overlaysScene = true;
    let parent!: lng.ElementNode;
    await mount(
      () => (
        <view ref={parent} x={20} width={240} height={100}>
          <TextField label="Name" width={200} height={80} autofocus />
        </view>
      ),
      host,
    );
    await press('Enter');
    const scene = lng.getRenderer() as lng.DOMRendererMain;
    const frame = () => scene.emit('frameTick', {});
    frame();
    const first = setBounds.mock.lastCall![0];
    parent.x += 35;
    frame();
    v.expect(setBounds.mock.lastCall![0].x).toBe(first.x + 35);
    const moves = setBounds.mock.calls.length;
    frame();
    v.expect(setBounds).toHaveBeenCalledTimes(moves);
    calls[0]!.onBlur!();
    parent.x += 10;
    frame();
    v.expect(setBounds).toHaveBeenCalledTimes(moves);
  },
);

v.test('the field is inert on a host without an editor', async () => {
  await mount(
    () => <TextField label="Name" autofocus />,
    undefined as unknown as EditorHost,
  );
  // No throw while mounting or pressing keys; the field still draws.
  await press('Enter');
  v.expect(lng.rootNode.children.length).toBeGreaterThan(0);
});

v.describe('when the editor opens and closes', () => {
  v.test(
    'on a remote host (Roku): only OK opens it, and leaving the field closes it',
    async () => {
      setCapabilities('roku');
      const { host, editors, focus, blur } = fakeEditorHost();
      const app = await mountApp(
        () => (
          <Column autofocus>
            <TextField label="Email" />
            <TextField label="Password" password />
            <Button>Sign in</Button>
          </Column>
        ),
        host,
      );
      // Autofocus on the first field and D-pad traversal onto the second open
      // nothing: on Roku each would pop the modal keyboard dialog.
      v.expect(activeElement()).toBe(field('Email'));
      v.expect(focus).not.toHaveBeenCalled();
      await key(app, 'ArrowDown');
      v.expect(activeElement()).toBe(field('Password'));
      v.expect(focus).not.toHaveBeenCalled();
      // OK opens it, once.
      await key(app, 'Enter');
      v.expect(focus).toHaveBeenCalledTimes(1);
      await key(app, 'Enter');
      v.expect(focus).toHaveBeenCalledTimes(1);
      // Scene focus leaving the field releases its editor.
      await key(app, 'ArrowDown');
      v.expect(activeElement()?.children.length).toBeGreaterThan(0);
      v.expect(activeElement()).not.toBe(field('Password'));
      v.expect(blur).toHaveBeenCalledTimes(1);
      v.expect(editors).toHaveLength(1);
    },
  );

  v.test(
    'on a touch phone: a tap opens it, a tap elsewhere and a dialog close it, and a restore does not reopen it',
    async () => {
      setCapabilities('android');
      const { host, focus, blur } = fakeEditorHost();
      const [dialog, setDialog] = createSignal(false);
      let ok!: lng.ElementNode;
      const app = await mountApp(
        () => (
          <>
            <Column autofocus>
              <TextField label="Email" />
              <Button>Next</Button>
            </Column>
            <Modal
              visible={dialog}
              label="Check"
              onRequestClose={() => setDialog(false)}
            >
              <Button ref={ok} onPress={() => setDialog(false)}>
                OK
              </Button>
            </Modal>
          </>
        ),
        host,
      );
      // Autofocus at launch raises no keyboard.
      v.expect(activeElement()).toBe(field('Email'));
      v.expect(focus).not.toHaveBeenCalled();
      // A tap does.
      await tap(app, field('Email'));
      v.expect(focus).toHaveBeenCalledTimes(1);
      // A dialog over the field takes the keys: the editor resigns.
      setDialog(true);
      await settle();
      v.expect(activeElement()).toBe(ok);
      v.expect(blur).toHaveBeenCalledTimes(1);
      // Its close gives focus back to the field without raising the keyboard.
      setDialog(false);
      await settle();
      v.expect(activeElement()).toBe(field('Email'));
      v.expect(focus).toHaveBeenCalledTimes(1);
      // A tap on a button takes focus from an editing field and closes it.
      await tap(app, field('Email'));
      v.expect(focus).toHaveBeenCalledTimes(2);
      const next = find(
        (n) => n.parent === field('Email').parent && n !== field('Email'),
      )!;
      await tap(app, next);
      v.expect(activeElement()).toBe(next);
      v.expect(blur).toHaveBeenCalledTimes(2);
    },
  );

  v.test(
    'on a keyboard host (web): Tab onto a field edits it; editOnFocus edits at mount',
    async () => {
      const { host, editors, focus } = fakeEditorHost();
      const app = await mountApp(
        () => (
          <Column autofocus>
            <TextField label="Email" />
            <TextField label="Password" password />
          </Column>
        ),
        host,
      );
      v.expect(focus).not.toHaveBeenCalled();
      await key(app, 'Tab');
      v.expect(activeElement()).toBe(field('Password'));
      v.expect(focus).toHaveBeenCalledTimes(1);
      v.expect(editors).toHaveLength(1);
      stop?.();
      stop = undefined;

      hideFocusVisible();
      const search = fakeEditorHost();
      await mountApp(
        () => <TextField label="Search" editOnFocus autofocus />,
        search.host,
      );
      v.expect(search.focus).toHaveBeenCalledTimes(1);
    },
  );

  v.test(
    'a tap on a Select while a field edits resigns the field, and the menu closes onto the Select',
    async () => {
      const { host, focus, blur } = fakeEditorHost();
      const [genre, setGenre] = createSignal('jazz');
      const app = await mountApp(
        () => (
          <view>
            <TextField label="Name" />
            <Select
              y={200}
              label="Genre"
              value={genre}
              onChange={setGenre}
              options={[
                { value: 'jazz', label: 'Jazz' },
                { value: 'rock', label: 'Rock' },
              ]}
            />
          </view>
        ),
        host,
      );
      await tap(app, field('Name'));
      v.expect(focus).toHaveBeenCalledTimes(1);
      const trigger = find(
        (n) => n.ariaLabel === 'Genre' && n.ariaExpanded !== undefined,
      )!;
      await tap(app, trigger);
      v.expect(trigger.ariaExpanded).toBe(true);
      v.expect(blur).toHaveBeenCalledTimes(1);
      await key(app, 'Escape');
      v.expect(trigger.ariaExpanded).toBe(false);
      v.expect(activeElement()).toBe(trigger);
      v.expect(focus).toHaveBeenCalledTimes(1);
      v.expect(blur).toHaveBeenCalledTimes(1);
    },
  );
  for (const handOff of [false, true])
    v.test(
      `a tap from one field to another moves the editing (${handOff ? 'the host hands the keyboard over' : 'the field ends the old edit'})`,
      async () => {
        setCapabilities('android');
        const { host, editors } = fakeEditorHost({ handOff });
        const app = await mountApp(
          () => (
            <Column autofocus>
              <TextField label="A" />
              <TextField label="B" />
            </Column>
          ),
          host,
        );
        await tap(app, field('A'));
        await tap(app, field('B'));
        v.expect(activeElement()).toBe(field('B'));
        v.expect(editors).toHaveLength(2);
        v.expect(editors[0]!.focus).toHaveBeenCalledTimes(1);
        v.expect(editors[1]!.focus).toHaveBeenCalledTimes(1);
        // An editor the host already ended is not ended again (on Android a
        // second dismiss would hide the keyboard B just raised); one it did
        // not end, the field ends once.
        v.expect(editors[0]!.blur).toHaveBeenCalledTimes(handOff ? 0 : 1);
        v.expect(editors[1]!.blur).not.toHaveBeenCalled();
      },
    );

  v.test(
    'a tap on an editing field focuses its editor again; Enter does not',
    async () => {
      setCapabilities('android');
      const { host, focus } = fakeEditorHost();
      const app = await mountApp(() => <TextField label="A" autofocus />, host);
      await tap(app, field('A'));
      v.expect(focus).toHaveBeenCalledTimes(1);
      // Android's Back hid the keyboard and the native field kept its focus:
      // no blur reached the field. The next tap must raise the keyboard (and
      // only a focus() inside a tap raises iOS Safari's).
      await tap(app, field('A'));
      v.expect(focus).toHaveBeenCalledTimes(2);
      // A key never refocuses an open editor: Roku's would close and reopen.
      await key(app, 'Enter');
      v.expect(focus).toHaveBeenCalledTimes(2);
    },
  );

  v.test('disabling an editing field ends its edit', async () => {
    setCapabilities('android');
    const { host, focus, blur } = fakeEditorHost();
    const [disabled, setDisabled] = createSignal(false);
    const app = await mountApp(
      () => <TextField label="A" autofocus disabled={disabled()} />,
      host,
    );
    await tap(app, field('A'));
    v.expect(focus).toHaveBeenCalledTimes(1);
    // A form that disables its fields while it submits takes no more text.
    setDisabled(true);
    await settle();
    v.expect(blur).toHaveBeenCalledTimes(1);
    await tap(app, field('A'));
    v.expect(focus).toHaveBeenCalledTimes(1);
  });

  v.test(
    'an editing field that unmounts disposes its editor and ends nothing after',
    async () => {
      setCapabilities('android');
      const { host, blur, dispose } = fakeEditorHost();
      const [shown, setShown] = createSignal(true);
      const app = await mountApp(
        () => (
          <Column autofocus>
            {shown() ? <TextField label="A" /> : null}
            <Button>Next</Button>
          </Column>
        ),
        host,
      );
      await tap(app, field('A'));
      setShown(false);
      await settle();
      v.expect(dispose).toHaveBeenCalledTimes(1);
      // A blur after dispose would reach a removed native view.
      const blurredAt = blur.mock.invocationCallOrder[0];
      if (blurredAt !== undefined)
        v.expect(blurredAt).toBeLessThan(dispose.mock.invocationCallOrder[0]!);
    },
  );
});

v.describe('the field never draws outside its box', () => {
  const CHAR = 10;
  // jsdom lays nothing out: measure a text as 10 units a character and one
  // line of its lineHeight (20 without one), within its maxWidth when it is
  // contained, as a browser does.
  const measureText = () =>
    v.vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: Element) {
        const props = (
          this as unknown as {
            _node?: {
              props?: {
                text?: unknown;
                contain?: string;
                maxWidth?: number;
                lineHeight?: number;
              };
            };
          }
        )._node?.props;
        const text = props?.text;
        let width = typeof text === 'string' ? text.length * CHAR : 0;
        const height = typeof text === 'string' ? props?.lineHeight || 20 : 0;
        if (
          (props?.contain === 'width' || props?.contain === 'both') &&
          (props.maxWidth ?? 0) > 0
        )
          width = Math.min(width, props.maxWidth!);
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

  v.test(
    'a long value and a long password keep their end in view inside the content box',
    async () => {
      measureText();
      const email = 'a'.repeat(190) + '@example.c';
      const { host } = fakeEditorHost();
      await mountApp(
        () => (
          <Column autofocus gap={16} x={40} y={40}>
            <TextField
              label="A label far longer than the field it names, in some language"
              value={email}
              width={300}
            />
            <TextField
              label="Password"
              password
              value={'p'.repeat(40)}
              width={300}
            />
            <TextField label="Short" value="Ada" width={300} />
          </Column>
        ),
        host,
      );
      await settle();
      for (const name of [
        'A label far longer than the field it names, in some language',
        'Password',
      ]) {
        const { outer, label, box, line, text } = parts(name);
        // The box starts at the padding and ends at the padding.
        const content = outer.width - 2 * box.x;
        v.expect(box.clipping).toBeTruthy();
        v.expect(box.width).toBeLessThanOrEqual(content);
        v.expect(text.width).toBeGreaterThan(box.width);
        // The end of the text is at the end of the box.
        v.expect(line.x + text.width).toBe(box.width);
        v.expect(label.maxLines).toBe(1);
        v.expect(label.overflowSuffix).toBe('…');
        v.expect(label.contain).toBe('width');
        v.expect(label.width).toBeLessThanOrEqual(content);
      }
      // Text that fits starts at the box's start.
      v.expect(parts('Short').line.x).toBe(0);
      v.expect(parts('Password').text.text).toBe('•'.repeat(40));
      expectNoOverflow();
    },
  );

  v.test(
    'without a width the field takes the theme default and does not grow with its value',
    async () => {
      measureText();
      const [value, setValue] = createSignal('short');
      const { host } = fakeEditorHost();
      await mountApp(
        () => (
          <view>
            <TextField label="Name" value={value()} />
          </view>
        ),
        host,
      );
      const before = field('Name').width;
      v.expect(before).toBe(280);
      setValue('x'.repeat(120));
      await settle();
      v.expect(field('Name').width).toBe(before);
      const { box, line, text } = parts('Name');
      v.expect(line.x + text.width).toBe(box.width);
      expectNoOverflow();
    },
  );
  for (const width of [10, 16, 17])
    v.test(
      `a field ${width} wide, narrower than its text, draws nothing outside its box`,
      async () => {
        measureText();
        const { host } = fakeEditorHost();
        await mountApp(
          () => (
            <view x={40} y={40} width={400} height={300}>
              <TextField
                label="A long label for a narrow field"
                value="Ada Lovelace"
                width={width}
              />
            </view>
          ),
          host,
        );
        await settle();
        expectNoOverflow();
      },
    );
});

v.describe('the editor stands on the value box', () => {
  v.test(
    'under a scaled parent the editor gets the value box where it is drawn',
    async () => {
      const { host, setBounds } = fakeEditorHost();
      host.overlaysScene = true;
      const app = await mountApp(
        () => (
          <view x={100} y={50} width={600} height={400} scale={0.5} pivot={0.5}>
            <view x={20} y={30}>
              <TextField label="Name" width={300} autofocus />
            </view>
          </view>
        ),
        host,
      );
      await key(app, 'Enter');
      const { box, label, text } = parts('Name');
      const rect = setBounds.mock.lastCall![0];
      v.expect(rect).toEqual(sceneRect(box));
      // Scaled about the parent's centre, not its top-left corner.
      v.expect(rect.width).toBe(box.width * 0.5);
      v.expect(rect.x).toBe(100 + 300 + (20 + box.x - 300) * 0.5);
      // Editing hides only the value the editor now draws.
      v.expect(text.alpha).toBe(0);
      v.expect(label.alpha).toBe(1);
    },
  );

  v.test(
    'a field half outside a clipping parent hands the editor the visible part',
    async () => {
      const { host, setBounds } = fakeEditorHost();
      host.overlaysScene = true;
      const app = await mountApp(
        () => (
          <view x={0} y={0} width={150} height={300} clipping>
            <TextField label="Name" width={300} autofocus />
          </view>
        ),
        host,
      );
      await key(app, 'Enter');
      const [rect, visible] = setBounds.mock.lastCall!;
      v.expect(rect.width).toBe(parts('Name').box.width);
      v.expect(visible).toEqual({
        x: rect.x,
        y: rect.y,
        width: 150 - rect.x,
        height: rect.height,
      });
    },
  );
  v.test(
    'a field wholly outside its clip hands the editor an empty visible rect',
    async () => {
      const { host, setBounds } = fakeEditorHost();
      host.overlaysScene = true;
      const app = await mountApp(
        () => (
          <view x={0} y={0} width={150} height={20} clipping>
            <TextField label="Name" width={300} autofocus />
          </view>
        ),
        host,
      );
      await key(app, 'Enter');
      const [rect, visible] = setBounds.mock.lastCall!;
      v.expect(rect.height).toBeGreaterThan(0);
      v.expect(visible!.height).toBe(0);
    },
  );

  v.test("a clip's margins widen the visible rect", async () => {
    const { host, setBounds } = fakeEditorHost();
    host.overlaysScene = true;
    const app = await mountApp(
      () => (
        <view x={0} y={0} width={150} height={300} clipping={[0, 20, 0, 0]}>
          <TextField label="Name" width={300} autofocus />
        </view>
      ),
      host,
    );
    await key(app, 'Enter');
    const [rect, visible] = setBounds.mock.lastCall!;
    v.expect(visible).toEqual({ ...rect, width: 170 - rect.x });
  });
});

v.describe('text traits and the Return key', () => {
  v.test('the field hands its traits and its type to the host', async () => {
    const { host, calls } = fakeEditorHost();
    const app = await mountApp(
      () => (
        <TextField
          label="Code"
          autocapitalize="characters"
          autocorrect={false}
          returnKey="go"
          maxLength={6}
          autofocus
        />
      ),
      host,
    );
    await key(app, 'Enter');
    v.expect(calls[0]).toMatchObject({
      autocapitalize: 'characters',
      autocorrect: false,
      returnKey: 'go',
      maxLength: 6,
    });
    v.expect(calls[0]!.lineHeight).toBe(parts('Code').box.height);
    v.expect(calls[0]!.fontSize).toBeGreaterThan(0);
  });

  v.test(
    'Next edits the next field of the FocusGroup in the same key press',
    async () => {
      const { host, calls, editors } = fakeEditorHost({ handOff: true });
      host.overlaysScene = true;
      let email!: lng.ElementNode;
      let password!: lng.ElementNode;
      const submitted: string[] = [];
      const app = await mountApp(
        () => (
          <FocusGroup items={() => [email, password]} width={600} height={300}>
            <TextField
              ref={(el) => (email = el)}
              label="Email"
              purpose="email"
              returnKey="next"
              onSubmit={(text) => submitted.push(text)}
              autofocus
            />
            <view y={120}>
              <TextField
                ref={(el) => (password = el)}
                label="Password"
                purpose="current-password"
              />
            </view>
          </FocusGroup>
        ),
        host,
      );
      v.expect(email).toBe(field('Email'));
      await key(app, 'Enter');
      v.expect(calls).toHaveLength(1);
      v.expect(parts('Email').text.alpha).toBe(0);
      calls[0]!.onSubmit!('ada@example.org');
      // In the submit itself: a phone's keyboard moves to the next input
      // without closing, and iOS Safari lets it take the keyboard.
      v.expect(calls).toHaveLength(2);
      v.expect(calls[1]!.purpose).toBe('current-password');
      v.expect(editors[1]!.focus).toHaveBeenCalledTimes(1);
      await settle();
      v.expect(activeElement()).toBe(password);
      v.expect(editors[1]!.focus).toHaveBeenCalledTimes(1);
      v.expect(submitted).toEqual(['ada@example.org']);
      // The first field's edit ended when the second took the keyboard.
      v.expect(parts('Email').text.alpha).toBe(1);
      v.expect(parts('Password').text.alpha).toBe(0);
    },
  );

  v.test(
    'Next at the end of a group that does not wrap, or outside one, only submits',
    async () => {
      const { host, calls } = fakeEditorHost({ handOff: true });
      let only!: lng.ElementNode;
      const app = await mountApp(
        () => (
          <FocusGroup items={() => [only]} wrap={false}>
            <TextField
              ref={(el) => (only = el)}
              label="Name"
              returnKey="next"
              autofocus
            />
          </FocusGroup>
        ),
        host,
      );
      await key(app, 'Enter');
      calls[0]!.onSubmit!('Ada');
      await settle();
      v.expect(calls).toHaveLength(1);
      v.expect(activeElement()).toBe(only);
      stop?.();
      stop = undefined;
      const alone = fakeEditorHost({ handOff: true });
      const second = await mountApp(
        () => <TextField label="Name" returnKey="next" autofocus />,
        alone.host,
      );
      await key(second, 'Enter');
      alone.calls[0]!.onSubmit!('Ada');
      await settle();
      v.expect(alone.calls).toHaveLength(1);
      v.expect(activeElement()).toBe(field('Name'));
      stop?.();
      stop = undefined;
      // A group that does not list the field does not take it anywhere.
      const unlisted = fakeEditorHost({ handOff: true });
      let other!: lng.ElementNode;
      const third = await mountApp(
        () => (
          <FocusGroup items={() => [other]}>
            <TextField label="Name" returnKey="next" autofocus />
            <view
              ref={other}
              y={120}
              width={100}
              height={40}
              onEnter={() => {}}
            />
          </FocusGroup>
        ),
        unlisted.host,
      );
      await key(third, 'Enter');
      unlisted.calls[0]!.onSubmit!('Ada');
      await settle();
      v.expect(activeElement()).toBe(field('Name'));
    },
  );
});

v.afterAll(() => flush());
