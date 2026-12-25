// Harness B (design/verify 3.4): real touches through Chromium's input
// pipeline into a touch Column on the WebGL renderer, through the web host,
// recorded where the content is drawn on every frame and compared with the
// UIScrollView model at harness B's tolerance (RMS 3 units, rest 2, settle 2
// frames). The touches are the DevTools protocol's (traces/touch.ts), each
// stamped with its script time and sent at that time, so touch-action,
// pointer capture, coalescing and late delivery are the browser's own.
//
// What a failure is: a burn-down key in burndown/traces.json, scope
// `<script>@cdp:` (`<script>@cdp:uikit-scroll:offset` for a gated trace;
// `catch-150@cdp:tap:click` for a tap that fired on moving content;
// `press-delay@cdp:pressed:early` / `:never` for the pressed look of a
// touch inside a scroller). Firefox and WebKit skip: CDP is Chromium's.
import { For } from 'solid-js';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { RendererMain } from '@solid-multiplatform/renderer';
import {
  Config,
  getRenderer,
  type ElementNode,
} from '@solid-multiplatform/platform';
import { startApp } from '@solid-multiplatform/platform/host';
import { webHost } from '@solid-multiplatform/platform/host/web';
import { Column } from '@solid-multiplatform/platform/primitives';
import { browserBurnDownIo } from './browser-io';
import { expectBurnDown } from '../../verify/burndown.mjs';
import {
  constants as uikitConstants,
  referenceFor,
} from '../../verify/reference/uikit-scroll.mjs';
import {
  compareTraces,
  formatComparison,
} from '../../verify/traces/compare.mjs';
import { validateTrace, type Trace } from '../../verify/traces/format.mjs';
import { recordWorld } from '../../verify/traces/recorder';
import {
  script as scriptById,
  type GestureScript,
} from '../../verify/traces/scripts.mjs';
import { toleranceFor } from '../../verify/traces/tolerances.mjs';
import {
  arrivalsOf,
  openTouch,
  TOUCH_UNSUPPORTED,
  watchDelivery,
  type TouchSession,
} from '../../verify/traces/touch';

// The scene: 400 by 880 units drawn at one CSS pixel each (the tester
// iframe is 414 wide), a clipping viewport 800 tall at y 40, and a touch
// Column of 40 rows 200 tall in it: 8000 units of content, the scripts'
// list layout.
const WIDTH = 400;
const HEIGHT = 880;
const TOP = 40;
const VIEWPORT = 800;
const ROW = 200;
const ROWS = 40;
/** Where the finger runs across the rail, in scene units. */
const FINGER_X = WIDTH / 2;
/**
 * The scene pointer's slop (src/sdk/input.ts, AOSP TOUCH_SLOP): a drag
 * starts at the first sample past it. The model starts its drags there too.
 */
const SLOP = 8;

Config.overflowAudit = false;

let touch: TouchSession | undefined;
beforeAll(async () => {
  if (TOUCH_UNSUPPORTED === undefined) touch = await openTouch();
});
afterAll(async () => {
  await touch?.close();
});

interface Scene {
  surface: HTMLElement;
  column: ElementNode;
  rows: ElementNode[];
  clicks: number[];
  renderer: RendererMain;
  /** Client coordinates of a scene point. */
  client(x: number, y: number): { x: number; y: number };
  stop(): void;
}

function mount(): Scene {
  document.body.style.margin = '0';
  document.body.innerHTML = `<div id="app" style="width:${WIDTH}px;height:${HEIGHT}px"></div>`;
  const surface = document.getElementById('app')!;
  let column!: ElementNode;
  const rows: ElementNode[] = [];
  const clicks: number[] = [];
  const stop = startApp(
    webHost({ root: surface, namespace: 'touch-traces', semantics: false }),
    () => (
      <view width={WIDTH} height={HEIGHT}>
        <view y={TOP} width={WIDTH} height={VIEWPORT} clipping>
          <Column
            ref={(node: ElementNode) => {
              column = node;
            }}
            scroll="touch"
            gap={0}
          >
            <For each={Array.from({ length: ROWS }, (_, i) => i)}>
              {(i) => (
                <view
                  ref={(node: ElementNode) => {
                    rows[i] = node;
                  }}
                  width={WIDTH}
                  height={ROW}
                  style={{
                    color: i % 2 === 0 ? 0x243145ff : 0x385f92ff,
                    $pressed: { color: 0x6b8fc7ff },
                  }}
                  onMouseClick={() => {
                    clicks.push(i);
                  }}
                />
              )}
            </For>
          </Column>
        </view>
      </view>
    ),
    { renderer: { appWidth: WIDTH, appHeight: HEIGHT } },
  ) as () => void;
  const renderer = getRenderer();
  if (!(renderer instanceof RendererMain)) throw new Error('Expected WebGL');
  const canvas = surface.querySelector('canvas')!;
  return {
    surface,
    column,
    rows,
    clicks,
    renderer,
    client(x, y) {
      const box = canvas.getBoundingClientRect();
      return {
        x: box.left + (x * box.width) / WIDTH,
        y: box.top + (y * box.height) / HEIGHT,
      };
    },
    stop,
  };
}

/**
 * Resolves once the renderer draws nothing: three animation frames in a row
 * without one of its frames, and none requested.
 */
async function untilIdle(renderer: RendererMain, timeout = 8_000) {
  let ticked = false;
  const onTick = () => {
    ticked = true;
  };
  renderer.on('frameTick', onTick);
  const frame = () =>
    new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  try {
    const until = performance.now() + timeout;
    let quiet = 0;
    while (quiet < 3) {
      if (performance.now() > until)
        throw new Error(`the renderer did not go idle in ${timeout} ms`);
      ticked = false;
      await frame();
      quiet = ticked || renderer.frameRequested ? 0 : quiet + 1;
    }
  } finally {
    renderer.off('frameTick', onTick);
  }
}

/** Puts the content at `offset`, at rest, before a script plays. */
async function startAt(scene: Scene, offset: number) {
  await untilIdle(scene.renderer);
  scene.column.setImmediate('y', -offset);
  await untilIdle(scene.renderer);
}

interface ScriptRun {
  trace: Trace;
  /** The page received every sample, as touch, at its time. */
  delivered: { type: string; pointerType: string; time: number }[];
}

const round = (x: number) => Math.round(x * 1000) / 1000;

/**
 * Plays `s` into the scene with real touches and records the content's
 * offset on every frame: the first row's world top, which the scroller
 * moves, read against the viewport's top.
 */
async function playScript(scene: Scene, s: GestureScript): Promise<ScriptRun> {
  await startAt(scene, s.layout.start);
  const recording = recordWorld(scene.renderer, scene.rows[0]!, {
    id: `${s.id}@cdp`,
    subject: 'scroll.column',
    script: s.id,
    axis: 'y',
    value: (top) => TOP - top,
  });
  const watch = watchDelivery(scene.surface, recording);
  try {
    // The scripts' layout is the scene's: 8000 units of content in an 800
    // tall viewport, the finger's position along it from the viewport's top.
    const played = await touch!.play(s, (sample) =>
      scene.client(FINGER_X + (sample.cross ?? 0), TOP + sample.pos),
    );
    recording.anchor(played.start);
    await untilIdle(scene.renderer);
    const arrivals = arrivalsOf(s, played, watch.log, recording);
    const missing = arrivals.findIndex((a) => a === undefined);
    if (missing !== -1)
      throw new Error(
        `${s.id}: sample ${missing} (${s.samples[missing]!.phase} at ${s.samples[missing]!.t} ms) never reached the page`,
      );
    const trace = recording.stop({
      meta: {
        harness: 'B',
        backend: 'webgl',
        browser: 'chromium',
        input: 'cdp-touch',
        hz: 1000 / scene.renderer.animationManager.maxFirstStep,
        slop: SLOP,
        ...s.layout,
        arrivals: arrivals as number[],
        sendLatenessMax: round(Math.max(...played.lateness)),
      },
    });
    return {
      trace,
      delivered: watch.log.map((d) => ({
        type: d.type,
        pointerType: d.pointerType,
        time: d.time - played.start,
      })),
    };
  } finally {
    watch.stop();
  }
}

/**
 * The comparison with UIScrollView, annotated, and its burn-down key. The
 * gated one starts each drag where the scene's recognizer did; a second,
 * reported one takes it from where the finger went down (UIKit's
 * hysteresis is undecoded, so it never gates).
 */
async function compareWithUikit(
  run: ScriptRun,
  annotate: (message: string) => Promise<void>,
): Promise<string[]> {
  const { trace } = run;
  expect(validateTrace(trace)).toEqual([]);
  const tolerance = toleranceFor('uikit-scroll', trace);
  const comparison = compareTraces(trace, referenceFor(trace), tolerance);
  await annotate(formatComparison(trace.id, comparison));
  const fromDown = compareTraces(
    trace,
    referenceFor(trace, { followFromDown: true }),
    tolerance,
  );
  await annotate(formatComparison(`${trace.id} (from the down)`, fromDown));
  return !comparison.pass && comparison.gated
    ? [`${trace.script}@cdp:uikit-scroll:offset`]
    : [];
}

/** A test that skips, naming why, where CDP touch is not available. */
function touchTest(
  name: string,
  body: (ctx: {
    annotate: (message: string) => Promise<void>;
  }) => Promise<void>,
) {
  test(name, async (ctx) => {
    if (TOUCH_UNSUPPORTED !== undefined) ctx.skip(TOUCH_UNSUPPORTED);
    await body({ annotate: (m) => ctx.annotate(m).then(() => undefined) });
  });
}

touchTest(
  'a flick: CDP touches reach the scene as touch pointer events at their times, and the content follows UIScrollView',
  async ({ annotate }) => {
    const scene = mount();
    try {
      const s = scriptById('short-flick');
      const run = await playScript(scene, s);
      // Every sample arrived as a touch pointer event stamped with its
      // script time, in order: the browser's pipeline, not synthetic events.
      expect(run.delivered.every((d) => d.pointerType === 'touch')).toBe(true);
      const times = run.delivered.map((d) => d.time);
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(times.length).toBe(s.samples.length);
      // Stamped with the script's time: the page's 5 µs clock, and the
      // rounding of the start and of the protocol's epoch seconds.
      s.samples.forEach((x, i) => {
        expect(
          Math.abs(times[i]! - x.t),
          `sample ${i} of ${x.t} ms arrived stamped ${times[i]}`,
        ).toBeLessThanOrEqual(0.02);
      });
      // It flung: the finger alone moves the content 140 units.
      const offsets = run.trace.samples.map(([, v]) => v);
      expect(offsets.at(-1)! - s.layout.start).toBeGreaterThan(500);
      await expectBurnDown(
        'traces',
        [`${s.id}@cdp:`],
        await compareWithUikit(run, annotate),
        browserBurnDownIo,
      );
    } finally {
      scene.stop();
    }
  },
);

touchTest(
  'a flick held still 100 ms before lifting does not fling',
  async ({ annotate }) => {
    const scene = mount();
    try {
      const s = scriptById('flick-hold-release');
      const run = await playScript(scene, s);
      await expectBurnDown(
        'traces',
        [`${s.id}@cdp:`],
        await compareWithUikit(run, annotate),
        browserBurnDownIo,
      );
    } finally {
      scene.stop();
    }
  },
);

touchTest(
  'a pull past the top edge stretches by the rubber band and bounces back',
  async ({ annotate }) => {
    const scene = mount();
    try {
      const s = scriptById('pull-release');
      const run = await playScript(scene, s);
      // It went past the edge and came back to it.
      expect(Math.min(...run.trace.samples.map(([, v]) => v))).toBeLessThan(
        -50,
      );
      await expectBurnDown(
        'traces',
        [`${s.id}@cdp:`],
        await compareWithUikit(run, annotate),
        browserBurnDownIo,
      );
    } finally {
      scene.stop();
    }
  },
);

touchTest(
  'a pull past the top edge that the platform cancels (pointercancel) bounces back',
  async ({ annotate }) => {
    const scene = mount();
    try {
      const s = scriptById('pull-cancel');
      const run = await playScript(scene, s);
      expect(run.delivered.at(-1)?.type).toBe('pointercancel');
      await expectBurnDown(
        'traces',
        [`${s.id}@cdp:`],
        await compareWithUikit(run, annotate),
        browserBurnDownIo,
      );
    } finally {
      scene.stop();
    }
  },
);

touchTest(
  'a tap during momentum stops the content where it is drawn and fires no click',
  async ({ annotate }) => {
    const scene = mount();
    try {
      const s = scriptById('catch-150');
      const run = await playScript(scene, s);
      const keys = await compareWithUikit(run, annotate);
      if (scene.clicks.length > 0) {
        await annotate(`rows clicked by the catching tap: ${scene.clicks}`);
        keys.push(`${s.id}@cdp:tap:click`);
      }
      await expectBurnDown('traces', [`${s.id}@cdp:`], keys, browserBurnDownIo);
    } finally {
      scene.stop();
    }
  },
);

touchTest(
  `a touch on a row inside a scroller shows no pressed state before ${uikitConstants.pressDelayMs} ms`,
  async ({ annotate }) => {
    const scene = mount();
    try {
      await startAt(scene, 0);
      const row = scene.rows[1]!;
      // A finger on the second row, held 300 ms without moving, then lifted.
      const hold: GestureScript = {
        id: 'press-delay',
        title: 'a touch held still on a row inside a scroller',
        axis: 'y',
        hz: 60,
        samples: [
          { t: 0, pos: 300, phase: 'down' },
          { t: 300, pos: 300, phase: 'up', v: 0 },
        ],
        layout: { content: ROWS * ROW, viewport: VIEWPORT, start: 0 },
        gating: false,
      };
      // When the row shows as pressed, sampled on every animation frame
      // (the test's own loop, for the length of the hold).
      const seen: [number, boolean][] = [];
      let sampling = true;
      const sample = () => {
        seen.push([performance.now(), row.states.has('$pressed')]);
        if (sampling) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
      const watch = watchDelivery(scene.surface, { ticks: () => 0 });
      try {
        await touch!.play(hold, (x) => scene.client(FINGER_X, TOP + x.pos));
        await new Promise((resolve) => setTimeout(resolve, 360));
      } finally {
        sampling = false;
        watch.stop();
      }
      const delay = uikitConstants.pressDelayMs;
      // The wait is judged from when the page received the touch, before the
      // scene did: a touch the host delivered late would hide a short one.
      const down = watch.log.find((d) => d.type === 'pointerdown');
      if (down === undefined) throw new Error('the page received no touch');
      const relative = seen.map(([t, on]) => [t - down.at, on] as const);
      const early = relative.filter(([t, on]) => on && t < delay);
      const first = relative.find(([, on]) => on)?.[0];
      await annotate(
        `pressed first seen ${first === undefined ? 'never' : `${first.toFixed(1)} ms`} after the touch (delay ${delay} ms)`,
      );
      const keys: string[] = [];
      if (early.length > 0) keys.push('press-delay@cdp:pressed:early');
      if (first === undefined) keys.push('press-delay@cdp:pressed:never');
      await expectBurnDown(
        'traces',
        ['press-delay@cdp:'],
        keys,
        browserBurnDownIo,
      );
    } finally {
      scene.stop();
    }
  },
);
