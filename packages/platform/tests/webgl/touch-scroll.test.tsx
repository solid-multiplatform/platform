// A `Row scroll="touch"` in a real browser engine: pointer events go through
// the web host's pointer sink, the rail follows the drag, the release flings,
// the rail snaps to item + gap, and a settled rail requests no more frames.
import { expect, test, vi } from 'vitest';
import { RendererMain } from '@solid-multiplatform/renderer';
import { getRenderer, type ElementNode } from '@solid-multiplatform/platform';
import { startApp } from '@solid-multiplatform/platform/host';
import { webHost } from '@solid-multiplatform/platform/host/web';
import { Row } from '@solid-multiplatform/platform/primitives';

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const ITEM = 180;
const GAP = 20;
const VIEWPORT = 580;
const ITEMS = 16;
const MAX = ITEMS * (ITEM + GAP) - GAP - VIEWPORT;

const mount = () => {
  document.body.innerHTML =
    '<div id="app" style="width:1920px;height:1080px"></div>';
  const surface = document.getElementById('app')!;
  // A synthetic PointerEvent has no active pointer to capture; the host's
  // capture call is a no-op here and the surface keeps receiving the moves.
  surface.setPointerCapture = () => {};
  surface.releasePointerCapture = () => {};
  let row!: ElementNode;
  const stop = startApp(
    webHost({
      root: surface,
      namespace: 'touch-scroll-test',
      semantics: false,
    }),
    () => (
      <view width={1920} height={1080}>
        <view width={VIEWPORT} height={200} clipping>
          <Row
            ref={(node: ElementNode) => {
              row = node;
            }}
            scroll="touch"
            gap={GAP}
          >
            {Array.from({ length: ITEMS }, (_, i) => (
              <view
                width={ITEM}
                height={200}
                color={i % 2 === 0 ? 0x243145ff : 0x385f92ff}
              />
            ))}
          </Row>
        </view>
      </view>
    ),
    { renderer: { appWidth: 1920, appHeight: 1080 } },
  ) as () => void;
  return { surface, row, stop };
};

/** Client coordinates for a scene point, through the fitted canvas. */
function pointerAt(surface: HTMLElement) {
  const canvas = surface.querySelector('canvas')!;
  const box = canvas.getBoundingClientRect();
  return (x: number, y: number) => ({
    clientX: box.left + (x * box.width) / 1920,
    clientY: box.top + (y * box.height) / 1080,
  });
}

// Changed in scroll-u03: this drag was a mouse's; a mouse no longer drags
// content (the last test), so the fling is a finger's.
test('a touch drag flings a Row, snaps it and stops', async () => {
  const { surface, row, stop } = mount();
  try {
    const renderer = getRenderer();
    if (!(renderer instanceof RendererMain)) throw new Error('Expected WebGL');
    let frames = 0;
    let idle = false;
    renderer.on('frameTick', () => {
      frames++;
      idle = false;
    });
    renderer.on('idle', () => {
      idle = true;
    });
    await vi.waitFor(() => expect(idle).toBe(true), { timeout: 5_000 });
    const at = pointerAt(surface);
    // The web host times each sample by its event's `timeStamp`, and events
    // made in one synchronous loop all carry the same instant. Give the drag
    // a fixed 16 ms cadence on that clock, as a 60 Hz digitizer would.
    let sampleTime = performance.now();
    // Keep the scene point in the source object so the events read naturally.
    const send = (type: string, x: number, y: number) => {
      const point = at(x, y);
      const event = new PointerEvent(type, {
        ...point,
        pointerId: 1,
        pointerType: 'touch',
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, 'timeStamp', { value: sampleTime });
      surface.dispatchEvent(event);
    };

    send('pointerdown', 500, 100);
    for (let x = 470; x >= 110; x -= 30) {
      sampleTime += 16;
      send('pointermove', x, 100);
    }
    // The rail followed the pointer.
    const dragged = -row.x;
    expect(dragged).toBeGreaterThan(300);
    const animate = vi.spyOn(row, 'animate');
    const beforeRelease = frames;
    sampleTime += 16;
    send('pointerup', 100, 100);

    // The controller and the renderer report when the flight and the
    // final draw finish, even when browser frames are delayed under load.
    expect(animate).toHaveBeenCalledTimes(1);
    const fling = animate.mock.results[0]!.value;
    expect(fling.state).not.toBe('stopped');
    row.updateLayout();
    expect(fling.state).not.toBe('stopped');
    await fling.waitUntilStopped();
    await vi.waitFor(
      () => {
        expect(idle).toBe(true);
        expect(frames).toBeGreaterThan(beforeRelease);
      },
      { timeout: 5_000 },
    );

    const settled = -row.x;
    // A fling carried it past where the finger released, and the snap put it
    // on a slot. How far the fling travels depends on the engine's event
    // timing; the bound is `max`.
    expect(settled).toBeGreaterThan(dragged + 50);
    expect(settled).toBeLessThanOrEqual(MAX + 0.5);
    const slot = ITEM + GAP;
    const nearest = Math.round(settled / slot) * slot;
    expect(Math.abs(settled - nearest)).toBeLessThan(0.05);

    const before = frames;
    const raf = vi.spyOn(window, 'requestAnimationFrame');
    try {
      await sleep(600);
      expect(frames).toBe(before);
      expect(raf).not.toHaveBeenCalled();
    } finally {
      raf.mockRestore();
    }
  } finally {
    stop();
  }
});

test('a mouse drag leaves the Row where it is: desktop content does not drag-scroll', async () => {
  const { surface, row, stop } = mount();
  try {
    const renderer = getRenderer();
    if (!(renderer instanceof RendererMain)) throw new Error('Expected WebGL');
    let idle = false;
    renderer.on('idle', () => {
      idle = true;
    });
    await vi.waitFor(() => expect(idle).toBe(true), { timeout: 5_000 });
    const at = pointerAt(surface);
    let sampleTime = performance.now();
    const send = (type: string, x: number, y: number) => {
      const event = new PointerEvent(type, {
        ...at(x, y),
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, 'timeStamp', { value: sampleTime });
      surface.dispatchEvent(event);
    };
    send('pointerdown', 500, 100);
    for (let x = 470; x >= 110; x -= 30) {
      sampleTime += 16;
      send('pointermove', x, 100);
    }
    sampleTime += 16;
    send('pointerup', 100, 100);
    expect(row.x || 0).toBe(0);
    // The wheel scrolls it instead, by the delta on its axis.
    const point = at(300, 100);
    surface.dispatchEvent(
      new WheelEvent('wheel', {
        ...point,
        deltaX: 120,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(row.x).toBe(-120);
  } finally {
    stop();
  }
});
