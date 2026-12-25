// The recorders' clock (traces/recorder.ts), on a fake renderer: the frames
// are the ones Chromium drew under load on 2026-12-24, where the WebGL loop's
// fallback timer stamped a wake frame 17 ms after the vsync time of the
// animation frame that followed it, and where two frames came under a
// microsecond apart.
import { expect, it } from 'vitest';
import { recordProp, recordWorld } from './traces/recorder.ts';

/** `[time, value drawn]` of each frame. */
const FRAMES: [number, number][] = [
  [302, -78.5],
  [386, -92.6],
  [369, -93.1],
  [386.0008, -92.7],
  [402, -89.7],
];
/** Ascending; of the three frames shown at 386, the last. */
const SHOWN = [
  [302, -78.5],
  [386, -92.7],
  [402, -89.7],
];

type Tick = (
  target: unknown,
  data: { time: number; delta: number; cost: number },
) => void;

function fakeRenderer() {
  let listener: Tick | undefined;
  let drawn = 0;
  return {
    on: (_event: 'frameTick', l: Tick) => {
      listener = l;
    },
    off: () => {
      listener = undefined;
    },
    draw(frames: [number, number][]) {
      for (const [time, value] of frames) {
        listener?.(undefined, { time, delta: 0, cost: 0 });
        drawn = value;
      }
    },
    value: () => drawn,
  };
}

it("recordWorld keeps the screen's clock when a frame's time goes back", () => {
  const renderer = fakeRenderer();
  const marker = {
    lng: {
      getWorldBounds: () => ({
        x: 0,
        y: renderer.value(),
        width: 1,
        height: 1,
      }),
    },
  };
  const recording = recordWorld(renderer, marker, {
    id: 'back',
    subject: 'fake',
    axis: 'y',
  });
  recording.anchor(0);
  renderer.draw(FRAMES);
  expect(recording.ticks()).toBe(5);
  // Input that frame 2 (stamped 369) drew was on screen at 386.
  expect(recording.frameTime(2)).toBe(386);
  expect(recording.stop().samples).toEqual(SHOWN);
});

it("recordProp keeps the screen's clock when a frame's time goes back", () => {
  const renderer = fakeRenderer();
  const recording = recordProp(renderer, renderer.value, {
    id: 'back',
    subject: 'fake',
  });
  recording.started();
  renderer.draw(FRAMES);
  // The run's clock: its first frame, 302, steps 0 ms here (delta 0).
  expect(recording.stop().samples).toEqual(
    SHOWN.map(([t, v]) => [t! - 302, v]),
  );
});
