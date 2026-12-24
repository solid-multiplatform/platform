// A held arrow in a real renderer: a Column that receives a press and then the
// auto-repeats of a held Down scrolls at a steady speed (linear tracking legs),
// where the same cadence of fresh presses restarts an eased curve on every
// step and pulses. Measured on the node's drawn position, frame by frame.
import { expect, test, vi } from 'vitest';
import type { ElementNode, KeyEventLike } from '@solid-multiplatform/platform';
import {
  Column,
  useFocusManager,
} from '@solid-multiplatform/platform/primitives';
import { render, renderer, settle } from './setup';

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
  fire(type: 'keydown' | 'keyup', repeat: boolean) {
    const event = { key: 'ArrowDown', keyCode: 40, repeat };
    for (const l of type === 'keydown' ? this.down : this.up) l(event);
  }
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const ITEM = 120;
const REPEAT_DELAY = 400;
const INTERVAL = 80;
const REPEATS = 14;

/**
 * Holds Down (or, with `fresh`, taps it at the same cadence) and returns the
 * coefficient of variation of the scroll speed over the steady repeats: 0
 * for a constant speed.
 */
async function hold(fresh: boolean): Promise<{
  cv: number;
  steps: number;
  travelled: number;
}> {
  const keys = new Keys();
  let column!: ElementNode;
  const dispose = render(() => {
    useFocusManager(undefined, keys);
    return (
      <view width={1920} height={1080}>
        <view width={600} height={600} clipping>
          <Column
            ref={(node: ElementNode) => (column = node)}
            autofocus
            scroll="always"
          >
            {Array.from({ length: 40 }, (_, i) => (
              <view
                width={600}
                height={ITEM}
                color={i % 2 ? 0x243145ff : 0x385f92ff}
              />
            ))}
          </Column>
        </view>
      </view>
    );
  });
  try {
    await settle();
    const samples: { t: number; y: number }[] = [];
    let sampling = false;
    const onFrame = () => {
      if (sampling)
        samples.push({ t: performance.now(), y: column.lng.y as number });
    };
    renderer.on('frameTick', onFrame);
    const start = column.lng.y as number;
    keys.fire('keydown', false);
    await sleep(REPEAT_DELAY);
    for (let i = 0; i < REPEATS; i++) {
      // Steady state from the third repeat: the first leg is the delay's.
      if (i === 3) sampling = true;
      if (fresh) {
        keys.fire('keyup', false);
        keys.fire('keydown', false);
      } else keys.fire('keydown', true);
      await sleep(INTERVAL);
    }
    sampling = false;
    keys.fire('keyup', false);
    renderer.off('frameTick', onFrame);
    // The last leg lands where the last step scrolled to (`column.y` reads
    // the drawn value; the scroll target is kept apart).
    const target = (column as unknown as { _targetPosition: number })
      ._targetPosition;
    await vi.waitFor(() => expect(column.lng.y).toBe(target), {
      timeout: 5_000,
    });
    const steps = column.selected as number;
    const travelled = start - (column.lng.y as number);
    const speeds: number[] = [];
    for (let i = 1; i < samples.length; i++) {
      const dt = samples[i]!.t - samples[i - 1]!.t;
      if (dt > 0) speeds.push((samples[i - 1]!.y - samples[i]!.y) / dt);
    }
    const mean = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    const sd = Math.sqrt(
      speeds.reduce((a, b) => a + (b - mean) ** 2, 0) / speeds.length,
    );
    return { cv: sd / mean, steps, travelled };
  } finally {
    dispose();
  }
}

test('a held Down scrolls a Column at a steady speed', async ({ annotate }) => {
  const held = await hold(false);
  const tapped = await hold(true);
  await annotate(
    `speed variation (sd/mean): held ${held.cv.toFixed(3)}, tapped ${tapped.cv.toFixed(3)}`,
  );
  // Every repeat moved one item, and both scrolled as far.
  expect(held.steps).toBe(1 + REPEATS);
  expect(tapped.steps).toBe(1 + REPEATS);
  expect(held.travelled).toBe(tapped.travelled);
  expect(held.cv).toBeLessThan(tapped.cv / 2);
});
