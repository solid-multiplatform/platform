// The window test's app (tests/window/run.mjs): one case per run, named by
// its first argument. It prints `WINDOW <json>` with what it saw, `STEP
// <name>` when run.mjs is to act from outside (the app then waits for the
// effect), and `DISPOSED` from the app's cleanup. The cases:
//
// - `size [shrink] [setmin] [rescale]`: the viewport and the window's
//   pixels before the first turn of the loop; with `shrink`, after
//   `setSize(300, 200)` too; with `setmin`, the same after the surface's
//   `setMinimumSize(500, 300)` and after `setMinimumSize(0, 0)`; with
//   `rescale`, after the display's scale became 2 and `setSize(300, 200)`.
// - `cursor`: the cursor the runtime shows as the pointer crosses a text
//   node, a button and empty space, and that a settled scene calls nothing.
// - `back`: a screen history of keyed cards and a detail screen; the
//   mouse's back button, Alt+Left, Escape and Left on the detail screen,
//   and the card focused after Back though `restore` reordered them.
// - `close`: a close listener that refuses, a real close request from the
//   window manager (`STEP wm-close`), then one that accepts.
// - `quit`: a close listener that refuses, then the system's quit.
// - `motion [flip|late]`: the system's reduced-motion setting as the app
//   was mounted, any change in the next moments (`late`: the portal
//   answers after the app started), an animation started while it is on,
//   and with `flip` the setting after run.mjs changed it (`STEP flip`) and
//   the window gained focus.
import { createSignal, onCleanup, Show } from 'solid-js';
import { activeElement, type ElementNode } from '@solid-multiplatform/platform';
import { createScreenHistory, List } from '@solid-multiplatform/platform/app';
import { startApp, type HostContext } from '@solid-multiplatform/platform/host';
import { wantsReducedMotion } from '@solid-multiplatform/platform/preferences';
import { viewport } from '@solid-multiplatform/platform/viewport';
import {
  desktopHost,
  type DesktopSurface,
} from '@solid-multiplatform/host-desktop';

const [mode, ...options] = __solid.args;
const failures: string[] = [];
const result: Record<string, unknown> = {};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
/** Lets the loop take a turn: what was pushed is delivered by then. */
const turn = (): Promise<void> => sleep(0).then(() => sleep(0));
async function until(what: () => boolean, ms = 5000): Promise<boolean> {
  for (let waited = 0; !what() && waited < ms; waited += 20) await sleep(20);
  return what();
}
function report(): void {
  console.log('WINDOW ' + JSON.stringify({ ...result, failures }));
}

// SDL's numbers: scancode, then keycode; the left Alt modifier.
const SCANCODE_MASK = 1 << 30;
const LEFT = [80, SCANCODE_MASK | 80];
const ESCAPE = [41, 27];
const KMOD_LALT = 0x0100;
function press([scancode, keycode]: number[], modifiers = 0): void {
  __solid.test!.key(true, scancode!, keycode!, modifiers, false);
  __solid.test!.key(false, scancode!, keycode!, modifiers, false);
}

let context!: HostContext<DesktopSurface>;
let button: ElementNode | undefined;
let path = (): string => '';
let push = (_path: string): void => {};
const cards = new Map<string, ElementNode>();
const [order, setOrder] = createSignal(['a', 'b', 'c']);

/** Keyed cards, and a detail screen over them; Back reorders the cards. */
function Screens() {
  const history = createScreenHistory<undefined>({
    capture: () => undefined,
    restore: () => {
      setOrder(['c', 'a', 'b']);
    },
    fallbackPath: '/',
  });
  path = () => history.current().path;
  push = (to) => history.push(to);
  return (
    <view width={1280} height={720}>
      <Show
        when={path() === '/detail'}
        fallback={
          <List focusKey="cards" each={order()} itemKey={(id: string) => id}>
            {(id: string) => (
              <view
                id={id}
                width={300}
                height={200}
                ref={(node: ElementNode) => cards.set(id, node)}
              />
            )}
          </List>
        }
      >
        <view id="detail" width={1280} height={720} autofocus />
      </Show>
    </view>
  );
}

/**
 * The motion preference the app read as it was mounted: the host's
 * `preferences` service, bound by `startApp`.
 */
let mountedMotion: boolean | undefined;

function App(host: HostContext<DesktopSurface>) {
  context = host;
  mountedMotion = wantsReducedMotion();
  onCleanup(() => console.log('DISPOSED'));
  if (mode === 'back') return <Screens />;
  return (
    <view width={1280} height={720} color={0x101010ff}>
      {/* A text node, a button and, below them, empty space. */}
      <view x={100} y={100} width={200} height={100} cursorStyle="text" />
      <view
        ref={button}
        x={400}
        y={100}
        width={200}
        height={100}
        color={0x4fb3ffff}
        autofocus
        onMouseClick={() => {}}
      />
    </view>
  );
}

async function size(): Promise<void> {
  const before = __solid.window!.size();
  result.start = {
    width: viewport().width,
    height: viewport().height,
    scale: viewport().scale,
    pixelWidth: before.pixelWidth,
    pixelHeight: before.pixelHeight,
  };
  if (options.includes('shrink')) {
    __solid.window!.setSize(300, 200);
    await sleep(500);
    const after = __solid.window!.size();
    result.shrunk = {
      width: viewport().width,
      height: viewport().height,
      pixelWidth: after.pixelWidth,
      pixelHeight: after.pixelHeight,
    };
  }
  if (options.includes('setmin')) {
    // The app's own minimum while it runs, through its surface; then none.
    const sizes: number[][] = [];
    const shrink = async (): Promise<void> => {
      __solid.window!.setSize(300, 200);
      await sleep(500);
      sizes.push([viewport().width, viewport().height]);
    };
    context.surface.setMinimumSize(500, 300);
    await shrink();
    context.surface.setMinimumSize(0, 0);
    await shrink();
    result.setMinimum = sizes;
  }
  if (options.includes('rescale')) {
    // As if the window moved to a display at 200 %: the minimum, kept in
    // layout units, is twice as many pixels there.
    __solid.test!.setScale(2);
    await turn();
    __solid.window!.setSize(300, 200);
    await sleep(500);
    const after = __solid.window!.size();
    result.rescaled = {
      width: viewport().width,
      height: viewport().height,
      pixelWidth: after.pixelWidth,
      pixelHeight: after.pixelHeight,
    };
  }
}

async function cursor(): Promise<void> {
  const shapes: string[] = [];
  const at = async (x: number, y: number): Promise<void> => {
    __solid.test!.mouse('move', x, y);
    await turn();
    shapes.push(__solid.test!.cursor().name);
  };
  await at(150, 150);
  await at(450, 150);
  await at(700, 500);
  result.shapes = [...shapes];
  // Moving within the same node changes nothing native.
  const changes = __solid.test!.cursor().changes;
  await at(710, 510);
  await at(720, 520);
  result.sameShapeCalls = __solid.test!.cursor().changes - changes;
  // A settled scene: no frames, no cursor calls, only the timer that ends
  // the wait wakes the loop.
  await sleep(300);
  const before = {
    stats: __solid.stats(),
    changes: __solid.test!.cursor().changes,
  };
  await sleep(2000);
  const after = __solid.stats();
  result.idle = {
    wakeups: after.wakeups - before.stats.wakeups,
    frames: after.frames - before.stats.frames,
    cursorCalls: __solid.test!.cursor().changes - before.changes,
  };
}

async function back(): Promise<void> {
  await turn();
  cards.get('b')!.setFocus();
  await turn();
  const paths: string[] = [path()];
  const focused: Array<string | undefined> = [activeElement()?.id];
  const step = async (action: () => void): Promise<void> => {
    action();
    await sleep(100);
    paths.push(path());
    focused.push(activeElement()?.id);
  };
  await step(() => push('/detail'));
  // The mouse's back button: SDL's button 4 (X1).
  await step(() => {
    __solid.test!.mouse('down', 640, 400, 4);
    __solid.test!.mouse('up', 640, 400, 4);
  });
  await step(() => push('/detail'));
  await step(() => press(LEFT, KMOD_LALT));
  await step(() => push('/detail'));
  // Escape is not Back: without a modal it pops nothing.
  await step(() => press(ESCAPE));
  // Neither is a plain Left.
  await step(() => press(LEFT));
  result.paths = paths;
  result.focused = focused;
  // Focus came back by key: the card was second and is now last.
  result.order = order();
  // A held Alt+Left is one Back: its repeats go nowhere, and neither does
  // its release.
  push('/more');
  await sleep(100);
  const held: string[] = [path()];
  const [scancode, keycode] = LEFT;
  __solid.test!.key(true, scancode!, keycode!, KMOD_LALT, false);
  for (let i = 0; i < 5; i++) {
    __solid.test!.key(true, scancode!, keycode!, KMOD_LALT, true);
  }
  __solid.test!.key(false, scancode!, keycode!, KMOD_LALT, false);
  await sleep(100);
  held.push(path());
  // Back at the root does nothing: closing the window ends the app.
  for (let i = 0; i < 3; i++) {
    __solid.test!.mouse('down', 640, 400, 4);
    __solid.test!.mouse('up', 640, 400, 4);
  }
  await sleep(100);
  held.push(path());
  result.held = held;
}

async function close(): Promise<void> {
  const chrome = context.chrome!;
  let asked = 0;
  let refuse = true;
  chrome.onCloseRequest!(() => {
    asked++;
    return !refuse;
  });
  __solid.test!.window('close');
  await sleep(500);
  result.refused = asked;
  // A real request, from the window manager.
  console.log('STEP wm-close');
  await until(() => asked > 1, 3000);
  await sleep(500);
  result.refusedReal = asked;
  refuse = false;
  report();
  chrome.requestClose();
  await sleep(3000);
  console.error('the accepted close did not end the app');
  __solid.exit(3);
}

async function quit(): Promise<void> {
  const chrome = context.chrome!;
  let asked = 0;
  chrome.onCloseRequest!(() => {
    asked++;
    return false;
  });
  __solid.test!.window('close');
  await sleep(300);
  result.refused = asked;
  report();
  __solid.test!.window('quit');
  await sleep(3000);
  console.error('quit did not end the app');
  __solid.exit(3);
}

async function motion(): Promise<void> {
  // What the app's first frame had, then a change only when the system
  // answered after the app had started.
  const seen: boolean[] = [mountedMotion!];
  const change = (): boolean => wantsReducedMotion() !== seen[seen.length - 1];
  if (await until(change, options.includes('late') ? 3000 : 500)) {
    seen.push(wantsReducedMotion());
  }
  if (wantsReducedMotion()) {
    // With the preference on, an animation lands at once and runs no frame.
    const controller = button!.animate({ y: 300 }, { duration: 1000 });
    controller.start();
    result.animation = [button!.y, controller.state];
  }
  if (options.includes('flip')) {
    console.log('STEP flip');
    // run.mjs changes the setting; the window gaining focus is when the
    // host reads it again.
    await sleep(500);
    __solid.test!.window('focus');
    await until(change, 2000);
    seen.push(wantsReducedMotion());
  }
  result.reducedMotion = seen;
  // A slow portal still has the question the window's focus asked to
  // answer (a second each); after that nothing is left to wake the loop.
  await sleep(options.includes('late') ? 2500 : 300);
  const before = __solid.stats();
  await sleep(1000);
  result.idleWakeups = __solid.stats().wakeups - before.wakeups;
}

const cases: Record<string, () => Promise<void>> = {
  size,
  cursor,
  back,
  close,
  quit,
  motion,
};

async function run(): Promise<void> {
  const test = cases[mode ?? ''];
  if (test === undefined) throw new Error(`no case ${mode}`);
  startApp(
    desktopHost({ id: 'solid.test.window', title: 'Solid window test' }),
    App,
  );
  await test();
  report();
  __solid.exit(0);
}

run().catch((error) => {
  failures.push(`threw: ${String(error)}`);
  report();
  __solid.exit(1);
});
