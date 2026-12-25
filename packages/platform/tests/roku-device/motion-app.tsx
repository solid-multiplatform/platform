// Drives the device motion test: native x/alpha animations started through the
// platform's JSX path. run-motion.mjs installs it, takes screenshots while the
// app holds known states, and reads the console markers.
//
// Every marker is prefixed MOTION. The app counts timers armed by the backend
// (not its own sequencing timers) so a fully native animation can be shown to
// arm none.
import { createSignal, Show } from 'solid-js';
import {
  createRenderer,
  setRendererFactory,
} from '@solid-multiplatform/platform';
import type { ElementNode } from '@solid-multiplatform/platform';
import { Row, ScreenTransition } from '@solid-multiplatform/platform/app';
import { rokuHost } from '@solid-multiplatform/platform/roku';
import { BG, FADE, MOVE, SCREEN, U02, U03, U04 } from './motion-cases.mjs';

let armed = 0;
const testTimeout = globalThis.setTimeout;
const testInterval = globalThis.setInterval;
globalThis.setTimeout = ((handler: () => void, ms?: number) => {
  armed++;
  return testTimeout(handler, ms);
}) as typeof globalThis.setTimeout;
globalThis.setInterval = ((handler: () => void, ms?: number) => {
  armed++;
  return testInterval(handler, ms);
}) as typeof globalThis.setInterval;
const sleep = (ms: number) =>
  new Promise<void>((done) => testTimeout(done, ms));
const log = (line: string) => console.log('MOTION ' + line);
const xOf = (el: ElementNode) =>
  Math.round((el.lng as unknown as { x: number }).x);

/** The roku-u02 nodes: made when the u02 cases begin (`enter`), or there from the start. */
interface U02Nodes {
  enter: (on: boolean) => void;
  fade?: ElementNode;
  slide?: ElementNode;
  mount?: ElementNode;
  rtl?: ElementNode;
  stop?: ElementNode;
  row?: ElementNode;
}

const xRead = (el: ElementNode) =>
  (el.lng as unknown as { x: number }).x.toFixed(2);

/** The scene node of `el`, whose animate() the renderer answers. */
const scene = (el: ElementNode) =>
  el.lng as unknown as {
    x: number;
    animate(
      props: Record<string, number>,
      settings: Record<string, unknown>,
    ): {
      start(): {
        stop(): void;
        pause(): void;
        start(): void;
        waitUntilStopped(): Promise<void>;
        state: string;
      };
    };
    animateProp(
      name: string,
      value: number,
      settings: Record<string, unknown>,
    ): { stop(): void };
  };

const clock = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

/** The roku-u03 nodes: a node that is never seen, two curve boxes and a loop box. */
interface U03Nodes {
  probe?: ElementNode;
  curves: ElementNode[];
  loop?: ElementNode;
}

/**
 * roku-u03: what baking a curve costs on this JavaScript engine (a timing's
 * first run bakes it; a second finds it baked), then curves SceneGraph has no
 * name for, played on the render thread where JS reads them.
 */
async function sequenceU03(u: U03Nodes): Promise<void> {
  const probe = scene(u.probe!);
  const timings: [string, Record<string, unknown>, number][] = [
    [
      'row-left-180',
      { duration: 180, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
      330,
    ],
    ['ease-out-back-300', { duration: 300, easing: 'ease-out-back' }, 330],
    ['ease-1000', { duration: 1000, easing: 'ease' }, 330],
    ['spring-330', { spring: {} }, 330],
    ['spring-331', { spring: {} }, 331],
    [
      'spring-400-20-v2000',
      { spring: { stiffness: 400, damping: 20, velocity: 2000 } },
      900,
    ],
    [
      'function-1000',
      { duration: 1000, easing: (p: number) => p * p * (3 - 2 * p) },
      330,
    ],
    [
      'repeat-3-delay',
      { duration: 300, delay: 100, repeat: 3, repeatDelay: 50, easing: 'ease' },
      330,
    ],
  ];
  for (const [label, settings, to] of timings) {
    const costs: number[] = [];
    for (let i = 0; i < 2; i++) {
      probe.x = 0;
      const t0 = clock();
      const run = probe.animate({ x: to }, settings).start();
      costs.push(clock() - t0);
      run.stop();
      await sleep(100);
    }
    log(
      `U03_BAKE ${label} first=${costs[0]!.toFixed(2)} again=${costs[1]!.toFixed(2)}`,
    );
  }
  // A held key's leg: linear, the time since the last press, carrying the speed.
  for (const duration of [213, 214]) {
    probe.x = 0;
    probe.animateProp('x', 2000, { duration: 1000, easing: 'linear' });
    await sleep(200);
    const t0 = clock();
    const leg = probe.animateProp('x', 3000, { duration, easing: 'linear' });
    const first = clock() - t0;
    await sleep(100);
    probe.animateProp('x', 2000, { duration: 1000, easing: 'linear' });
    await sleep(200);
    const t1 = clock();
    probe.animateProp('x', 3000, { duration, easing: 'linear' });
    log(
      `U03_BAKE carried-linear-${duration} first=${first.toFixed(2)} again=${(clock() - t1).toFixed(2)}`,
    );
    leg.stop();
    await sleep(300);
  }

  const runs = U03.curves.map((curve, i) =>
    scene(u.curves[i]!)
      .animate({ x: U03.x1 }, { duration: U03.duration, easing: curve.easing })
      .start(),
  );
  const { loop } = U03;
  const lap = scene(u.loop!)
    .animate(
      { x: loop.x1 },
      {
        duration: loop.duration,
        delay: loop.delay,
        loop: true,
        stopMethod: 'reverse',
        easing: 'ease-in-out',
      },
    )
    .start();
  await sleep(loop.stopAt);
  lap.stop();
  await sleep(U03.at - loop.stopAt);
  for (const run of runs) run.pause();
  log(
    `U03_PAUSED ${u.curves.map((el, i) => `c${i}=${xRead(el)}`).join(' ')} loop=${xRead(u.loop!)}`,
  );
  await sleep(5000);
  for (const run of runs) run.start();
  await Promise.all(runs.map((run) => run.waitUntilStopped()));
  await sleep(300);
  log(
    `U03_DONE ${u.curves.map((el, i) => `c${i}=${xRead(el)}`).join(' ')} loop=${xRead(u.loop!)}`,
  );
  await sleep(4000);
}

/** The roku-u04 nodes: x and y in one op, a mount change under a run, and a node never seen that takes the bursts. */
interface U04Nodes {
  merge?: ElementNode;
  mount?: ElementNode;
  burst?: ElementNode;
}

/** roku-u04: what the motion driver composes, held for a screenshot at `at`. */
async function sequenceU04(u: U04Nodes): Promise<void> {
  const { merge, mount, burst } = U04;
  const linear = (duration: number) => ({ duration, easing: 'linear' });
  const x = scene(u.merge!)
    .animate(
      { x: merge.x1 },
      { duration: merge.duration, easing: 'ease-in-out' },
    )
    .start();
  const shifted = scene(u.mount!)
    .animate({ x: mount.x1 }, linear(mount.duration))
    .start();
  await sleep(merge.yAt);
  const started = clock();
  let yMs = -1;
  void scene(u.merge!)
    .animate({ y: merge.y1 }, linear(merge.yDuration))
    .start()
    .waitUntilStopped()
    .then(() => (yMs = clock() - started));
  await sleep(mount.mountAt - merge.yAt);
  u.mount!.setImmediate('mountX', 0.5);
  await sleep(merge.at - mount.mountAt);
  x.pause();
  shifted.pause();
  log(
    `U04_PAUSED merge=${xRead(u.merge!)} y=${(u.merge!.lng as unknown as { y: number }).y} yMs=${yMs.toFixed(0)} mount=${xRead(u.mount!)}`,
  );
  await sleep(5000);
  x.start();
  shifted.start();
  await Promise.all([x.waitUntilStopped(), shifted.waitUntilStopped()]);
  await sleep(300);
  log(`U04_DONE merge=${xRead(u.merge!)} mount=${xRead(u.mount!)}`);
  await sleep(4000);

  const node = scene(u.burst!);
  for (let round = 0; round < burst.rounds; round++) {
    let last = node.animate({ x: 0 }, linear(burst.duration)).start();
    for (let i = 1; i < burst.count; i++) {
      await sleep(0);
      last = node.animate({ x: i * 10 }, linear(burst.duration)).start();
    }
    const t0 = clock();
    await last.waitUntilStopped();
    log(`U04_BURST round=${round} x=${node.x} ms=${(clock() - t0).toFixed(0)}`);
  }
}

/**
 * roku-u02: a run starts from the value JS wrote in the same turn, x maps
 * through mount and RTL on the device, a write in the turn of stop() stays,
 * and a Row reversed inside its scroll comes back. Each state is held long
 * enough for a screenshot.
 */
async function sequenceU02(u: U02Nodes): Promise<void> {
  // A fade and a slide from hidden, on nodes made in this turn.
  u.enter(true);
  await sleep(0);
  log(
    `U02_ENTER alpha=${(u.fade?.lng as unknown as { alpha: number })?.alpha.toFixed(3)} y=${(u.slide?.lng as unknown as { y: number })?.y.toFixed(1)}`,
  );
  await sleep(5000);

  for (const [name, el, to] of [
    ['MOUNT', u.mount!, U02.mount.x1],
    ['RTL', u.rtl!, U02.rtl.x1],
  ] as const) {
    const run = el
      .animate({ x: to }, { duration: U02.mount.duration, easing: 'linear' })
      .start();
    await sleep(U02.mount.duration / 2);
    run.pause();
    log(`U02_${name}_PAUSED x=${xRead(el)}`);
    await sleep(4000);
    run.start();
    await run.waitUntilStopped();
    await sleep(300);
    log(`U02_${name}_DONE x=${xRead(el)} state=${run.state}`);
    await sleep(3000);
  }

  // A write in the turn of stop(): the stopped run's report must not undo it.
  const stopping = u
    .stop!.animate(
      { x: U02.stop.x1 },
      { duration: U02.stop.duration, easing: 'linear' },
    )
    .start();
  await sleep(U02.stop.stopAt);
  stopping.stop();
  u.stop!.x = U02.stop.write;
  log(`U02_STOP_WRITE x=${xRead(u.stop!)}`);
  await sleep(3000);
  log(`U02_STOP_WRITE_DONE x=${xRead(u.stop!)}`);
  await sleep(3000);

  // Right, then Left inside the forward scroll's 180 ms.
  const row = u.row! as ElementNode & {
    onRight: (e: unknown) => unknown;
    onLeft: (e: unknown) => unknown;
  };
  row.onRight.call(row, { key: 'ArrowRight', repeat: false });
  await sleep(60);
  row.onLeft.call(row, { key: 'ArrowLeft', repeat: false });
  await sleep(1500);
  log(`U02_ROW selected=${row.selected} x=${xRead(row)}`);
  await sleep(3000);
}

async function sequence(
  move: ElementNode,
  fade: ElementNode,
  u02: U02Nodes,
  u03: U03Nodes,
  u04: U04Nodes,
): Promise<void> {
  await sequenceU04(u04);
  await sequenceU03(u03);
  log('START');
  // Start, pause mid-way and resume: the paused position is stable for the
  // screenshot probe (half of the linear run).
  const moveAnim = move
    .animate({ x: MOVE.x1 }, { duration: MOVE.duration, easing: 'linear' })
    .start();
  const started = Date.now();
  const armedBefore = armed;
  await sleep(MOVE.duration / 2);
  moveAnim.pause();
  log(`PAUSED x=${xOf(move)} state=${moveAnim.state}`);
  await sleep(3000);
  // The controller contract resumes a paused run with start().
  moveAnim.start();
  log('RESUMED');
  await moveAnim.waitUntilStopped();
  log(
    `MOVE_DONE x=${xOf(move)} ms=${Date.now() - started} armed=${armed - armedBefore}`,
  );
  await sleep(1500);

  // Interrupt a running transition with a new target.
  const interrupted = move
    .animate({ x: MOVE.x0 }, { duration: 2000, easing: 'linear' })
    .start();
  await sleep(500);
  // A new run of the same property replaces the running one mid-flight.
  const replacement = move
    .animate({ x: MOVE.x1 }, { duration: 300, easing: 'linear' })
    .start();
  log(`INTERRUPT_START x=${xOf(move)} state=${replacement.state}`);
  await interrupted.waitUntilStopped();
  log('INTERRUPT_OLD_STOPPED');
  // Do not block the sequence on the replacement's completion. Its state is
  // probed: a replaced SceneGraph Animation that dropped its stopped event is
  // ended by the renderer's deadline (300 + 250 ms) and logs ROKU_MOTION_LOST,
  // which run-motion.mjs fails on.
  await sleep(1200);
  log(`INTERRUPT_DONE x=${xOf(move)} state=${replacement.state}`);
  await sleep(1500);

  // Pause a fade, probe its opacity, resume, then restore to the start value.
  const fadeAnim = fade
    .animate({ alpha: FADE.a1 }, { duration: FADE.duration, easing: 'linear' })
    .start();
  await sleep(FADE.duration / 2);
  fadeAnim.pause();
  log(
    `FADE_PAUSED alpha=${(fade.lng as unknown as { alpha: number }).alpha.toFixed(3)}`,
  );
  await sleep(3000);
  fadeAnim.start();
  await sleep(300);
  fadeAnim.restore();
  log(
    `RESTORED alpha=${(fade.lng as unknown as { alpha: number }).alpha.toFixed(3)} state=${fadeAnim.state}`,
  );
  await sleep(1500);

  // Chained transitions run in order through the controller.
  move
    .chain({ x: MOVE.x0 }, { duration: 500, easing: 'linear' })
    .chain({ x: MOVE.x1 }, { duration: 500, easing: 'linear' });
  await move.start();
  log(`CHAIN_DONE x=${xOf(move)}`);
  await sleep(1000);

  // While a native animation runs, and after it settles, the backend arms no
  // timers; one flush per write is allowed, a per-frame clock is not.
  move.animate({ x: MOVE.x0 }, { duration: 1500, easing: 'linear' }).start();
  // Count from after start: nothing may be armed while the render thread runs,
  // and nothing may recur after it settles.
  const idleBefore = armed;
  await sleep(500);
  const during = armed - idleBefore;
  await sleep(1600);
  const after = armed - idleBefore;
  await sleep(1000);
  log(
    `IDLE during=${during} after=${after} idle=${armed - idleBefore - after} armed=${armed}`,
  );
  await sequenceU02(u02);
  log('DONE');
}

export function launch(): void {
  rokuHost().launch((context) => {
    setRendererFactory(
      (settings) => context.createRenderer(settings),
      context.loadFonts,
    );
    const { render } = createRenderer();
    let move: ElementNode | undefined;
    let fade: ElementNode | undefined;
    const [entered, setEntered] = createSignal(false);
    const u02: U02Nodes = { enter: setEntered };
    const u03: U03Nodes = { curves: [] };
    const u04: U04Nodes = {};
    render(() => (
      <view width={SCREEN.w} height={SCREEN.h} color={BG}>
        <Show when={entered()}>
          <ScreenTransition
            x={U02.fade.x}
            y={U02.fade.y}
            width={U02.fade.w}
            height={U02.fade.h}
            color={U02.fade.color}
            motion={{
              enter: { duration: U02.fade.duration, easing: 'linear' },
            }}
            onCreate={(el) => {
              u02.fade = el;
            }}
          />
          <view
            x={U02.slide.x}
            y={U02.slide.shown}
            width={U02.slide.w}
            height={U02.slide.h}
            color={U02.slide.color}
            onCreate={(el) => {
              u02.slide = el;
              // Its hidden pose, then the run to where it shows, in the turn it is made.
              el.setImmediate('y', U02.slide.hidden);
              el.animate(
                { y: U02.slide.shown },
                { duration: U02.slide.duration, easing: 'linear' },
              ).start();
            }}
          />
        </Show>
        <view
          x={U02.mount.x0}
          y={U02.mount.y}
          mountX={0.5}
          width={U02.mount.w}
          height={U02.mount.h}
          color={U02.mount.color}
          onCreate={(el) => {
            u02.mount = el;
          }}
        />
        <view
          y={U02.rtl.y}
          width={SCREEN.w}
          height={U02.rtl.h}
          ref={(el) => {
            // Before it renders: a node takes rtl when it is made.
            (el.lng as unknown as { rtl: boolean }).rtl = true;
          }}
        >
          <view
            x={U02.rtl.x0}
            width={U02.rtl.w}
            height={U02.rtl.h}
            color={U02.rtl.color}
            onCreate={(el) => {
              u02.rtl = el;
            }}
          />
        </view>
        <view
          x={U02.stop.x0}
          y={U02.stop.y}
          width={U02.stop.w}
          height={U02.stop.h}
          color={U02.stop.color}
          onCreate={(el) => {
            u02.stop = el;
          }}
        />
        <Row
          y={U02.row.y}
          width={SCREEN.w}
          height={U02.row.h}
          gap={U02.row.gap}
          scroll="always"
          onCreate={(el) => {
            u02.row = el;
          }}
        >
          {Array.from({ length: U02.row.count }, (_, i) => (
            <view
              width={U02.row.w}
              height={U02.row.h}
              color={i === 0 ? U02.row.first : U02.row.color}
            />
          ))}
        </Row>
        <view
          width={0}
          height={0}
          onCreate={(el) => {
            u03.probe = el;
          }}
        />
        {U03.curves.map((curve, i) => (
          <view
            x={U03.x0}
            y={curve.y}
            width={U03.w}
            height={U03.h}
            color={curve.color}
            onCreate={(el) => {
              u03.curves[i] = el;
            }}
          />
        ))}
        <view
          x={U03.loop.x0}
          y={U03.loop.y}
          width={U03.loop.w}
          height={U03.loop.h}
          color={U03.loop.color}
          onCreate={(el) => {
            u03.loop = el;
          }}
        />
        <view
          x={U04.merge.x0}
          y={U04.merge.y0}
          width={U04.merge.w}
          height={U04.merge.h}
          color={U04.merge.color}
          onCreate={(el) => {
            u04.merge = el;
          }}
        />
        <view
          x={U04.mount.x0}
          y={U04.mount.y}
          width={U04.mount.w}
          height={U04.mount.h}
          color={U04.mount.color}
          onCreate={(el) => {
            u04.mount = el;
          }}
        />
        <view
          width={0}
          height={0}
          onCreate={(el) => {
            u04.burst = el;
          }}
        />
        <view
          x={MOVE.x0}
          y={MOVE.y}
          width={MOVE.w}
          height={MOVE.h}
          color={MOVE.color}
          onCreate={(el) => {
            move = el;
          }}
        />
        <view
          x={FADE.x}
          y={FADE.y}
          width={FADE.w}
          height={FADE.h}
          color={FADE.color}
          alpha={FADE.a0}
          onCreate={(el) => {
            fade = el;
          }}
        />
      </view>
    ));
    // One frame to settle, then the sequence; a boot failure is a timeout on
    // the runner's side.
    testTimeout(() => {
      if (move && fade)
        void sequence(move, fade, u02, u03, u04).catch((error) =>
          log('ERROR ' + String(error)),
        );
    }, 300);
    return () => {};
  });
}

launch();
