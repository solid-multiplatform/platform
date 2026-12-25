// Records what a renderer draws on every frame as an smp-trace/1 (design/verify
// 3.4): a node prop (`recordProp`, a run started by the test) or the world
// position of a marker (`recordWorld`, harness B: whatever moves it). Nothing
// runs between frames: the recorder listens to the renderer's own
// `frameTick`, which fires at the start of a frame, before its animations
// step. The value read there is what the previous frame computed and drew,
// so each sample is stamped with that frame's time.
//
// A run started between frames takes its first step on the next frame, of
// at most one nominal frame (the WebGL renderer's `maxFirstStep`; the scene
// contract does not declare it). The
// trace's anchor, `start`, is that frame's time less its first step: the
// time the run's own clock reads 0. Samples and events are on that clock.
import type { SceneNode } from '@solid-multiplatform/renderer/contracts';
import { makeTrace, type Trace } from './format.mjs';

type FrameTick = (
  target: unknown,
  data: { time: number; delta: number },
) => void;

/** What the recorder needs of a renderer: its frame events. */
export interface FrameSource {
  on(event: 'frameTick', listener: FrameTick): void;
  off(event: 'frameTick', listener: FrameTick): void;
}

/**
 * A frame's time on the screen's clock, which never goes back. The WebGL loop
 * runs a wake frame from a timer when the browser's is late
 * (`wakeFallbackDelay`) and stamps it with the clock; the animation frame
 * after it can carry an older vsync time. It is drawn after, so no earlier.
 * Frames within 2 µs are at one time: a trace keeps times to the microsecond.
 */
const onScreen = (time: number, previous: number | undefined) =>
  previous === undefined || time > previous + 0.002 ? time : previous;

/** Adds what a frame drew: of two frames at one time, the last stays on screen. */
function addSample(samples: [number, number][], time: number, value: number) {
  const last = samples[samples.length - 1];
  if (last !== undefined && last[0] === time) last[1] = value;
  else samples.push([time, value]);
}

export interface RecordOptions {
  id: string;
  subject: string;
  unit?: Trace['unit'];
  script?: string;
  meta?: Record<string, unknown>;
  /**
   * The longest first step a run takes, in ms, read on the frame it takes
   * it (the renderer's nominal frame). Default one 60 Hz frame.
   */
  firstStep?: () => number;
}

export interface PropRecording {
  /** Call as the run starts: its first step is on the next frame. */
  started(): void;
  /** Frames recorded so far. */
  frames(): number;
  /**
   * Stops listening and returns the trace. The last frame's value is read
   * now: call it once the run has ended and nothing has written the prop.
   */
  stop(): Trace;
}

/**
 * Starts recording `read()` (a prop of a node: `() => node.lng.x`) on every
 * frame of `renderer`.
 */
export function recordProp(
  renderer: FrameSource,
  read: () => number,
  o: RecordOptions,
): PropRecording {
  const samples: [number, number][] = [];
  let previous: number | undefined;
  let waiting = false;
  let anchor: number | undefined;
  const listener: FrameTick = (_target, { time, delta }) => {
    if (previous !== undefined) addSample(samples, previous, read());
    previous = onScreen(time, previous);
    if (waiting) {
      waiting = false;
      anchor = previous - Math.min(delta, o.firstStep?.() ?? 1000 / 60);
    }
  };
  renderer.on('frameTick', listener);
  return {
    started() {
      waiting = true;
    },
    frames: () => samples.length,
    stop() {
      renderer.off('frameTick', listener);
      // A renderer that went idle after the run's last frame ticks no more.
      if (previous !== undefined) addSample(samples, previous, read());
      previous = undefined;
      if (anchor === undefined)
        throw new Error(`recordProp ${o.id}: the run never took a frame`);
      const from = anchor;
      return makeTrace({
        id: o.id,
        source: 'impl',
        subject: o.subject,
        ...(o.script !== undefined ? { script: o.script } : {}),
        unit: o.unit ?? 'u',
        anchor: 'start',
        samples: samples
          .filter(([t]) => t >= from)
          .map(([t, v]) => [t - from, v]),
        events: [[0, 'start']],
        ...(o.meta !== undefined ? { meta: o.meta } : {}),
      });
    },
  };
}

export interface WorldRecordOptions {
  id: string;
  subject: string;
  unit?: Trace['unit'];
  script?: string;
  /** The axis of the marker's world box to record. */
  axis: 'x' | 'y';
  /**
   * The recorded value from the marker's world position on `axis` (its
   * box's left or top edge): for a marker at the content's start, a
   * scroller's offset is `viewportStart - position`. Default the position.
   */
  value?: (position: number) => number;
}

export interface WorldRecording {
  /**
   * The page-clock time (`performance.now()`, the clock of event
   * `timeStamp`s and frame times) that is t = 0 in the trace: a script's
   * start. Set it any time before `stop`; frames before it are dropped.
   */
  anchor(time: number): void;
  /** Frames recorded so far. */
  frames(): number;
  /**
   * Frames begun so far. Input the page delivers now reaches the scene in
   * frame number `ticks()` (counting from 0): the next to begin.
   */
  ticks(): number;
  /** When frame number `index` began, on the page clock; undefined before it has. */
  frameTime(index: number): number | undefined;
  /**
   * Stops listening and returns the trace, the last frame's value read now:
   * call it once the content rests. `meta` and `events` (on the trace's
   * clock) go into the trace.
   */
  stop(o?: {
    meta?: Record<string, unknown>;
    events?: [number, string][];
  }): Trace;
}

/**
 * Starts recording where `marker` is drawn, on every frame of `renderer`:
 * its world box (`SceneNode.getWorldBounds`, the box of the last composed
 * frame) on `o.axis`. Put the marker inside the content a scroller moves:
 * the trace follows the content whether the scroller moves itself or a
 * content child (scroll:viewport), so it survives the scroll track's
 * restructure.
 */
export function recordWorld(
  renderer: FrameSource,
  marker: { lng: unknown },
  o: WorldRecordOptions,
): WorldRecording {
  const node = marker.lng as Partial<SceneNode>;
  if (typeof node.getWorldBounds !== 'function')
    throw new Error(
      `recordWorld ${o.id}: the backend reports no world bounds (SceneNode.getWorldBounds)`,
    );
  const bounds = node.getWorldBounds.bind(node);
  const read = () => {
    const box = bounds();
    const position = o.axis === 'x' ? box.x : box.y;
    return o.value === undefined ? position : o.value(position);
  };
  // On the page clock; the anchor is applied when the trace is made.
  const samples: [number, number][] = [];
  const times: number[] = [];
  let previous: number | undefined;
  let from: number | undefined;
  const listener: FrameTick = (_target, { time }) => {
    if (previous !== undefined) addSample(samples, previous, read());
    previous = onScreen(time, previous);
    times.push(previous);
  };
  renderer.on('frameTick', listener);
  return {
    anchor(time) {
      from = time;
    },
    frames: () => samples.length,
    ticks: () => times.length,
    frameTime: (index) => times[index],
    stop(s = {}) {
      renderer.off('frameTick', listener);
      if (from === undefined)
        throw new Error(`recordWorld ${o.id}: stopped before anchor()`);
      if (previous !== undefined) addSample(samples, previous, read());
      previous = undefined;
      const start = from;
      const kept = samples
        .filter(([t]) => t >= start)
        .map(([t, v]): [number, number] => [t - start, v]);
      if (kept.length === 0)
        throw new Error(`recordWorld ${o.id}: no frame after the anchor`);
      return makeTrace({
        id: o.id,
        source: 'impl',
        subject: o.subject,
        ...(o.script !== undefined ? { script: o.script } : {}),
        unit: o.unit ?? 'u',
        anchor: 'start',
        samples: kept,
        ...(s.events !== undefined ? { events: s.events } : {}),
        ...(s.meta !== undefined ? { meta: s.meta } : {}),
      });
    },
  };
}
