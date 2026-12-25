// Keyboard avoidance on fixed layouts. A Screen keeps its column's layout and
// pans an undrawn keyboard layer with the keyboard, one renderer animation per
// keyboard change, just enough to show the focused element (Android's
// adjustPan). KeyboardAvoidingView makes room for its own overlap with the
// keyboard. A tap on a Screen's empty space dismisses the keyboard.
import * as v from 'vitest';
import { createSignal, type JSX } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { dismissKeyboard } from '@solid-multiplatform/platform';
import {
  Button,
  Screen,
  type ScreenProps,
} from '@solid-multiplatform/platform/app';
import {
  KeyboardAvoidingView,
  useFocusManager,
  type KeyboardAvoidingBehavior,
} from '@solid-multiplatform/platform/primitives';
import * as core from '../src/core/utils.js';
import { softKeyboard } from '../src/hosts/web-services/viewport.js';
import { webServices } from '../src/hosts/web-services/index.js';
import { setCapabilities } from '../src/sdk/capabilities.js';
import { motion } from '../src/core/motion/tokens.js';
import { createInputScope, createScenePointer } from '../src/sdk/input.js';
import { installServices, resetServices } from '../src/sdk/registry.js';
import * as viewport from '../src/sdk/viewport.js';
import {
  updateViewport,
  zeroInsets,
  type KeyboardAnimation,
  type ViewportInput,
} from '../src/sdk/viewport.js';
import { KeyTarget } from './contract-focus-helpers.js';
import { renderer } from './setup.js';
import { auditScreen } from './verify/overflow.js';

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

const phone: ViewportInput = {
  width: 390,
  height: 844,
  scale: 3,
  safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
  reducedMotion: false,
};
const linear = (duration: number): KeyboardAnimation => ({
  duration,
  easing: 'linear',
});
const showKeyboard = (height: number, animation?: KeyboardAnimation) =>
  updateViewport({ ...phone, keyboard: { height, animation } });

let dispose: (() => void) | undefined;
let keys: KeyTarget;

async function mount(view: () => JSX.Element) {
  keys = new KeyTarget();
  const stop = renderer.render(() => {
    useFocusManager(undefined, keys);
    return view();
  });
  dispose = () => {
    stop();
    for (const child of lng.rootNode.children.slice()) {
      lng.rootNode.removeChild(child);
      (child as lng.ElementNode).destroy();
    }
  };
  await settle();
}

/** The calls of `animate` on `node`, as [props, settings]. */
const animationsOf = (
  spy: v.MockInstance<lng.ElementNode['animate']>,
  node: lng.ElementNode,
) =>
  spy.mock.contexts
    .map((self, i) => (self === node ? spy.mock.calls[i] : undefined))
    .filter((call) => call !== undefined);

v.beforeEach(() => {
  setCapabilities('android');
  updateViewport(phone);
});

v.afterEach(() => {
  dispose?.();
  dispose = undefined;
  v.vi.restoreAllMocks();
  updateViewport({ ...phone, keyboard: { height: 0 } });
  setCapabilities('web');
});

v.describe('Screen', () => {
  let column!: lng.ElementNode;
  let fields: lng.ElementNode[];
  const form = (props: Partial<ScreenProps> = {}) => {
    fields = [];
    return mount(() => (
      <Screen ref={column} gap={8} {...props}>
        {Array.from({ length: 12 }, () => (
          <view
            ref={(node: lng.ElementNode) => fields.push(node)}
            width={300}
            height={56}
            onEnter={() => {}}
          />
        ))}
      </Screen>
    ));
  };
  /** Where the keyboard layer must move a field to show it with a 16 margin. */
  const offsetFor = (field: lng.ElementNode, keyboard: number) => {
    const rect = core.sceneRect(field);
    const need = rect.y + rect.height + 16 - (844 - keyboard);
    return Math.min(Math.max(need, 0), rect.y - 59 - 16);
  };

  v.it(
    'pans the focused field above the keyboard in one animation of its layer, and back',
    async () => {
      await form();
      const layer = column.parent!;
      v.expect([layer.width, layer.height, layer.y]).toEqual([390, 844, 0]);
      fields[10]!.setFocus();
      await settle();
      v.expect(lng.activeElement()).toBe(fields[10]);
      const offset = offsetFor(fields[10]!, 336);
      v.expect(offset).toBeGreaterThan(0);
      const before = [column.y, column.height];

      const writes: string[] = [];
      for (const key of ['y', 'height'] as const) {
        const own = Object.getOwnPropertyDescriptor(
          lng.ElementNode.prototype,
          key,
        )!;
        Object.defineProperty(column, key, {
          configurable: true,
          get() {
            return own.get!.call(this);
          },
          set(value: number) {
            writes.push(key);
            own.set!.call(this, value);
          },
        });
      }
      const animate = v.vi.spyOn(lng.ElementNode.prototype, 'animate');
      // No time passes between the host's keyboard and the move.
      const clock = v.vi
        .spyOn(performance, 'now')
        .mockReturnValue(performance.now());
      showKeyboard(336, linear(250));
      clock.mockRestore();
      const shown = animationsOf(animate, layer);
      v.expect(shown).toHaveLength(1);
      const [props, settings] = shown[0]!;
      v.expect(props).toEqual({ y: -offset });
      v.expect(settings!.easing).toBe('linear');
      v.expect(settings!.duration).toBe(250);
      // The layout is the same: the column is neither moved nor shrunk.
      v.expect(writes).toEqual([]);
      v.expect([column.y, column.height]).toEqual(before);

      await animate.mock.results.at(-1)!.value.waitUntilStopped();
      v.expect(layer.y).toBe(-offset);
      const landed = core.sceneRect(fields[10]!);
      v.expect(landed.y + landed.height).toBeLessThanOrEqual(844 - 336 - 16);

      showKeyboard(0, linear(250));
      const hidden = animationsOf(animate, layer);
      v.expect(hidden).toHaveLength(2);
      v.expect(hidden[1]![0]).toEqual({ y: 0 });
      await animate.mock.results.at(-1)!.value.waitUntilStopped();
      v.expect(layer.y).toBe(0);
      v.expect(writes).toEqual([]);
      delete (column as unknown as Record<string, unknown>).y;
      delete (column as unknown as Record<string, unknown>).height;
    },
  );

  v.it(
    'adds nothing the overflow audit finds: only what the pan moves off the top',
    async () => {
      fields = [];
      await mount(() => (
        <Screen ref={column} gap={8}>
          {Array.from({ length: 10 }, () => (
            <view
              ref={(node: lng.ElementNode) => fields.push(node)}
              width={300}
              height={56}
              onEnter={() => {}}
            />
          ))}
        </Screen>
      ));
      v.expect(auditScreen({ rules: { unsafe: false } }).findings).toEqual([]);
      fields[9]!.setFocus();
      await settle();
      const dismiss = v.vi.fn();
      const remove = installServices({ softKeyboard: { dismiss } });
      try {
        showKeyboard(336);
        const offset = -column.parent!.y;
        v.expect(offset).toBeGreaterThan(0);
        // The development audit's rules: a full-window tap target under the
        // bars (the root while the keyboard is up, as a Modal's barrier) is
        // not 'unsafe' content there.
        const found = auditScreen({ rules: { unsafe: false } }).findings;
        v.expect(found.length).toBeGreaterThan(0);
        for (const finding of found) {
          v.expect(finding.rule).toBe('cut-off');
          v.expect(fields).toContain(finding.node);
          v.expect(finding.by.top).toBeGreaterThan(0);
          v.expect(finding.rect.y).toBeLessThan(0);
        }
        // Every field the pan leaves on screen is clear.
        const moved = fields.filter((field) => core.sceneRect(field).y < 0);
        v.expect(found.map((finding) => finding.node)).toEqual(
          v.expect.arrayContaining(moved),
        );
      } finally {
        remove();
      }
    },
  );

  v.it('leaves a field the keyboard does not cover where it is', async () => {
    await form();
    fields[0]!.setFocus();
    await settle();
    const animate = v.vi.spyOn(lng.ElementNode.prototype, 'animate');
    showKeyboard(336, linear(250));
    showKeyboard(0, linear(250));
    v.expect(animationsOf(animate, column.parent!)).toEqual([]);
    v.expect(column.parent!.y).toBe(0);
  });

  v.it('without an animation from the host, moves at once', async () => {
    await form();
    fields[10]!.setFocus();
    await settle();
    const offset = offsetFor(fields[10]!, 336);
    const lower = offsetFor(fields[10]!, 300);
    v.expect(lower).toBe(offset - 36);
    showKeyboard(336);
    v.expect(column.parent!.y).toBe(-offset);
    // A second change measures from where the field rests: no compounding.
    showKeyboard(300);
    v.expect(column.parent!.y).toBe(-lower);
    showKeyboard(0);
    v.expect(column.parent!.y).toBe(0);
  });

  v.it(
    'measures nothing while the keyboard stays, and runs nothing for focus while it is down',
    async () => {
      await form();
      fields[10]!.setFocus();
      await settle();
      const measure = v.vi.spyOn(core, 'layoutRect');
      showKeyboard(336);
      // The spy sees the measure of the keyboard change itself.
      v.expect(measure).toHaveBeenCalledTimes(1);
      measure.mockClear();
      for (let i = 0; i < 10; i++)
        updateViewport({
          ...phone,
          keyboard: { height: 336 },
          // A change the avoidance does not depend on.
          insets: { systemGestures: { top: 0, right: i, bottom: 0, left: i } },
        });
      v.expect(measure).not.toHaveBeenCalled();
      showKeyboard(0);
      v.expect(column.parent!.y).toBe(0);

      fields[0]!.setFocus();
      await settle();
      const reads = v.vi.spyOn(viewport, 'keyboard');
      measure.mockClear();
      for (let i = 0; i < 20; i++) {
        keys.down('ArrowDown');
        keys.up('ArrowDown');
      }
      await settle();
      v.expect(lng.activeElement()).toBe(fields[11]);
      v.expect(reads).not.toHaveBeenCalled();
      v.expect(measure).not.toHaveBeenCalled();
    },
  );

  v.it(
    'moves with the focus while the keyboard is up, and not at all when turned off',
    async () => {
      await form();
      fields[1]!.setFocus();
      await settle();
      const offset = offsetFor(fields[10]!, 336);
      showKeyboard(336);
      v.expect(column.parent!.y).toBe(0);
      const animate = v.vi.spyOn(lng.ElementNode.prototype, 'animate');
      fields[10]!.setFocus();
      await settle();
      const moves = animationsOf(animate, column.parent!);
      v.expect(moves).toHaveLength(1);
      v.expect(moves[0]![0]).toEqual({ y: -offset });
      // A focus-driven scroll, not the keyboard's motion (it has finished):
      // it keeps moving under Reduced Motion.
      v.expect(moves[0]![1]).toEqual(motion().scroll);
      v.expect(moves[0]![1]!.role).toBe('scroll');
      dispose!();

      await form({ avoidKeyboard: false });
      fields[10]!.setFocus();
      await settle();
      showKeyboard(336, linear(250));
      v.expect(column.parent!.y).toBe(0);
    },
  );

  v.it(
    'moves back, animated, when focus leaves the screen while the keyboard is up',
    async () => {
      let outside!: lng.ElementNode;
      fields = [];
      await mount(() => (
        <>
          <Screen ref={column} gap={8}>
            {Array.from({ length: 12 }, () => (
              <view
                ref={(node: lng.ElementNode) => fields.push(node)}
                width={300}
                height={56}
                onEnter={() => {}}
              />
            ))}
          </Screen>
          <view ref={outside} width={10} height={10} onEnter={() => {}} />
        </>
      ));
      fields[10]!.setFocus();
      await settle();
      showKeyboard(336);
      v.expect(column.parent!.y).toBeLessThan(0);
      const animate = v.vi.spyOn(lng.ElementNode.prototype, 'animate');
      outside.setFocus();
      await settle();
      const moves = animationsOf(animate, column.parent!);
      v.expect(moves.map(([props]) => props)).toEqual([{ y: 0 }]);
    },
  );
});

v.describe('KeyboardAvoidingView', () => {
  const short = { ...phone, height: 600, safeArea: zeroInsets };
  const view = async (
    behavior: KeyboardAvoidingBehavior,
    y: number,
    wrap: (child: JSX.Element) => JSX.Element = (child) => child,
  ) => {
    let frame!: lng.ElementNode;
    updateViewport(short);
    await mount(() =>
      wrap(
        <KeyboardAvoidingView
          behavior={behavior}
          y={y}
          height={200}
          ref={(node) => (frame = node)}
        >
          <view width={10} height={10} />
        </KeyboardAvoidingView>,
      ),
    );
    updateViewport({ ...short, keyboard: { height: 250 } });
    const content = frame.children[0] as lng.ElementNode;
    return { frame, content };
  };

  v.it(
    'moves its content up by its overlap for position, and keeps y',
    async () => {
      const { frame, content } = await view('position', 300);
      v.expect([frame.y, frame.height]).toEqual([300, 200]);
      v.expect([content.y, content.height]).toEqual([-150, 200]);
      updateViewport({ ...short, keyboard: { height: 0 } });
      v.expect(content.y).toBe(0);
    },
  );

  v.it(
    'keeps its frame and ends its content box at the keyboard for padding',
    async () => {
      const { frame, content } = await view('padding', 300);
      v.expect([frame.y, frame.height]).toEqual([300, 200]);
      v.expect([content.y, content.height]).toEqual([0, 50]);
      updateViewport({ ...short, keyboard: { height: 0 } });
      v.expect(content.height).toBe(200);
    },
  );

  v.it('shrinks to end at the keyboard for height', async () => {
    const { frame } = await view('height', 300);
    v.expect([frame.y, frame.height]).toEqual([300, 50]);
    updateViewport({ ...short, keyboard: { height: 0 } });
    v.expect(frame.height).toBe(200);
  });

  v.it('changes nothing when it ends above the keyboard', async () => {
    for (const behavior of ['position', 'padding', 'height'] as const) {
      const { frame, content } = await view(behavior, 100);
      v.expect([frame.y, frame.height, content.y, content.height]).toEqual([
        100, 200, 0, 200,
      ]);
      dispose!();
      dispose = undefined;
    }
  });

  v.it('animates position with the keyboard', async () => {
    let frame!: lng.ElementNode;
    updateViewport(short);
    await mount(() => (
      <KeyboardAvoidingView
        behavior="position"
        y={300}
        height={200}
        ref={(node) => (frame = node)}
      />
    ));
    const content = frame.children[0] as lng.ElementNode;
    const animate = v.vi.spyOn(lng.ElementNode.prototype, 'animate');
    updateViewport({
      ...short,
      keyboard: { height: 250, animation: linear(100) },
    });
    const moves = animationsOf(animate, content);
    v.expect(moves).toHaveLength(1);
    v.expect(moves[0]![0]).toEqual({ y: -150 });
    await animate.mock.results.at(-1)!.value.waitUntilStopped();
    v.expect(content.y).toBe(-150);
  });

  v.it(
    'does nothing inside a Screen, which avoids the keyboard, and acts inside one that does not',
    async () => {
      const full = async (avoidKeyboard: boolean) => {
        let frame!: lng.ElementNode;
        updateViewport(short);
        await mount(() => (
          <Screen padding={0} avoidKeyboard={avoidKeyboard}>
            <KeyboardAvoidingView
              behavior="height"
              height={600}
              ref={(node) => (frame = node)}
            />
          </Screen>
        ));
        updateViewport({ ...short, keyboard: { height: 250 } });
        const height = frame.height;
        dispose!();
        dispose = undefined;
        return height;
      };
      v.expect(await full(true)).toBe(600);
      v.expect(await full(false)).toBe(350);
    },
  );

  v.it(
    'adds keyboardVerticalOffset to its overlap, and can be turned off',
    async () => {
      let frame!: lng.ElementNode;
      const [enabled, setEnabled] = createSignal(true);
      updateViewport(short);
      await mount(() => (
        <KeyboardAvoidingView
          behavior="height"
          y={100}
          height={200}
          keyboardVerticalOffset={60}
          enabled={enabled()}
          ref={(node) => (frame = node)}
        />
      ));
      updateViewport({ ...short, keyboard: { height: 250 } });
      // Its bottom (300) is 50 above the keyboard (350): 60 more makes 10.
      v.expect(frame.height).toBe(190);
      setEnabled(false);
      v.expect(frame.height).toBe(200);
    },
  );
});

v.describe('dismissing the keyboard', () => {
  v.it(
    'a tap on empty Screen space dismisses it, a tap on a control does not',
    async () => {
      const dismiss = v.vi.fn();
      const remove = installServices({ softKeyboard: { dismiss } });
      let app!: lng.ElementNode;
      let column!: lng.ElementNode;
      let button!: lng.ElementNode;
      const scope = createInputScope();
      await mount(() => {
        const root = (
          <view ref={app} width={390} height={844}>
            <Screen ref={column} padding={16}>
              <Button ref={button} onPress={() => {}}>
                Save
              </Button>
            </Screen>
          </view>
        );
        scope.connect(createScenePointer(app));
        return root;
      });
      const tap = (x: number, y: number) => {
        scope.down(1, { x, y });
        scope.up(1, { x, y });
      };
      // The Screen's root, above the keyboard layer.
      const root = () => column.parent!.parent!;
      try {
        v.expect(column.onMouseClick).toBeUndefined();
        v.expect(root().onMouseClick).toBeUndefined();
        tap(300, 600);
        tap(8, 400);
        v.expect(dismiss).not.toHaveBeenCalled();

        showKeyboard(336);
        v.expect(root().onMouseClick).toBeTypeOf('function');
        // Only the root takes it: what the keyboard moves does not become a
        // pointer target.
        v.expect(column.onMouseClick).toBeUndefined();
        v.expect(column.parent!.onMouseClick).toBeUndefined();
        tap(300, 400);
        v.expect(dismiss).toHaveBeenCalledTimes(1);
        const rect = core.sceneRect(button);
        tap(rect.x + 10, rect.y + 10);
        v.expect(dismiss).toHaveBeenCalledTimes(1);
        // The margins outside the column: the padding and the safe area.
        tap(8, 400);
        v.expect(dismiss).toHaveBeenCalledTimes(2);
        tap(200, 30);
        v.expect(dismiss).toHaveBeenCalledTimes(3);

        showKeyboard(0);
        v.expect(column.onMouseClick).toBeUndefined();
        v.expect(root().onMouseClick).toBeUndefined();
      } finally {
        scope.dispose();
        remove();
      }
    },
  );

  v.it('is off on a host without touch, and on request', async () => {
    let column!: lng.ElementNode;
    setCapabilities('android-tv');
    await mount(() => <Screen ref={column} />);
    showKeyboard(336);
    v.expect(column.onMouseClick).toBeUndefined();
    v.expect(column.parent!.parent!.onMouseClick).toBeUndefined();
    dispose!();
    setCapabilities('android');
    await mount(() => <Screen ref={column} dismissKeyboardOnTap={false} />);
    showKeyboard(336);
    v.expect(column.onMouseClick).toBeUndefined();
    v.expect(column.parent!.parent!.onMouseClick).toBeUndefined();
  });

  v.it("keeps the app's own click on the Screen", async () => {
    const clicked = v.vi.fn();
    const dismiss = v.vi.fn();
    const remove = installServices({ softKeyboard: { dismiss } });
    let column!: lng.ElementNode;
    await mount(() => <Screen ref={column} onMouseClick={clicked} />);
    v.expect(column.onMouseClick).toBe(clicked);
    showKeyboard(336);
    column.onMouseClick!.call(column, { x: 1, y: 1 }, column);
    v.expect([dismiss.mock.calls.length, clicked.mock.calls.length]).toEqual([
      1, 1,
    ]);
    remove();
  });

  v.it('dismissKeyboard() does nothing without a port', () => {
    resetServices();
    try {
      v.expect(() => dismissKeyboard()).not.toThrow();
    } finally {
      installServices(webServices);
    }
  });

  v.it('the web port blurs the focused input or textarea, nothing else', () => {
    const input = document.body.appendChild(document.createElement('input'));
    const area = document.body.appendChild(document.createElement('textarea'));
    const button = document.body.appendChild(document.createElement('button'));
    try {
      input.focus();
      v.expect(document.activeElement).toBe(input);
      softKeyboard.dismiss();
      v.expect(document.activeElement).not.toBe(input);
      area.focus();
      dismissKeyboard();
      v.expect(document.activeElement).not.toBe(area);
      button.focus();
      softKeyboard.dismiss();
      v.expect(document.activeElement).toBe(button);
    } finally {
      input.remove();
      area.remove();
      button.remove();
    }
  });
});
