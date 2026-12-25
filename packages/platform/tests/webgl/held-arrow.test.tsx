// A held arrow, and the same cadence of fresh presses, in a real renderer: a
// Row, a Column and a VirtualRow scroll at an even speed. The remote's
// repeats come every 80 ms with up to 8 ms of jitter (a timer, a slow frame);
// a repeat that comes late must find the list still moving, and a press that
// takes a moving list over must carry its speed, not start a curve from rest.
//
// The page's frame clock is driven by the test: requestAnimationFrame and
// performance.now are the test's, each frame is exactly 1/60 s, and the keys
// arrive at their scheduled times between frames. What is measured is the
// drawn position, frame by frame, so a busy machine cannot make the cadence,
// rather than the motion, uneven (the reason the previous, wall-clock
// version of this test left the gate).
import { expect, test, vi } from 'vitest';
import type { ElementNode, KeyEventLike } from '@solid-multiplatform/platform';
import {
  Column,
  Row,
  VirtualRow,
  useFocusManager,
} from '@solid-multiplatform/platform/primitives';
import { frameCount, render, settle } from './setup';

type Listener = (event: KeyEventLike) => void;

class Keys {
  down: Listener[] = [];
  up: Listener[] = [];
  addEventListener(type: 'keydown' | 'keyup', l: Listener) {
    (type === 'keydown' ? this.down : this.up).push(l);
  }
  removeEventListener(type: 'keydown' | 'keyup', l: Listener) {
    const list = type === 'keydown' ? this.down : this.up;
    list.splice(list.indexOf(l), 1);
  }
  fire(type: 'keydown' | 'keyup', key: string, repeat: boolean) {
    const keyCode = key === 'ArrowRight' ? 39 : 40;
    const event = { key, keyCode, repeat };
    for (const l of type === 'keydown' ? this.down : this.up) l(event);
  }
}

const FRAME = 1000 / 60;
const REPEAT_DELAY = 400;
const INTERVAL = 80;
const JITTER = 8;
const PRESSES = 18;
/** The repeats before this one settle from the repeat delay's long leg. */
const STEADY_FROM = 4;

/** Seeded jitter in [-JITTER, JITTER] ms, the same every run. */
function jitter(count: number): number[] {
  let seed = 0x2545f491;
  return Array.from({ length: count }, () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return ((seed / 0xffffffff) * 2 - 1) * JITTER;
  });
}

type Kind = 'Row' | 'Column' | 'VirtualRow';

/** The scene for one list, and where its content is drawn along the axis. */
function scene(kind: Kind, keys: Keys) {
  let list!: ElementNode;
  const dispose = render(() => {
    useFocusManager(undefined, keys);
    const tile = (i: number) => (
      <view
        width={kind === 'Column' ? 600 : 160}
        height={120}
        color={i % 2 ? 0x243145ff : 0x385f92ff}
      />
    );
    return (
      <view width={1920} height={1080}>
        <view width={1200} height={600} clipping>
          {kind === 'Row' ? (
            <Row ref={list} autofocus scroll="always">
              {Array.from({ length: 60 }, (_, i) => tile(i))}
            </Row>
          ) : kind === 'Column' ? (
            <Column ref={list} autofocus scroll="always">
              {Array.from({ length: 60 }, (_, i) => tile(i))}
            </Column>
          ) : (
            <VirtualRow
              ref={list}
              autofocus
              each={Array.from({ length: 200 }, (_, i) => i)}
              displaySize={6}
              bufferSize={2}
            >
              {(item) => (
                <view
                  item={item()}
                  width={160}
                  height={120}
                  color={item() % 2 ? 0x243145ff : 0x385f92ff}
                />
              )}
            </VirtualRow>
          )}
        </view>
      </view>
    );
  });
  const axis = kind === 'Column' ? 'y' : 'x';
  /**
   * How far the content has scrolled, in scene units: the list's drawn
   * offset; for a VirtualRow, plus where the window's first item sits for
   * its data index, so a window shift (the row jumps back a slot as its
   * items move on one) reads as no motion.
   */
  const offset = (): number => {
    const own = -(list.lng[axis] as number);
    if (kind !== 'VirtualRow') return own;
    const [first, second] = list.children as ElementNode[];
    const slot = (second!.lng.x as number) - (first!.lng.x as number);
    return own - (first!.lng.x as number) + (first!.item as number) * slot;
  };
  return { list, offset, dispose };
}

interface Run {
  /** Speed per frame over the steady presses, in units per ms. */
  speeds: number[];
  /** Presses that moved the list one item. */
  steps: number;
  /** Frames drawn in the 100 ms after the list settled. */
  idleFrames: number;
}

/**
 * Holds the arrow (or, `tapped`, presses it afresh at the same cadence) on
 * the driven clock and returns the drawn speed of every frame between the
 * STEADY_FROM-th press and the last.
 */
async function drive(kind: Kind, tapped: boolean): Promise<Run> {
  const keys = new Keys();
  const key = kind === 'Column' ? 'ArrowDown' : 'ArrowRight';
  const { list, offset, dispose } = scene(kind, keys);
  const realRaf = window.requestAnimationFrame;
  const realCancel = window.cancelAnimationFrame;
  try {
    await settle();
    const queue = new Map<number, FrameRequestCallback>();
    let handle = 0;
    window.requestAnimationFrame = (callback) => {
      queue.set(++handle, callback);
      return handle;
    };
    window.cancelAnimationFrame = (id) => {
      queue.delete(id);
    };
    let now = performance.now();
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    const shake = jitter(PRESSES);
    const presses = [now + FRAME / 2];
    for (let i = 1; i < PRESSES; i++)
      presses.push(
        presses[0]! +
          REPEAT_DELAY +
          (i - 1) * INTERVAL +
          (i > 1 ? shake[i]! : 0),
      );

    const samples: { t: number; at: number }[] = [];
    const start = offset();
    let frameTime = now;
    let pressed = 0;
    let quiet = 0;
    for (let n = 0; n < 2000 && quiet < 3; n++) {
      const nextFrame = frameTime + FRAME;
      if (pressed < PRESSES && presses[pressed]! <= nextFrame) {
        now = presses[pressed]!;
        if (pressed > 0 && tapped) keys.fire('keyup', key, false);
        keys.fire('keydown', key, pressed > 0 && !tapped);
        pressed++;
        if (pressed === PRESSES) keys.fire('keyup', key, false);
        await flush();
        continue;
      }
      now = frameTime = nextFrame;
      const callbacks = [...queue.values()];
      queue.clear();
      for (const callback of callbacks) callback(now);
      await flush();
      samples.push({ t: now, at: offset() });
      quiet = pressed === PRESSES && queue.size === 0 ? quiet + 1 : 0;
    }
    expect(queue.size, 'the list settles').toBe(0);

    // Settled: no frame is requested for 100 ms on the driven clock.
    const drawn = frameCount();
    for (let t = 0; t < 100; t += FRAME) {
      now += FRAME;
      await flush();
    }
    expect(queue.size).toBe(0);
    vi.restoreAllMocks();
    window.requestAnimationFrame = realRaf;
    window.cancelAnimationFrame = realCancel;
    // And none on the real clock either.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const idleFrames = frameCount() - drawn;

    const from = presses[STEADY_FROM]!;
    const to = presses[PRESSES - 1]!;
    const speeds: number[] = [];
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1]!;
      const b = samples[i]!;
      if (a.t >= from && b.t <= to) speeds.push((b.at - a.at) / (b.t - a.t));
    }
    const slot =
      kind === 'Column'
        ? 120 + ((list.gap as number) || 0)
        : 160 + ((list.gap as number) || 0);
    const steps = Math.round((offset() - start) / slot);
    return { speeds, steps, idleFrames };
  } finally {
    vi.restoreAllMocks();
    window.requestAnimationFrame = realRaf;
    window.cancelAnimationFrame = realCancel;
    dispose();
  }
}

const mean = (values: number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

function summary(run: Run) {
  const average = mean(run.speeds);
  const sd = Math.sqrt(mean(run.speeds.map((s) => (s - average) ** 2)));
  return {
    slowest: Math.min(...run.speeds) / average,
    variation: sd / average,
  };
}

test.for([
  ['Row', false],
  ['Row', true],
  ['Column', false],
  ['Column', true],
  ['VirtualRow', false],
  ['VirtualRow', true],
] satisfies [Kind, boolean][])(
  '%s, tapped %s: an even speed, and nothing drawn once settled',
  async ([kind, tapped], { annotate }) => {
    const run = await drive(kind, tapped);
    const { slowest, variation } = summary(run);
    await annotate(
      `${kind} ${tapped ? 'tapped' : 'held'}: slowest frame ${(slowest * 100).toFixed(0)}% of the mean, sd/mean ${variation.toFixed(3)}, ${run.speeds.length} frames`,
    );
    // Every press moved the list one item.
    expect(run.steps).toBe(PRESSES);
    expect(slowest).toBeGreaterThanOrEqual(0.35);
    expect(variation).toBeLessThan(0.25);
    expect(run.idleFrames).toBe(0);
  },
);
