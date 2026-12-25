// The web host's pointer bridge and the scene pointer's clock: event times
// and pointer types reach the scene, coalesced samples arrive one by one, and
// one press never mixes the host's clock with the scene's.
import * as v from 'vitest';
import * as lng from '@solid-multiplatform/platform';
import {
  bindPointerEvents,
  createScenePointer,
  type Point,
  type PointerSink,
  type ScenePointer,
} from '../src/sdk/input.js';
import { normalizeWheelDelta } from '../src/sdk/scroll.js';
import { renderer } from './setup.js';

interface PointerInit {
  x: number;
  y: number;
  time: number;
  type?: string;
  buttons?: number;
  coalesced?: Event[];
}

/** A pointer event as a browser dispatches it, on jsdom. */
function pointerEvent(name: string, init: PointerInit): Event {
  const event = new MouseEvent(name, {
    clientX: init.x,
    clientY: init.y,
    button: 0,
    buttons: init.buttons ?? 0,
    bubbles: true,
  });
  const extra: Record<string, unknown> = {
    pointerId: 1,
    pointerType: init.type ?? 'touch',
    timeStamp: init.time,
  };
  if (init.coalesced !== undefined) {
    const list = init.coalesced;
    extra['getCoalescedEvents'] = v.vi.fn(() => list);
  }
  for (const key in extra)
    Object.defineProperty(event, key, { value: extra[key] });
  return event;
}

interface Call {
  kind: string;
  point: Point;
  hover?: boolean;
}

/** A sink that copies each point: the web host hands one shared object. */
function recordingSink(calls: Call[]): PointerSink {
  const copy = (point: Point) => ({ ...point });
  return {
    down: (_id, point) => (
      calls.push({ kind: 'down', point: copy(point) }),
      true
    ),
    move: (_id, point, hover) =>
      void calls.push({ kind: 'move', point: copy(point), hover }),
    up: (_id, point) => void calls.push({ kind: 'up', point: copy(point) }),
    cancel: () => {},
    cancelAll: () => {},
    leave: () => {},
    wheel: () => false,
  };
}

function bridge() {
  const element = document.createElement('div');
  element.setPointerCapture = () => {};
  document.body.appendChild(element);
  const calls: Call[] = [];
  // As the web host does: one point object for every event.
  const shared: Point = { x: 0, y: 0 };
  const release = bindPointerEvents(element, recordingSink(calls), (x, y) => {
    shared.x = x;
    shared.y = y;
    return shared;
  });
  return {
    element,
    calls,
    dispose() {
      release();
      element.remove();
    },
  };
}

v.describe('the web pointer bridge', () => {
  v.it('forwards each event time and pointer type', () => {
    const b = bridge();
    try {
      b.element.dispatchEvent(
        pointerEvent('pointerdown', { x: 10, y: 20, time: 1_000, type: 'pen' }),
      );
      b.element.dispatchEvent(
        pointerEvent('pointermove', {
          x: 12,
          y: 20,
          time: 1_008,
          type: 'pen',
          buttons: 1,
        }),
      );
      b.element.dispatchEvent(
        pointerEvent('pointerup', { x: 14, y: 20, time: 1_016, type: 'pen' }),
      );
      v.expect(b.calls).toEqual([
        {
          kind: 'down',
          point: { x: 10, y: 20, time: 1_000, pointerType: 'pen' },
        },
        {
          kind: 'move',
          point: { x: 12, y: 20, time: 1_008, pointerType: 'pen' },
          hover: true,
        },
        {
          kind: 'up',
          point: { x: 14, y: 20, time: 1_016, pointerType: 'pen' },
        },
      ]);
    } finally {
      b.dispose();
    }
  });

  v.it('delivers a move that coalesces three samples as three moves', () => {
    const b = bridge();
    try {
      b.element.dispatchEvent(
        pointerEvent('pointerdown', { x: 0, y: 100, time: 2_000 }),
      );
      const samples = [
        pointerEvent('pointermove', { x: 0, y: 96, time: 2_004 }),
        pointerEvent('pointermove', { x: 0, y: 92, time: 2_008 }),
        pointerEvent('pointermove', { x: 0, y: 88, time: 2_012 }),
      ];
      b.element.dispatchEvent(
        pointerEvent('pointermove', {
          x: 0,
          y: 88,
          time: 2_012,
          buttons: 1,
          coalesced: samples,
        }),
      );
      const moves = b.calls.filter((call) => call.kind === 'move');
      v.expect(moves.map((call) => [call.point.y, call.point.time])).toEqual([
        [96, 2_004],
        [92, 2_008],
        [88, 2_012],
      ]);
      // A touch does not hover.
      v.expect(moves.every((call) => call.hover === false)).toBe(true);
      v.expect(moves.every((call) => call.point.pointerType === 'touch')).toBe(
        true,
      );
    } finally {
      b.dispose();
    }
  });

  v.it('asks a hovering mouse for no coalesced samples', () => {
    const b = bridge();
    try {
      const hover = pointerEvent('pointermove', {
        x: 5,
        y: 5,
        time: 3_000,
        type: 'mouse',
        coalesced: [pointerEvent('pointermove', { x: 4, y: 4, time: 2_996 })],
      });
      b.element.dispatchEvent(hover);
      v.expect(
        (hover as unknown as { getCoalescedEvents: v.Mock }).getCoalescedEvents,
      ).not.toHaveBeenCalled();
      v.expect(b.calls).toEqual([
        {
          kind: 'move',
          point: { x: 5, y: 5, time: 3_000, pointerType: 'mouse' },
          hover: true,
        },
      ]);
      // A pointer type the scene does not know is no type.
      b.element.dispatchEvent(
        pointerEvent('pointermove', { x: 6, y: 5, time: 3_004, type: 'eye' }),
      );
      v.expect(b.calls[1]!.point.pointerType).toBeUndefined();
    } finally {
      b.dispose();
    }
  });
});

v.describe('the scene pointer keeps one clock per press', () => {
  async function mountDrag() {
    const seen: lng.ScenePoint[] = [];
    let app!: lng.ElementNode;
    let pointer!: ScenePointer;
    const dispose = renderer.render(() => {
      const tree = (
        <view ref={app} width={800} height={600}>
          <view
            width={800}
            height={600}
            onPointerDrag={(_phase, point) => void seen.push({ ...point })}
          />
        </view>
      );
      pointer = createScenePointer(app, {}, undefined);
      return tree;
    }) as unknown as () => void;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    return {
      seen,
      pointer,
      dispose() {
        pointer.dispose();
        dispose();
      },
    };
  }

  v.it(
    'a host without times gets receipt times, marked synthetic',
    async () => {
      const m = await mountDrag();
      const now = v.vi.spyOn(performance, 'now');
      try {
        now.mockReturnValue(500);
        m.pointer.down(1, { x: 100, y: 100 });
        now.mockReturnValue(516);
        m.pointer.move(1, { x: 100, y: 120 });
        now.mockReturnValue(532);
        // A time on a later event of the same press is not mixed in.
        m.pointer.move(1, { x: 100, y: 140, time: 9_999_999 });
        now.mockReturnValue(548);
        m.pointer.up(1, { x: 100, y: 160 });
        v.expect(m.seen.map((p) => [p.time, p.synthetic])).toEqual([
          [516, true],
          [516, true],
          [532, true],
          [548, true],
        ]);
      } finally {
        now.mockRestore();
        m.dispose();
      }
    },
  );

  v.it(
    'a host with times keeps them, and a timeless event is the same instant',
    async () => {
      const m = await mountDrag();
      try {
        m.pointer.down(1, {
          x: 100,
          y: 100,
          time: 40_000,
          pointerType: 'touch',
        });
        m.pointer.move(1, { x: 100, y: 120, time: 40_016 });
        m.pointer.move(1, { x: 100, y: 140 });
        m.pointer.up(1, { x: 100, y: 160, time: 40_048 });
        v.expect(m.seen.map((p) => [p.time, p.synthetic])).toEqual([
          [40_016, false],
          [40_016, false],
          [40_016, false],
          [40_048, false],
        ]);
        v.expect(m.seen.every((p) => p.pointerType === 'touch')).toBe(true);
      } finally {
        m.dispose();
      }
    },
  );
});

v.describe('normalizeWheelDelta', () => {
  v.it('keeps pixels, converts lines to 16 and pages to the view size', () => {
    v.expect(normalizeWheelDelta({ deltaX: 3, deltaY: 120 }, 800)).toEqual({
      x: 3,
      y: 120,
    });
    v.expect(
      normalizeWheelDelta({ deltaX: 0, deltaY: 3, deltaMode: 1 }, 800),
    ).toEqual({ x: 0, y: 48 });
    v.expect(
      normalizeWheelDelta({ deltaX: 0, deltaY: -1, deltaMode: 2 }, 800),
    ).toEqual({ x: 0, y: -800 });
  });
});
