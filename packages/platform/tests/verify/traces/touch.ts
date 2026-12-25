// Harness B's input (design/verify 3.4): real touches through Chromium. A
// gesture script is played with the DevTools protocol's
// `Input.dispatchTouchEvent`, each sample sent at its time on the page clock
// and stamped with that time, so the browser's own pipeline delivers it:
// touch-action, pointer capture, `pointercancel` and the coalescing of moves
// into one `pointermove` per frame (`getCoalescedEvents`) are the browser's,
// not a test's synthetic `PointerEvent`. Arrival is the browser's too: a
// sample can reach the page later than its time, as a busy device's do. The
// page must be cross-origin isolated, or its event times are too coarse
// (vitest.webgl.config.ts, ISOLATED).
//
// The session is the page's (`cdp()` from vitest/browser: Playwright's
// Chromium only). The test runs in vitest's tester iframe, scaled into the
// orchestrator page, so a point in the iframe's client coordinates is mapped
// through the iframe's box to the page's before it is sent.
//
// Firefox and WebKit have no CDP session in vitest's Playwright provider:
// `TOUCH_UNSUPPORTED` names the reason a test skips with there.
import { cdp, server } from 'vitest/browser';
import type { GestureScript, ScriptSample } from './scripts.mjs';
import type { WorldRecording } from './recorder.ts';

/** Why touch traces cannot run in this browser, or undefined in Chromium. */
export const TOUCH_UNSUPPORTED: string | undefined =
  server.browser === 'chromium'
    ? undefined
    : `CDP Input.dispatchTouchEvent is Chromium's: vitest's Playwright provider gives ${server.browser} no CDP session`;

/** A point in the tester iframe's client coordinates (CSS pixels). */
export interface ClientPoint {
  x: number;
  y: number;
}

/** One sample as the page received it. */
export interface Delivered {
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel';
  pointerType: string;
  /** The event's `timeStamp` (page clock). */
  time: number;
  /** When the handler ran (page clock). */
  at: number;
  /** Frames begun when it ran (`WorldRecording.ticks`): it is drawn by that frame. */
  tick: number;
}

/** What `play` did. */
export interface Played {
  /** The page-clock time of the script's t = 0. */
  start: number;
  /** How late each sample was sent after its time, in ms (the transport's lateness, not the browser's). */
  lateness: number[];
}

export interface TouchSession {
  /** The page's coordinates for a point of this frame's client area. */
  toPage(point: ClientPoint): ClientPoint;
  /**
   * Plays `script`: each sample is sent at `start + t` (paced with timers,
   * never early) and stamped with that time. `at` places a sample in client
   * coordinates. Resolves once every event was dispatched.
   */
  play(
    script: GestureScript,
    at: (sample: ScriptSample) => ClientPoint,
    o?: { lead?: number },
  ): Promise<Played>;
  /** Touch emulation off: the page is as other tests expect it (no touch). */
  close(): Promise<void>;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const TYPES = {
  down: 'touchStart',
  move: 'touchMove',
  up: 'touchEnd',
  cancel: 'touchCancel',
} as const;

/** The pointer event the browser makes of each touch phase. */
const POINTER_TYPES = {
  down: 'pointerdown',
  move: 'pointermove',
  up: 'pointerup',
  cancel: 'pointercancel',
} as const;

/**
 * Turns on touch emulation for the page and returns a session that plays
 * scripts into it. Chromium only (`TOUCH_UNSUPPORTED`). Close it in a
 * `finally`: emulation outlives the test file otherwise.
 */
export async function openTouch(): Promise<TouchSession> {
  if (TOUCH_UNSUPPORTED !== undefined) throw new Error(TOUCH_UNSUPPORTED);
  if (!window.crossOriginIsolated)
    throw new Error(
      'touch traces need a cross-origin isolated page: any other rounds event times to 0.1 ms at random, so the page sees a finger of another speed than the script. vitest.webgl.config.ts sets the headers (ISOLATED)',
    );
  const session = cdp();
  // A touch screen for the page and its frames: touch events are enabled
  // and `navigator.maxTouchPoints` reports one. The first command also
  // opens the session, which takes the longest.
  await session.send('Emulation.setTouchEmulationEnabled', {
    enabled: true,
    maxTouchPoints: 1,
  });

  function toPage(point: ClientPoint): ClientPoint {
    const frame = window.frameElement as HTMLElement | null;
    if (frame === null) return point;
    // The orchestrator scales the iframe (transform-origin top left); its
    // box on the page is the scaled one.
    const box = frame.getBoundingClientRect();
    const scale = box.width / (frame.clientWidth || window.innerWidth);
    return {
      x: box.left + (frame.clientLeft + point.x) * scale,
      y: box.top + (frame.clientTop + point.y) * scale,
    };
  }

  return {
    toPage,
    async play(script, at, o = {}) {
      const start = performance.now() + (o.lead ?? 40);
      const lateness: number[] = [];
      const sends: Promise<unknown>[] = [];
      for (const sample of script.samples) {
        const due = start + sample.t;
        const wait = due - performance.now();
        if (wait > 0.5) await sleep(wait);
        lateness.push(Math.max(0, performance.now() - due));
        const type = TYPES[sample.phase];
        const point = toPage(at(sample));
        // Not awaited: the next sample is not held up by this one's round
        // trip. The session keeps the order.
        sends.push(
          session.send('Input.dispatchTouchEvent', {
            type,
            // A release lifts every touch: CDP wants no points for it.
            touchPoints:
              sample.phase === 'down' || sample.phase === 'move'
                ? [{ x: point.x, y: point.y, id: 1 }]
                : [],
            // Seconds since the epoch: the browser derives the event's
            // timeStamp from it.
            timestamp: (performance.timeOrigin + due) / 1000,
          }),
        );
      }
      await Promise.all(sends);
      return { start, lateness };
    },
    async close() {
      await session.send('Emulation.setTouchEmulationEnabled', {
        enabled: false,
      });
    },
  };
}

/**
 * Logs every pointer sample `element` receives (a coalesced move as one
 * entry per sample) with its time, its handler time and the frame that
 * draws it. Returns the log and how to stop.
 */
export function watchDelivery(
  element: HTMLElement,
  recording: Pick<WorldRecording, 'ticks'>,
): { log: Delivered[]; stop(): void } {
  const log: Delivered[] = [];
  const events = new AbortController();
  for (const type of [
    'pointerdown',
    'pointermove',
    'pointerup',
    'pointercancel',
  ] as const)
    element.addEventListener(
      type,
      (e) => {
        const at = performance.now();
        const tick = recording.ticks();
        const coalesced =
          type === 'pointermove' ? e.getCoalescedEvents?.() : undefined;
        const samples =
          coalesced !== undefined && coalesced.length > 0 ? coalesced : [e];
        for (const s of samples)
          log.push({
            type,
            pointerType: s.pointerType,
            time: s.timeStamp,
            at,
            tick,
          });
      },
      { capture: true, signal: events.signal },
    );
  return { log, stop: () => events.abort() };
}

/**
 * When each script sample reached the scene, on the script's clock: the
 * begin time of the frame that drew it (the first frame to begin after the
 * page delivered it), or its delivery time when no frame followed. Samples
 * are matched to deliveries by their time stamps, in order. Undefined for a
 * sample the page never received.
 */
export function arrivalsOf(
  script: GestureScript,
  played: Played,
  log: readonly Delivered[],
  recording: Pick<WorldRecording, 'frameTime'>,
): (number | undefined)[] {
  let from = 0;
  return script.samples.map((sample) => {
    const due = played.start + sample.t;
    const type = POINTER_TYPES[sample.phase];
    for (let i = from; i < log.length; i++) {
      const d = log[i]!;
      // Samples are milliseconds apart; a stamp is within microseconds.
      if (d.type !== type || Math.abs(d.time - due) > 1) continue;
      from = i + 1;
      const frame = recording.frameTime(d.tick);
      return (frame ?? d.at) - played.start;
    }
    return undefined;
  });
}
