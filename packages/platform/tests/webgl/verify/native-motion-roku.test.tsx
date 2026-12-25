// Framework animations on Roku run on SceneGraph's render thread, not on the
// JavaScript clock: on the renderer a Roku app builds (rokuLikeProduction(),
// the production native-motion host) and the in-browser fake of the Roku
// SDK, each scenario's animation schedules a handful of callbacks, none of
// them once per frame (expectNoJsClock).
//
// Gated: Row and Column focus scrolls both ways, a screen push and pop by
// hand and in a ScreenStack, presence fades and slides in and out. Their
// failures are listed in tests/verify/burndown/native-motion.json, strict
// both ways. Reported (a printed table, not gated): Modal, Toast,
// SharedElementFlight, a Virtual shift, a focus scale, a default spring. A
// planted scenario that writes x from a requestAnimationFrame loop must fail:
// the detector's control.
//
// Built on scheduling, not on the Roku host's hooks: the roku track replaces
// the host and the frame clock (roku-u04, roku-u05) and this test stays.
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import {
  createSignal,
  For,
  onCleanup,
  Show,
  type JSX,
  type Setter,
} from 'solid-js';
import type { ElementNode } from '@solid-multiplatform/platform';
import {
  Column,
  createScreenHistory,
  Modal,
  Presence,
  Row,
  ScreenStack,
  SharedElementFlight,
  Toast,
  useFocusManager,
  VirtualRow,
  type ScreenHistory,
} from '@solid-multiplatform/platform/primitives';
import { HostScope } from '../../../src/app/context';
import { createMemoryHistory } from '../../../src/core/history';
import { ScreenTransition } from '../../../src/primitives/ScreenTransition';
import { startRokuLikeProduction } from '../../verify/backends';
import { expectBurnDown } from '../../verify/burndown.mjs';
import {
  CorpusKeys,
  mountEntry,
  type CorpusEntry,
} from '../../verify/corpus/index';
import {
  expectNoJsClock,
  installSchedulingProbe,
  measureJsClock,
  scheduleKeys,
  SchedulingError,
  settleScene,
  sitesOf,
  type JsClockResult,
  type SchedulingProbe,
} from '../../verify/scheduling';
import { browserBurnDownIo } from './browser-io';

/**
 * The trigger's own work (the flushes that mount a screen and send the
 * requests) is done in this long; the run is measured from here.
 */
const GRACE_MS = 50;
/** Longer than every default transition measured here (Column's 300 ms). */
const RUN_MS = 400;
/** A move that left the scene idle sooner than this animated nothing. */
const SHORTEST_RUN_MS = 100;

const roku = startRokuLikeProduction();
afterAll(() => roku.stop());

// The renderer holds 'idle' while a run is in flight, native or not: the
// time from a move to the next 'idle' is how long it animated.
const idleAt: number[] = [];
roku.scene.on('idle', () => idleAt.push(performance.now()));

let probe: SchedulingProbe | undefined;
let dispose: (() => void) | undefined;
beforeAll(() => {
  probe = installSchedulingProbe();
});
afterAll(() => probe?.uninstall());
afterEach(() => {
  dispose?.();
  dispose = undefined;
});

interface Scenario {
  id: string;
  /** Mounts the scene and returns the moves; each runs one animation. */
  mount(): { view: JSX.Element; moves: Record<string, () => void> };
  /** Moves to make (and settle) before the measured ones. */
  before?: string[];
  /** The moves to measure, in order; default all of them. */
  measure?: string[];
}

/** One row of the printed table. */
interface Measured {
  id: string;
  /** Callbacks scheduled while the run went on. */
  callbacks: number;
  /** From the move to the scene's next 'idle'. */
  busyMs: number;
  offenders: string[];
}

const measured: Measured[] = [];

async function measure(id: string, run: () => void): Promise<Measured> {
  const movedAt = performance.now();
  run();
  await probe!.sleep(GRACE_MS);
  const result: JsClockResult = await measureJsClock(() =>
    probe!.sleep(RUN_MS - GRACE_MS),
  );
  // A native run ends with the fake's 'stopped' report at its duration.
  await settleScene({ maxMs: 1500 });
  const idle = idleAt.find((t) => t > movedAt);
  const row: Measured = {
    id,
    callbacks: result.scheduled.length,
    busyMs: idle === undefined ? Infinity : Math.round(idle - movedAt),
    offenders: result.offenders,
  };
  measured.push(row);
  return row;
}

async function runScenario(scenario: Scenario): Promise<Measured[]> {
  let moves!: Record<string, () => void>;
  const entry: Pick<CorpusEntry, 'mount'> = {
    mount() {
      const mounted = scenario.mount();
      moves = mounted.moves;
      return mounted.view;
    },
  };
  dispose = mountEntry(entry);
  await settleScene({ maxMs: 1500 });
  for (const move of scenario.before ?? []) {
    moves[move]!();
    await settleScene({ maxMs: 1500 });
  }
  const rows: Measured[] = [];
  for (const move of scenario.measure ?? Object.keys(moves))
    rows.push(await measure(`${scenario.id}.${move}`, moves[move]!));
  return rows;
}

function Stage(props: { keys: CorpusKeys; children: JSX.Element }) {
  useFocusManager(undefined, props.keys);
  return (
    <view width={1920} height={1080}>
      {props.children}
    </view>
  );
}

const card = (i: number) => (
  <view
    width={240}
    height={180}
    style={{ color: 0x1c2433ff, $focus: { color: 0x3462a3ff } }}
  >
    <text x={12} y={12} fontSize={24} color={0xffffffff}>
      {`Card ${i + 1}`}
    </text>
  </view>
);

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** A step forward scrolls the list; the step back scrolls it back. */
function listScenario(
  id: string,
  list: (keys: CorpusKeys) => JSX.Element,
  forward: string,
  back: string,
): Scenario {
  return {
    id,
    mount() {
      const keys = new CorpusKeys();
      return {
        view: <Stage keys={keys}>{list(keys)}</Stage>,
        moves: {
          forward: () => keys.press(forward),
          back: () => keys.press(back),
        },
      };
    },
  };
}

function toggleScenario(
  id: string,
  view: (shown: () => boolean, keys: CorpusKeys) => JSX.Element,
  measure?: string[],
): Scenario {
  return {
    id,
    measure,
    mount() {
      const keys = new CorpusKeys();
      const [shown, setShown] = createSignal(false);
      return {
        view: <Stage keys={keys}>{view(shown, keys)}</Stage>,
        moves: { in: () => setShown(true), out: () => setShown(false) },
      };
    },
  };
}

// ---- Gated: framework defaults that must run natively.
const gated: Scenario[] = [
  listScenario(
    'row.focus-scroll',
    () => (
      <view x={60} y={120} width={1200} height={200} clipping>
        <Row autofocus gap={24}>
          <For each={range(14)}>{card}</For>
        </Row>
      </view>
    ),
    'ArrowRight',
    'ArrowLeft',
  ),
  listScenario(
    'column.focus-scroll',
    () => (
      <view x={60} y={40} width={300} height={700} clipping>
        <Column autofocus gap={24}>
          <For each={range(12)}>{card}</For>
        </Column>
      </view>
    ),
    'ArrowDown',
    'ArrowUp',
  ),
  {
    id: 'screen',
    mount() {
      const keys = new CorpusKeys();
      const [pushed, setPushed] = createSignal(false);
      const screen = (color: number, title: string) => (
        <ScreenTransition width={1920} height={1080} color={color}>
          <text x={80} y={80} fontSize={32} color={0xffffffff}>
            {title}
          </text>
        </ScreenTransition>
      );
      return {
        view: (
          <Stage keys={keys}>
            <Show when={pushed()} fallback={screen(0x243145ff, 'Home')}>
              {screen(0x385f92ff, 'Details')}
            </Show>
          </Stage>
        ),
        moves: { push: () => setPushed(true), pop: () => setPushed(false) },
      };
    },
  },
  {
    id: 'screen-stack',
    mount() {
      const keys = new CorpusKeys();
      let screens!: ScreenHistory<undefined>;
      function Screens() {
        screens = createScreenHistory<undefined>({
          capture: () => undefined,
          restore: () => undefined,
          fallbackPath: '/home',
        });
        onCleanup(screens.dispose);
        return (
          <ScreenStack history={screens}>
            {(entry) => (
              <view width={1920} height={1080} color={0x243145ff}>
                <text x={80} y={80} fontSize={32} color={0xffffffff}>
                  {entry.path}
                </text>
              </view>
            )}
          </ScreenStack>
        );
      }
      return {
        view: (
          <HostScope.Provider value={{ history: createMemoryHistory('/home') }}>
            <Stage keys={keys}>
              <Screens />
            </Stage>
          </HostScope.Provider>
        ),
        moves: {
          push: () => screens.push('/details'),
          pop: () => screens.back(),
          replace: () => screens.replace('/other'),
        },
      };
    },
  },
  toggleScenario('presence.fade', (shown) => (
    <Presence
      when={shown()}
      motion="fade"
      x={80}
      y={80}
      width={400}
      height={240}
      color={0x3c9d5dff}
    />
  )),
  toggleScenario('presence.slide', (shown) => (
    <Presence
      when={shown()}
      motion="slide-up"
      x={80}
      y={80}
      width={400}
      height={240}
      color={0x3c9d5dff}
    />
  )),
];

// ---- Reported: not gated until the roku and motion tracks make them native.
const reported: Scenario[] = [
  toggleScenario('modal', (shown) => (
    <Modal visible={shown} label="Settings">
      <view width={400} height={200} color={0x2b3a55ff} />
    </Modal>
  )),
  toggleScenario(
    'toast',
    (shown) => (
      <Toast visible={shown} message="Added to your list" duration={0} />
    ),
    ['in'],
  ),
  toggleScenario(
    'shared-element',
    (shown) => (
      <Show when={shown()}>
        <SharedElementFlight
          from={{ x: 80, y: 80, width: 240, height: 135 }}
          to={{ x: 400, y: 200, width: 960, height: 540 }}
        >
          <view width={240} height={135} color={0x3462a3ff} />
        </SharedElementFlight>
      </Show>
    ),
    ['in'],
  ),
  {
    id: 'virtual.shift',
    before: [],
    mount() {
      const keys = new CorpusKeys();
      return {
        view: (
          <Stage keys={keys}>
            <view x={60} y={120} width={1200} height={200} clipping>
              <VirtualRow
                autofocus
                gap={24}
                each={range(40)}
                displaySize={5}
                bufferSize={1}
              >
                {(i) => card(i())}
              </VirtualRow>
            </view>
          </Stage>
        ),
        moves: { right: () => keys.press('ArrowRight') },
      };
    },
  },
  {
    id: 'focus.scale',
    mount() {
      const keys = new CorpusKeys();
      let a!: ElementNode;
      let b!: ElementNode;
      const tile = (ref: (n: ElementNode) => void, x: number) => (
        <view
          ref={ref}
          x={x}
          y={120}
          width={240}
          height={180}
          transition={{ scale: true }}
          style={{ color: 0x1c2433ff, scale: 1, $focus: { scale: 1.1 } }}
        />
      );
      return {
        view: (
          <Stage keys={keys}>
            {tile((n) => (a = n), 80)}
            {tile((n) => (b = n), 400)}
          </Stage>
        ),
        moves: { focus: () => a.setFocus(), next: () => b.setFocus() },
      };
    },
    before: ['focus'],
    measure: ['next'],
  },
  (() => {
    let setX: Setter<number> | undefined;
    return {
      id: 'spring.default',
      mount() {
        const keys = new CorpusKeys();
        const [x, set] = createSignal(80);
        setX = set;
        return {
          view: (
            <Stage keys={keys}>
              <view
                x={x()}
                y={120}
                width={240}
                height={180}
                color={0x3c9d5dff}
                transition={{ x: { spring: {} } }}
              />
            </Stage>
          ),
          moves: { right: () => setX?.(600) },
        };
      },
    } satisfies Scenario;
  })(),
];

test('a planted requestAnimationFrame loop fails expectNoJsClock (the control)', async () => {
  let node!: ElementNode;
  dispose = mountEntry({
    mount: () => (
      <view ref={node} width={100} height={100} color={0xffffffff} />
    ),
  });
  await settleScene();
  let frames = 0;
  // Test-only: x written from JavaScript every frame, as a JS-stepped
  // animation does, whatever curve the Roku driver can express.
  const stepped = expectNoJsClock(async () => {
    const started = performance.now();
    await new Promise<void>((resolve) => {
      const step = () => {
        frames++;
        node.x = (performance.now() - started) / 2;
        if (performance.now() - started < RUN_MS) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  });
  const error = await stepped.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(frames).toBeGreaterThan(5);
  expect(error).toBeInstanceOf(SchedulingError);
  expect(sitesOf((error as SchedulingError).scheduled)).toEqual([
    // The loop's frames, and the renderer's flush of each write.
    'packages/platform/tests/webgl/verify/native-motion-roku.test.tsx',
    'packages/renderer/roku/renderer.ts',
  ]);
});

for (const scenario of gated)
  test(`${scenario.id} runs natively on Roku`, async () => {
    const rows = await runScenario(scenario);
    for (const row of rows) {
      expect(
        row.busyMs,
        `${row.id} animated nothing: the scene was idle ${row.busyMs} ms after the move`,
      ).toBeGreaterThanOrEqual(SHORTEST_RUN_MS);
      expect(row.busyMs, `${row.id}: the scene never went idle`).not.toBe(
        Infinity,
      );
    }
    await expectBurnDown(
      'native-motion',
      rows.map((row) => `${row.id}@roku:`),
      rows.flatMap((row) =>
        scheduleKeys(row.id, 'roku', 'js-clock', row.offenders),
      ),
      browserBurnDownIo,
    );
  });

for (const scenario of reported)
  test(`${scenario.id} on Roku (reported, not gated)`, async () => {
    await runScenario(scenario);
  });

afterAll(() => {
  const verdict = (m: Measured) =>
    m.offenders.length > 0
      ? 'JS clock: ' + m.offenders.join(', ')
      : m.busyMs < SHORTEST_RUN_MS || m.busyMs === Infinity
        ? 'no animation seen'
        : 'native';
  console.log(
    'native motion on Roku: callbacks while the run went on, ms until idle, verdict\n' +
      measured
        .map(
          (m) =>
            `${m.id.padEnd(28)} ${String(m.callbacks).padStart(3)} ${String(m.busyMs).padStart(6)}  ${verdict(m)}`,
        )
        .join('\n'),
  );
});
