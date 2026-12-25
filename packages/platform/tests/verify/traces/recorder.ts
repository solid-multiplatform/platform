// Records a node prop on every renderer frame as an smp-trace/1 (design/verify
// 3.4, harness B's recorder; u05 adds recordWorld). Nothing runs between
// frames: the recorder listens to the renderer's own `frameTick`, which
// fires at the start of a frame, before its animations step. The value read
// there is what the previous frame computed and drew, so each sample is
// stamped with that frame's time.
//
// A run started between frames takes its first step on the next frame, of
// at most one nominal frame (the WebGL renderer's `maxFirstStep`; the scene
// contract does not declare it). The
// trace's anchor, `start`, is that frame's time less its first step: the
// time the run's own clock reads 0. Samples and events are on that clock.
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
    if (previous !== undefined) samples.push([previous, read()]);
    if (waiting) {
      waiting = false;
      anchor = time - Math.min(delta, o.firstStep?.() ?? 1000 / 60);
    }
    previous = time;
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
      if (previous !== undefined) samples.push([previous, read()]);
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
