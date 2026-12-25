import { viewport, updateViewport } from '../src/sdk/viewport.js';
import * as v from 'vitest';
import { createSignal, Show } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  Alert,
  Drawer,
  Menu,
  Modal,
  Popover,
  Sheet,
  Toast,
  Tooltip,
} from '@solid-multiplatform/platform/primitives';
import {
  currentFocusTrap,
  pushFocusTrap,
  useFocusManager,
} from '@solid-multiplatform/platform/focusManager';
import { createScenePointer } from '../src/sdk/input.js';
import { useI18n } from '../src/sdk/i18n.js';
import { renderer, waitForUpdate } from './setup.js';
import { KeyTarget, mount } from './contract-focus-helpers.js';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * A theme whose every colour is a value of its own, and no built-in theme's:
 * a node drawn with the wrong token, or with a colour of its own, cannot
 * pass for the right one. (The light theme's `surface` and `surfaceRaised`
 * are the same white, and the dialogs' old fixed palette was the dark
 * theme's.)
 */
const probe: lng.Theme = {
  ...lng.darkTheme,
  colors: {
    ...lng.darkTheme.colors,
    surface: 0x010101ff,
    surfaceRaised: 0x020202ff,
    text: 0x030303ff,
    textMuted: 0x040404ff,
    primary: 0x050505ff,
    onPrimary: 0x060606ff,
    border: 0x070707ff,
    focus: 0x080808ff,
    selection: 0x09090966,
    danger: 0x0a0a0aff,
  },
};

const texts = (node: unknown): string[] => {
  const current = node as { text?: string; children?: readonly unknown[] };
  if (typeof current.text === 'string') return [current.text];
  return (current.children ?? []).flatMap((child) => texts(child));
};

/** The `<text>` node that draws `label`. */
const textNode = (label: string) =>
  findAll(
    renderer.rootNode,
    (node) => (node as unknown as { text?: string }).text === label,
  )[0]!;

/** The colour a border style resolves to on a node. */
const ring = (node: lng.ElementNode) =>
  (node.border as { width: number; color: number } | undefined) ?? {
    width: 0,
    color: 0,
  };

const findAll = (
  node: unknown,
  predicate: (node: lng.ElementNode) => boolean,
  found: lng.ElementNode[] = [],
): lng.ElementNode[] => {
  if (!lng.isINode(node)) return found;
  if (lng.isElementNode(node) && predicate(node)) found.push(node);
  for (const child of node.children) findAll(child, predicate, found);
  return found;
};

v.describe('Modal', () => {
  v.it('moves focus into the panel and restores it on close', async () => {
    const [open, setOpen] = createSignal(false);
    let trigger!: lng.ElementNode;
    let panel!: lng.ElementNode;

    const dispose = renderer.render(() => {
      useFocusManager();
      return (
        <>
          <view
            ref={(node) => (trigger = node as lng.ElementNode)}
            width={100}
            height={40}
            autofocus
          />
          <Modal visible={open} label="Confirm" initialFocus={() => panel}>
            <view
              ref={(node) => (panel = node as lng.ElementNode)}
              width={320}
              height={200}
            />
          </Modal>
        </>
      );
    });

    await waitForUpdate();
    trigger.setFocus();
    await flush();
    v.expect(lng.activeElement()).toBe(trigger);

    setOpen(true);
    await waitForUpdate();
    await flush();
    v.expect(lng.activeElement()).toBe(panel);

    // The trap rejects focus on elements outside the dialog.
    trigger.setFocus();
    await flush();
    v.expect(lng.activeElement()).toBe(panel);

    setOpen(false);
    await waitForUpdate();
    await flush();
    v.expect(lng.activeElement()).toBe(trigger);
    dispose();
  });

  // The trap is pushed from a microtask. A dialog closed or unmounted before
  // that microtask runs must not leave a trap behind: a dead trap refuses
  // every focus move outside it, app-wide.
  for (const end of ['close', 'unmount'] as const) {
    v.it(
      `a dialog that ends (${end}) before its trap is pushed leaves no trap`,
      async () => {
        const [open, setOpen] = createSignal(false);
        const [mounted, setMounted] = createSignal(true);
        let outside!: lng.ElementNode;
        let other!: lng.ElementNode;
        const dispose = renderer.render(() => {
          useFocusManager();
          return (
            <>
              <view ref={(node) => (outside = node)} width={100} height={40} />
              <view
                ref={(node) => (other = node)}
                y={50}
                width={100}
                height={40}
              />
              <Show when={mounted()}>
                <Modal visible={open} label="Gone">
                  <view width={320} height={200} />
                </Modal>
              </Show>
            </>
          );
        });
        try {
          await waitForUpdate();
          outside.setFocus();
          await flush();
          v.expect(lng.activeElement()).toBe(outside);

          setOpen(true);
          if (end === 'close') setOpen(false);
          else setMounted(false);
          await flush();
          await waitForUpdate();

          v.expect(currentFocusTrap()).toBeUndefined();
          other.setFocus();
          await flush();
          v.expect(lng.activeElement()).toBe(other);
        } finally {
          dispose();
        }
      },
    );
  }

  v.it(
    'a dialog closed and reopened in one tick traps once and releases',
    async () => {
      const [open, setOpen] = createSignal(false);
      let outside!: lng.ElementNode;
      let inner!: lng.ElementNode;
      const dispose = renderer.render(() => {
        useFocusManager();
        return (
          <>
            <view ref={(node) => (outside = node)} width={100} height={40} />
            <Modal visible={open} label="Again">
              <view ref={(node) => (inner = node)} width={320} height={200} />
            </Modal>
          </>
        );
      });
      try {
        await waitForUpdate();
        outside.setFocus();
        await flush();
        setOpen(true);
        setOpen(false);
        setOpen(true);
        await flush();
        await waitForUpdate();
        const trap = currentFocusTrap();
        v.expect(trap).toBeDefined();
        v.expect(trap!.destroyed).not.toBe(true);
        v.expect(lng.activeElement()).toBe(inner);
        // Focus cannot leave while it is open.
        outside.setFocus();
        await flush();
        v.expect(lng.activeElement()).toBe(inner);
        setOpen(false);
        await flush();
        await waitForUpdate();
        v.expect(currentFocusTrap()).toBeUndefined();
        v.expect(lng.activeElement()).toBe(outside);
      } finally {
        dispose();
      }
    },
  );

  v.it('a destroyed trap root is dropped, not kept', async () => {
    let root!: lng.ElementNode;
    let other!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <>
        <view ref={(node) => (root = node)} width={100} height={40} />
        <view ref={(node) => (other = node)} y={50} width={100} height={40} />
      </>
    ));
    try {
      await waitForUpdate();
      pushFocusTrap(root);
      v.expect(currentFocusTrap()).toBe(root);
      root.parent!.removeChild(root);
      root.destroy();
      v.expect(currentFocusTrap()).toBeUndefined();
      other.setFocus();
      await flush();
      v.expect(lng.activeElement()).toBe(other);
    } finally {
      dispose();
    }
  });

  v.it(
    'an open dialog wants Back, so Android delivers it at the root',
    async () => {
      const [open, setOpen] = createSignal(false);
      const closed = v.vi.fn(() => setOpen(false));
      const back = lng.createBackDispatcher();
      let trigger!: lng.ElementNode;

      const dispose = renderer.render(() => {
        useFocusManager();
        return (
          <>
            <view
              ref={(node) => (trigger = node as lng.ElementNode)}
              width={100}
              height={40}
              autofocus
            />
            <Modal visible={open} label="Confirm" onRequestClose={closed}>
              <view width={320} height={200} />
            </Modal>
          </>
        );
      });

      await waitForUpdate();
      trigger.setFocus();
      await flush();
      v.expect(back.wants()).toBe(false);

      setOpen(true);
      await waitForUpdate();
      await flush();
      v.expect(back.wants()).toBe(true);
      // The press itself still closes the dialog once.
      v.expect(back.handle()).toBe(true);
      v.expect(closed).toHaveBeenCalledTimes(1);

      await waitForUpdate();
      await flush();
      v.expect(back.wants()).toBe(false);
      dispose();
    },
  );
});

v.describe('Toast', () => {
  v.it('runs onDismiss after its duration', async () => {
    const [open, setOpen] = createSignal(true);
    let dismissed = 0;
    const dispose = renderer.render(() => (
      <Toast
        visible={open}
        message="Saved"
        duration={20}
        onDismiss={() => {
          dismissed++;
          setOpen(false);
        }}
      />
    ));
    v.expect(open()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    v.expect(dismissed).toBe(1);
    v.expect(open()).toBe(false);
    dispose();
  });

  const actionOf = (label: string) =>
    findAll(
      renderer.rootNode,
      (node) => node.role === 'button' && node.ariaLabel === label,
    ).at(-1)!;
  const tapOn = (
    pointer: ReturnType<typeof createScenePointer>,
    x: number,
    y: number,
  ) => {
    pointer.down(1, { x, y });
    pointer.up(1, { x, y });
  };

  v.it(
    'the action is its own focusable button; the banner is not a focus stop',
    async () => {
      let actions = 0;
      let behind = 0;
      const id = `Undo-${Math.random()}`;
      const { target, dispose } = await mount(() => (
        <>
          <view
            width={1920}
            height={1080}
            onEnter={() => {
              behind++;
              return true;
            }}
          />
          <Toast
            visible
            message="Archived"
            actionLabel={id}
            duration={0}
            onAction={() => actions++}
          />
        </>
      ));
      const pointer = createScenePointer(lng.rootNode);
      try {
        const banner = textNode('Archived').parent!;
        const action = actionOf(id);
        v.expect(action.parent).toBe(banner);
        v.expect(banner.onEnter).toBeUndefined();
        v.expect(banner.onFocus).toBeUndefined();
        v.expect(banner.role).toBe('status');
        // The action lies inside the banner.
        v.expect(action.x + action.width).toBeLessThanOrEqual(banner.width);
        v.expect(action.y + action.height).toBeLessThanOrEqual(banner.height);
        // A tap on the message does nothing, and does not reach what is
        // under the banner.
        tapOn(pointer, (banner.absX || 0) + 24, (banner.absY || 0) + 30);
        await flush();
        v.expect([actions, behind]).toEqual([0, 0]);
        v.expect(lng.activeElement()).not.toBe(banner);
        // A tap on the action focuses it and runs it once.
        tapOn(
          pointer,
          (action.absX || 0) + action.width / 2,
          (action.absY || 0) + action.height / 2,
        );
        await flush();
        v.expect(lng.activeElement()).toBe(action);
        v.expect(actions).toBe(1);
        // Enter on the focused action runs it again.
        target.down('Enter');
        target.up('Enter');
        await flush();
        v.expect([actions, behind]).toEqual([2, 0]);
      } finally {
        pointer.dispose();
        dispose();
      }
    },
  );

  v.it(
    'the dismiss timer pauses while the action is focused or hovered, then runs out the time left',
    async () => {
      v.vi.useFakeTimers();
      // Post-mutation work (focus) runs in microtasks; fake timers leave
      // those alone.
      const ticks = async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      };
      const id = `Retry-${Math.random()}`;
      const [open, setOpen] = createSignal(true);
      let dismissed = 0;
      let outside!: lng.ElementNode;
      const dispose = renderer.render(() => {
        useFocusManager(undefined, new KeyTarget());
        return (
          <>
            <view ref={outside} width={100} height={100} onEnter={() => true} />
            <Toast
              visible={open}
              message="Offline"
              actionLabel={id}
              duration={1000}
              onDismiss={() => {
                dismissed++;
                setOpen(false);
              }}
            />
          </>
        );
      });
      const pointer = createScenePointer(lng.rootNode);
      try {
        await ticks();
        outside.setFocus();
        await ticks();
        v.vi.advanceTimersByTime(600);
        v.expect(dismissed).toBe(0);
        const action = actionOf(id);
        action.setFocus();
        await ticks();
        v.expect(lng.activeElement()).toBe(action);
        v.vi.advanceTimersByTime(10_000);
        v.expect(dismissed).toBe(0);
        outside.setFocus();
        await ticks();
        // 400 of the 1000 were left when focus arrived.
        v.vi.advanceTimersByTime(399);
        v.expect(dismissed).toBe(0);
        v.vi.advanceTimersByTime(1);
        v.expect(dismissed).toBe(1);

        // Hover holds it the same way.
        setOpen(true);
        await ticks();
        const again = actionOf(id);
        v.vi.advanceTimersByTime(500);
        const x = (again.absX || 0) + again.width / 2;
        const y = (again.absY || 0) + again.height / 2;
        pointer.move(1, { x, y });
        v.vi.advanceTimersByTime(10_000);
        v.expect(dismissed).toBe(1);
        pointer.move(1, { x: 50, y: 50 });
        v.vi.advanceTimersByTime(499);
        v.expect(dismissed).toBe(1);
        v.vi.advanceTimersByTime(1);
        v.expect(dismissed).toBe(2);
        // Hidden, it keeps no timer.
        v.expect(v.vi.getTimerCount()).toBe(0);
      } finally {
        pointer.dispose();
        dispose();
        v.vi.useRealTimers();
      }
    },
  );

  // A tap focuses the action before it runs, and focus holds the countdown:
  // unless the action ends the toast, a phone keeps it up for good.
  v.it(
    'running the action ends the toast (onAction, then onDismiss), as a SnackBar action does',
    async () => {
      v.vi.useFakeTimers();
      const ticks = async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      };
      const id = `Undo-${Math.random()}`;
      const [open, setOpen] = createSignal(true);
      const calls: string[] = [];
      const dispose = renderer.render(() => {
        useFocusManager(undefined, new KeyTarget());
        return (
          <Toast
            visible={open}
            message="Archived"
            actionLabel={id}
            duration={1000}
            onAction={() => calls.push('action')}
            onDismiss={() => {
              calls.push('dismiss');
              setOpen(false);
            }}
          />
        );
      });
      const pointer = createScenePointer(lng.rootNode);
      try {
        await ticks();
        const action = actionOf(id);
        tapOn(
          pointer,
          (action.absX || 0) + action.width / 2,
          (action.absY || 0) + action.height / 2,
        );
        await ticks();
        v.expect(calls).toEqual(['action', 'dismiss']);
        v.expect(open()).toBe(false);
        v.vi.advanceTimersByTime(5000);
        v.expect(calls).toEqual(['action', 'dismiss']);
        v.expect(v.vi.getTimerCount()).toBe(0);
      } finally {
        pointer.dispose();
        dispose();
        v.vi.useRealTimers();
      }
    },
  );

  v.it(
    'a hold that begins after the time is up (a busy frame) still ends the toast when it ends',
    async () => {
      v.vi.useFakeTimers();
      const ticks = async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      };
      const id = `Retry-${Math.random()}`;
      const [open, setOpen] = createSignal(true);
      let dismissed = 0;
      let outside!: lng.ElementNode;
      const dispose = renderer.render(() => {
        useFocusManager(undefined, new KeyTarget());
        return (
          <>
            <view ref={outside} width={100} height={100} onEnter={() => true} />
            <Toast
              visible={open}
              message="Offline"
              actionLabel={id}
              duration={1000}
              onDismiss={() => {
                dismissed++;
                setOpen(false);
              }}
            />
          </>
        );
      });
      try {
        await ticks();
        outside.setFocus();
        await ticks();
        // The clock passes the end before the timer gets to run.
        v.vi.setSystemTime(Date.now() + 1500);
        actionOf(id).setFocus();
        await ticks();
        outside.setFocus();
        await ticks();
        v.vi.advanceTimersByTime(10);
        v.expect(dismissed).toBe(1);
      } finally {
        dispose();
        v.vi.useRealTimers();
      }
    },
  );
});

v.describe('overlay primitives', () => {
  v.it(
    'mounts Alert, Popover, Menu and Tooltip without a focus trap leak',
    async () => {
      const anchor = { x: 40, y: 40, width: 120, height: 40 };
      const dispose = renderer.render(() => (
        <>
          <Alert visible title="Delete?" message="This cannot be undone" />
          <Popover visible anchor={anchor} label="Filters">
            <view width={100} height={40} />
          </Popover>
          <Menu
            visible
            anchor={anchor}
            items={[{ label: 'One' }, { label: 'Two', disabled: true }]}
          />
          <Tooltip visible anchor={anchor} label="Hint" />
        </>
      ));
      await waitForUpdate();
      dispose();
    },
  );
});

v.it(
  'keeps a sheet and toast above the keyboard and fills the bar area on dismissal',
  async () => {
    const original = viewport();
    const phone = {
      ...original,
      width: 400,
      height: 800,
      safeArea: { top: 20, right: 0, bottom: 24, left: 30 },
      keyboardInset: 300,
    };
    updateViewport(phone);
    const dispose = renderer.render(() => (
      <>
        <Sheet visible label="Actions" height={200}>
          <view width={10} height={10} />
        </Sheet>
        <Toast visible message="Message" duration={0} />
      </>
    ));
    try {
      await waitForUpdate();
      const sheet = textNode('Actions').parent!.parent!;
      const toast = textNode('Message').parent!;
      v.expect(sheet.y).toBe(300);
      v.expect(sheet.height).toBe(200);
      v.expect(toast.y + toast.height).toBe(476);
      v.expect(toast.x).toBe(54);
      updateViewport({ ...phone, keyboardInset: 0 });
      await waitForUpdate();
      v.expect(sheet.y).toBe(576);
      v.expect(sheet.y + sheet.height).toBe(800);
      v.expect(toast.y + toast.height).toBe(752);
    } finally {
      dispose();
      updateViewport(original);
    }
  },
);

v.describe('Drawer', () => {
  v.it(
    'reaches the close button from the content and Enter closes it',
    async () => {
      const [open, setOpen] = createSignal(true);
      const { target, dispose } = await mount(() => (
        <Drawer
          visible={open}
          label="Navigation"
          onRequestClose={() => setOpen(false)}
        >
          <view width={200} height={40} onEnter={() => {}} />
        </Drawer>
      ));
      await flush();
      await flush();
      // Without an initialFocus the drawer opens in the app's content.
      const first = lng.activeElement();
      v.expect(first).toBeDefined();
      v.expect(first?.ariaLabel).not.toBe('Close');

      // Down past the content reaches the close button; Enter activates it.
      target.down('ArrowDown');
      target.up('ArrowDown');
      await flush();
      v.expect(lng.activeElement()?.ariaLabel).toBe('Close');

      target.down('Enter');
      target.up('Enter');
      await flush();
      v.expect(open()).toBe(false);
      dispose();
    },
  );

  v.it(
    'reaches the close button from the content and Enter closes it after moving up',
    async () => {
      const [open, setOpen] = createSignal(true);
      const { target, dispose } = await mount(() => (
        <Drawer
          visible={open}
          label="Navigation"
          onRequestClose={() => setOpen(false)}
        >
          <view width={200} height={40} onEnter={() => {}} />
        </Drawer>
      ));
      await flush();
      await flush();
      target.down('ArrowDown');
      target.up('ArrowDown');
      await flush();
      v.expect(lng.activeElement()?.ariaLabel).toBe('Close');
      target.down('ArrowUp');
      target.up('ArrowUp');
      await flush();
      v.expect(lng.activeElement()?.ariaLabel).not.toBe('Close');
      dispose();
    },
  );

  v.it(
    'opens on the leading edge (left in English, right in Arabic) with a drawn close icon',
    async () => {
      const i18n = useI18n();
      const before = i18n.locale();
      const [side, setSide] = createSignal<'start' | 'end'>('start');
      i18n.setLocale('en');
      const dispose = renderer.render(() => (
        <Drawer visible label="Sections" side={side()} width={300}>
          <view width={200} height={40} onEnter={() => {}} />
        </Drawer>
      ));
      try {
        await waitForUpdate();
        const panel = textNode('Sections').parent!;
        const r = lng.useTheme().radius.medium;
        const right = viewport().width - 300;
        v.expect([panel.x, panel.borderRadius]).toEqual([0, [0, r, r, 0]]);
        i18n.setLocale('ar');
        await waitForUpdate();
        v.expect([panel.x, panel.borderRadius]).toEqual([right, [r, 0, 0, r]]);
        setSide('end');
        await waitForUpdate();
        v.expect(panel.x).toBe(0);
        i18n.setLocale('en');
        await waitForUpdate();
        v.expect(panel.x).toBe(right);

        // The close button draws the framework's close icon, not a letter.
        const close = findAll(
          panel,
          (node) => node.role === 'button' && node.ariaLabel === 'Close',
        )[0]!;
        v.expect(texts(close)).toEqual([]);
        const icon = close.children[0] as lng.ElementNode;
        v.expect(String(icon.src)).toMatch(/\/close\.png$/);
      } finally {
        i18n.setLocale(before);
        dispose();
      }
    },
  );

  v.it('traps focus in the panel and restores the trigger', async () => {
    const [open, setOpen] = createSignal(false);
    let trigger!: lng.ElementNode;
    let panel!: lng.ElementNode;

    const dispose = renderer.render(() => {
      useFocusManager();
      return (
        <>
          <view ref={trigger} width={100} height={40} autofocus />
          <Drawer
            visible={open}
            label="Navigation"
            initialFocus={() => panel}
            onRequestClose={() => setOpen(false)}
          >
            <view ref={panel} width={200} height={40} />
          </Drawer>
        </>
      );
    });

    await waitForUpdate();
    trigger.setFocus();
    await flush();
    v.expect(lng.activeElement()).toBe(trigger);

    setOpen(true);
    await waitForUpdate();
    await flush();
    v.expect(lng.activeElement()).toBe(panel);

    // Focus outside the drawer is rejected while it is open.
    trigger.setFocus();
    await flush();
    v.expect(lng.activeElement()).toBe(panel);

    setOpen(false);
    await waitForUpdate();
    await flush();
    v.expect(lng.activeElement()).toBe(trigger);
    dispose();
  });
});

v.describe('dialog surfaces', () => {
  v.it('all use the theme radius', async () => {
    const theme = probe;
    const dispose = renderer.render(() => (
      <lng.ThemeProvider theme={probe}>
        <Alert visible title="Title" message="Message" />
        <Sheet visible label="Sheet">
          <view width={10} height={10} />
        </Sheet>
        <Popover
          visible
          anchor={{ x: 0, y: 0, width: 10, height: 10 }}
          label="Popover"
        >
          <view width={10} height={10} />
        </Popover>
        <Drawer visible label="Drawer">
          <view width={10} height={10} />
        </Drawer>
        {/* The modal's own surface: the panel an app puts in it honours the
            theme radius the way Alert's does, and Modal leaves it alone. */}
        <Modal visible label="Modal">
          <view
            width={480}
            height={260}
            color={0x142235ff}
            borderRadius={theme.radius.medium}
          />
        </Modal>
      </lng.ThemeProvider>
    ));
    try {
      await waitForUpdate();
      const find = (predicate: (node: lng.ElementNode) => boolean) =>
        findAll(renderer.rootNode, predicate)[0]!;

      // The alert's panel is found by what it holds, not by its colour, so
      // the colour can be asserted: the raised surface, which this theme
      // keeps apart from `surface`.
      const alert = textNode('Title').parent!;
      v.expect(alert.width).toBe(360);
      v.expect(theme.colors.surface).not.toBe(theme.colors.surfaceRaised);
      v.expect(alert.color).toBe(theme.colors.surfaceRaised);
      const sheet = textNode('Sheet').parent!.parent!;
      v.expect(sheet.color).toBe(theme.colors.surfaceRaised);
      const popover = find(
        (node) =>
          node.color === theme.colors.surfaceRaised && node.width === 280,
      );
      const drawer = find((node) => node.width === 360 && node.height === 1080);

      const modal = find((node) => node.color === 0x142235ff);
      v.expect(modal.borderRadius).toBe(theme.radius.medium);
      v.expect(alert.borderRadius).toBe(theme.radius.medium);
      v.expect(popover.borderRadius).toBe(theme.radius.medium);
      v.expect(sheet.borderRadius).toEqual([
        theme.radius.medium,
        theme.radius.medium,
        0,
        0,
      ]);
      v.expect(drawer.borderRadius).toEqual([
        0,
        theme.radius.medium,
        theme.radius.medium,
        0,
      ]);
    } finally {
      dispose();
    }
  });
});

// The dialogs drew a fixed dark palette whatever the app's theme was.
v.describe('dialog colours come from the theme', () => {
  v.it('Alert: panel, text and both actions', async () => {
    const [destructive, setDestructive] = createSignal(false);
    const dispose = renderer.render(() => (
      <lng.ThemeProvider theme={probe}>
        <Alert
          visible
          title="Delete the file?"
          message="This cannot be undone"
          confirmLabel="Delete"
          cancelLabel="Keep"
          destructive={destructive()}
        />
      </lng.ThemeProvider>
    ));
    await waitForUpdate();
    const c = probe.colors;
    const title = textNode('Delete the file?');
    v.expect(title.color).toBe(c.text);
    v.expect(title.parent!.color).toBe(c.surfaceRaised);
    v.expect(textNode('This cannot be undone').color).toBe(c.textMuted);

    const keep = textNode('Keep');
    const cancel = keep.parent!;
    v.expect(keep.color).toBe(c.text);
    v.expect(cancel.color).toBe(c.surfaceRaised);
    // The same surface as the panel: a line in the border colour shows it.
    v.expect(ring(cancel)).toMatchObject({ width: 1, color: c.border });

    const remove = textNode('Delete');
    const confirm = remove.parent!;
    v.expect(remove.color).toBe(c.onPrimary);
    v.expect(confirm.color).toBe(c.primary);
    setDestructive(true);
    await waitForUpdate();
    v.expect(textNode('Delete').parent!.color).toBe(c.danger);

    // Focus is a ring around the action, drawn on the panel: it has to be
    // a colour the panel is not, in the built-in themes too.
    for (const [action, color, resting] of [
      [cancel, c.focus, 1],
      [textNode('Delete').parent!, c.text, 0],
    ] as const) {
      action.states.add('$focus');
      v.expect(ring(action)).toMatchObject({ width: 2, color });
      // And the ring goes when focus does.
      action.states.remove('$focus');
      v.expect(ring(action).width).toBe(resting);
    }
    for (const theme of [lng.lightTheme, lng.darkTheme]) {
      v.expect(theme.colors.focus).not.toBe(theme.colors.surfaceRaised);
      v.expect(theme.colors.text).not.toBe(theme.colors.surfaceRaised);
    }
    dispose();
  });

  v.it('Popover, Toast and Menu', async () => {
    const anchor = { x: 40, y: 40, width: 120, height: 40 };
    const dispose = renderer.render(() => (
      <lng.ThemeProvider theme={probe}>
        <Popover visible anchor={anchor} label="Filters">
          <text>Inside the popover</text>
        </Popover>
        <Toast visible message="Saved" actionLabel="Undo" duration={0} />
        <Menu
          visible
          anchor={anchor}
          items={[
            { label: 'Open', checked: true },
            { label: 'Locked', disabled: true },
            { label: 'Remove', destructive: true },
          ]}
        />
      </lng.ThemeProvider>
    ));
    await waitForUpdate();
    const c = probe.colors;

    const popover = findAll(
      renderer.rootNode,
      (node) =>
        node.width === 280 && texts(node).includes('Inside the popover'),
    ).at(-1)!;
    v.expect(popover.color).toBe(c.surfaceRaised);

    const saved = textNode('Saved');
    v.expect(saved.color).toBe(c.text);
    v.expect(saved.parent!.color).toBe(c.surfaceRaised);
    v.expect(textNode('Undo').color).toBe(c.primary);

    const open = textNode('Open');
    const row = open.parent!;
    v.expect(open.color).toBe(c.text);
    v.expect(textNode('Locked').color).toBe(c.textMuted);
    v.expect(textNode('Remove').color).toBe(c.danger);
    // A row is clear until focus reaches it, then the selection tint.
    v.expect(row.color).toBe(0x00000000);
    v.expect(textNode('Locked').parent!.color).toBe(0x00000000);
    row.states.add('$focus');
    v.expect(row.color).toBe(c.selection);
    row.states.remove('$focus');
    // The checked row's bar: the row's one view, before its label.
    const bar = row.children.find(
      (child) => lng.isElementNode(child) && !lng.isTextNode(child),
    ) as lng.ElementNode;
    v.expect(bar.color).toBe(c.primary);
    v.expect(bar.alpha).toBe(1);
    dispose();
  });
});

v.describe('Tooltip', () => {
  v.it(
    'is not a pointer or focus target, even around interactive children',
    async () => {
      const pressed: string[] = [];
      const dispose = renderer.render(() => (
        <view width={1920} height={1080}>
          <Tooltip
            visible
            placement="bottom"
            anchor={{ x: 100, y: 100, width: 300, height: 38 }}
            label="Hint"
          >
            <view
              width={300}
              height={38}
              onEnter={() => pressed.push('tooltip')}
            />
          </Tooltip>
        </view>
      ));
      await waitForUpdate();
      const pointer = createScenePointer(lng.rootNode);
      pointer.down(1, { x: 110, y: 160 });
      pointer.up(1, { x: 110, y: 160 });
      await waitForUpdate();
      v.expect(pressed).toEqual([]);
      pointer.dispose();
      dispose();
    },
  );
});
