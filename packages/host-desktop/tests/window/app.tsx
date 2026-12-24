// The window test's app (tests/window/run.mjs): one case per run, named by
// its first argument. It prints `WINDOW <json>` with what it saw, `STEP
// <name>` when run.mjs is to act from outside (the app then waits for the
// effect), and `DISPOSED` from the app's cleanup. The cases:
//
// - `size [shrink]`: the viewport and the window's pixels before the first
//   turn of the loop; with `shrink`, after `setSize(300, 200)` too.
// - `cursor`: the cursor the runtime shows as the pointer crosses a text
//   node, a button and empty space, and that a settled scene calls nothing.
// - `back`: two screens of a screen history; the mouse's back button,
//   Alt+Left and Escape.
// - `close`: a close listener that refuses, a real close request from the
//   window manager (`STEP wm-close`), then one that accepts.
// - `quit`: a close listener that refuses, then the system's quit.
// - `motion`: the system's reduced-motion setting at start, after run.mjs
//   changed it (`STEP flip`) and the window gained focus.
import { onCleanup } from 'solid-js';
import { createScreenHistory } from '@solid-multiplatform/platform/app';
import { startApp, type HostContext } from '@solid-multiplatform/platform/host';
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
let path = (): string => '';
let push = (_path: string): void => {};

function App(host: HostContext<DesktopSurface>) {
  context = host;
  onCleanup(() => console.log('DISPOSED'));
  if (mode === 'back') {
    const history = createScreenHistory<undefined>({
      capture: () => undefined,
      restore: () => undefined,
      fallbackPath: '/',
    });
    path = () => history.current().path;
    push = (to) => history.push(to);
  }
  return (
    <view width={1280} height={720} color={0x101010ff}>
      {/* A text node, a button and, below them, empty space. */}
      <view x={100} y={100} width={200} height={100} cursorStyle="text" />
      <view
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
  const paths: string[] = [path()];
  const step = async (action: () => void): Promise<void> => {
    action();
    await sleep(100);
    paths.push(path());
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
  const seen: boolean[] = [viewport().reducedMotion];
  await until(() => viewport().reducedMotion !== seen[0], 2000);
  seen.push(viewport().reducedMotion);
  if (options.includes('flip')) {
    console.log('STEP flip');
    // run.mjs changes the setting; the window gaining focus is when the
    // host reads it again.
    await sleep(500);
    __solid.test!.window('focus');
    await until(() => viewport().reducedMotion !== seen[1], 2000);
    seen.push(viewport().reducedMotion);
  }
  result.reducedMotion = seen;
  await sleep(300);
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
