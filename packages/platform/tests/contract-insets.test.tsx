// The inset model: one narrow signal per piece of the window (its size, each
// inset kind, the keyboard), groups that are per-edge maxima of their kinds,
// and a consumption scope so a nested container never applies an edge an
// ancestor already applied.
import * as v from 'vitest';
import { createEffect, createRoot, type JSX } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  InsetScope,
  contentRect,
  insets,
  keyboard,
  keyboardAnimation,
  useInsets,
  windowSize,
} from '@solid-multiplatform/platform';
import { Modal, SafeArea } from '@solid-multiplatform/platform/primitives';
import { Screen, Spacer } from '@solid-multiplatform/platform/app';
import { setCapabilities } from '../src/sdk/capabilities.js';
import { breakpoint, layoutMargin } from '../src/sdk/responsive.js';
import type { Insets } from '../src/sdk/viewport.js';
import {
  setChromeInset,
  setOverscan,
  updateViewport,
  viewport,
  zeroInsets,
  type ViewportInput,
} from '../src/sdk/viewport.js';
import { renderer, waitForUpdate } from './setup.js';

const edges = (top: number, right: number, bottom: number, left: number) => ({
  top,
  right,
  bottom,
  left,
});

const phone: ViewportInput = {
  width: 390,
  height: 844,
  scale: 3,
  safeArea: edges(59, 0, 34, 0),
  reducedMotion: false,
};

v.afterEach(() => {
  v.vi.restoreAllMocks();
  setChromeInset(0);
  updateViewport({ ...phone, safeArea: zeroInsets, keyboard: { height: 0 } });
});

v.describe('narrow signals', () => {
  v.it(
    'a reader of the window size and the breakpoint does not run for the keyboard',
    () => {
      updateViewport(phone);
      let runs = 0;
      const dispose = createRoot((dispose) => {
        createEffect(() => {
          void windowSize();
          void breakpoint();
          runs++;
        });
        return dispose;
      });
      v.expect(runs).toBe(1);
      updateViewport({ ...phone, keyboard: { height: 300 } });
      v.expect(keyboard().height).toBe(300);
      updateViewport({ ...phone, keyboard: { height: 0 } });
      v.expect(keyboard().height).toBe(0);
      // The deprecated input moves only the keyboard, too.
      updateViewport({ ...phone, keyboardInset: 280 });
      updateViewport({ ...phone, keyboardInset: 0 });
      v.expect(runs).toBe(1);
      updateViewport({ ...phone, width: 700 });
      v.expect(runs).toBe(2);
      dispose();
    },
  );

  v.it(
    'a reader of the breakpoint runs when the class changes, not the width',
    () => {
      updateViewport(phone);
      let runs = 0;
      const dispose = createRoot((dispose) => {
        createEffect(() => {
          void breakpoint();
          runs++;
        });
        return dispose;
      });
      updateViewport({ ...phone, width: 400 });
      updateViewport({ ...phone, width: 500 });
      v.expect(runs).toBe(1);
      updateViewport({ ...phone, width: 700 });
      v.expect([runs, breakpoint()]).toEqual([2, 'medium']);
      dispose();
    },
  );

  v.it('a reader of one kind does not run when another kind changes', () => {
    updateViewport(phone);
    let runs = 0;
    const dispose = createRoot((dispose) => {
      createEffect(() => {
        void insets('statusBars');
        runs++;
      });
      return dispose;
    });
    updateViewport({
      ...phone,
      insets: { navigationBars: edges(0, 0, 34, 0) },
      keyboard: { height: 300 },
    });
    v.expect(runs).toBe(1);
    updateViewport({ ...phone, insets: { statusBars: edges(54, 0, 0, 0) } });
    v.expect(runs).toBe(2);
    dispose();
  });
});

v.describe('kinds and groups', () => {
  v.it(
    'the safe area is the per-edge maximum of the host safe area, bars, cutout and overscan, never the keyboard',
    () => {
      updateViewport({
        ...phone,
        safeArea: edges(10, 1, 2, 3),
        insets: {
          statusBars: edges(24, 0, 0, 0),
          navigationBars: edges(0, 48, 20, 0),
          captionBar: edges(30, 0, 0, 0),
          displayCutout: edges(0, 0, 0, 80),
          overscan: edges(5, 5, 40, 5),
          systemGestures: edges(0, 100, 100, 100),
        },
        keyboard: { height: 300 },
      });
      v.expect(insets('systemBars')).toEqual(edges(30, 48, 20, 0));
      v.expect(insets('safeArea')).toEqual(edges(30, 48, 40, 80));
      v.expect(insets('ime')).toEqual(edges(0, 0, 300, 0));
      v.expect(insets('systemGestures')).toEqual(edges(0, 100, 100, 100));
      // The bottom kept clear is the larger of the two, not their sum.
      v.expect(contentRect({ keyboard: true })).toEqual({
        x: 80,
        y: 30,
        width: 390 - 80 - 48,
        height: 844 - 30 - 300,
      });
      v.expect(contentRect()).toEqual({
        x: 80,
        y: 30,
        width: 390 - 80 - 48,
        height: 844 - 30 - 40,
      });
      v.expect(contentRect({ edges: ['top'] })).toEqual({
        x: 0,
        y: 30,
        width: 390,
        height: 844 - 30,
      });
    },
  );

  v.it(
    'the keyboard carries the host animation, timed from the publish',
    () => {
      const now = v.vi.spyOn(performance, 'now').mockReturnValue(1000);
      updateViewport({
        ...phone,
        keyboard: {
          height: 300,
          animation: { duration: 250, easing: 'linear' },
        },
      });
      v.expect(keyboard()).toEqual({
        height: 300,
        animation: { duration: 250, easing: 'linear', startedAt: 1000 },
      });
      v.expect(keyboardAnimation()).toEqual({
        duration: 250,
        easing: 'linear',
      });
      // A republish of the same height is not a new transition.
      now.mockReturnValue(1100);
      updateViewport({
        ...phone,
        keyboard: {
          height: 300,
          animation: { duration: 250, easing: 'linear' },
        },
      });
      v.expect(keyboard().animation?.startedAt).toBe(1000);
      // What is left of it.
      v.expect(keyboardAnimation()).toEqual({
        duration: 150,
        easing: 'linear',
      });
      now.mockReturnValue(1250);
      v.expect(keyboardAnimation()).toBeUndefined();
      // A change without an animation is immediate.
      updateViewport({ ...phone, keyboard: { height: 0 } });
      v.expect(keyboard()).toEqual({ height: 0 });
      v.expect(keyboardAnimation()).toBeUndefined();
    },
  );

  v.it("today's host inputs keep today's viewport() values", () => {
    // Android: bars, cutout and the IME given separately.
    updateViewport({
      ...phone,
      safeArea: edges(24, 0, 48, 0),
      systemBars: edges(24, 0, 48, 0),
      displayCutout: edges(6, 0, 0, 0),
      ime: edges(0, 0, 280, 0),
      keyboardInset: 280,
    });
    let current = viewport();
    v.expect(current.safeArea).toEqual(edges(24, 0, 48, 0));
    v.expect(current.insets.safeArea).toEqual(edges(24, 0, 48, 0));
    v.expect(current.insets.systemBars).toEqual(edges(24, 0, 48, 0));
    v.expect(current.insets.displayCutout).toEqual(edges(6, 0, 0, 0));
    v.expect(current.insets.ime).toEqual(edges(0, 0, 280, 0));
    v.expect(current.keyboardInset).toBe(280);
    v.expect(current.reducedMotion).toBe(false);
    // The deprecated bars split into the kinds they are made of.
    v.expect(insets('statusBars')).toEqual(edges(24, 0, 0, 0));
    v.expect(insets('navigationBars')).toEqual(edges(0, 0, 48, 0));
    // iOS: one safe area and a keyboard height.
    updateViewport({ ...phone, keyboardInset: 336, reducedMotion: true });
    current = viewport();
    v.expect(current.safeArea).toEqual(edges(59, 0, 34, 0));
    v.expect(current.insets.systemBars).toEqual(zeroInsets);
    v.expect(current.insets.ime).toEqual(edges(0, 0, 336, 0));
    v.expect(current.keyboardInset).toBe(336);
    v.expect(current.reducedMotion).toBe(true);
    v.expect(current.framebufferWidth).toBe(1170);
    // An unchanged publish keeps the same object.
    updateViewport({ ...phone, keyboardInset: 336, reducedMotion: true });
    v.expect(viewport()).toBe(current);
    // A desktop window: no insets but the scene's own title bar.
    updateViewport({ ...phone, safeArea: zeroInsets, keyboardInset: 0 });
    setChromeInset(40);
    v.expect(viewport().safeArea).toEqual(edges(40, 0, 0, 0));
    v.expect(viewport().insets.systemBars.top).toBe(40);
    v.expect(insets('captionBar')).toEqual(edges(40, 0, 0, 0));
    setChromeInset(0);
    v.expect(viewport().safeArea).toEqual(zeroInsets);
  });

  v.it('a viewport passed back as input keeps its values', () => {
    updateViewport({
      ...phone,
      insets: { statusBars: edges(54, 0, 0, 0) },
      keyboard: { height: 200 },
    });
    const before = viewport();
    updateViewport({ ...viewport(), reducedMotion: true });
    v.expect(viewport().safeArea).toEqual(before.safeArea);
    v.expect(viewport().insets.statusBars).toEqual(edges(54, 0, 0, 0));
    v.expect(keyboard().height).toBe(200);
    // The deprecated keyboard field is what such a caller changes.
    updateViewport({ ...viewport(), keyboardInset: 0 });
    v.expect(keyboard().height).toBe(0);
  });
});

v.describe('consumption', () => {
  let dispose: (() => void) | undefined;
  v.afterEach(() => {
    dispose?.();
    dispose = undefined;
  });

  const mount = async (app: () => JSX.Element) => {
    dispose = renderer.render(app);
    await waitForUpdate();
  };

  v.it(
    'a SafeArea inside a Screen does not apply the edges again',
    async () => {
      updateViewport(phone);
      let child!: lng.ElementNode;
      await mount(() => (
        <Screen padding={8}>
          <SafeArea>
            <view ref={child} width={10} height={10} />
          </SafeArea>
        </Screen>
      ));
      v.expect(child.lng.absY).toBe(59 + 8);
      v.expect(child.lng.absX).toBe(8);
    },
  );

  v.it('a SafeArea inside a SafeArea applies each edge once', async () => {
    updateViewport({ ...phone, safeArea: edges(30, 5, 20, 10) });
    let child!: lng.ElementNode;
    let inner!: lng.ElementNode;
    await mount(() => (
      <SafeArea>
        <SafeArea ref={inner}>
          <view ref={child} width={1} height={1} />
        </SafeArea>
      </SafeArea>
    ));
    v.expect([child.lng.absX, child.lng.absY]).toEqual([10, 30]);
    // The inner box's children sit at its own origin.
    v.expect([child.parent!.x, child.parent!.y]).toEqual([0, 0]);
    v.expect(inner).toBeDefined();
  });

  v.it(
    'a SafeArea applies only the edges that are left, and passes the rest on',
    async () => {
      updateViewport({ ...phone, safeArea: edges(30, 5, 20, 10) });
      let child!: lng.ElementNode;
      let seen!: Insets;
      await mount(() => (
        <SafeArea edges={['top']}>
          <SafeArea>
            <Probe onInsets={(value) => (seen = value)} />
            <view ref={child} width={1} height={1} />
          </SafeArea>
        </SafeArea>
      ));
      v.expect([child.lng.absX, child.lng.absY]).toEqual([10, 30]);
      v.expect(seen).toEqual(zeroInsets);
    },
  );

  v.it('a dialog opened inside a Screen sees the window insets', async () => {
    updateViewport(phone);
    let inScreen!: Insets;
    let inModal!: Insets;
    await mount(() => (
      <Screen padding={8}>
        <Probe onInsets={(value) => (inScreen = value)} />
        <Modal visible label="Dialog">
          <Probe onInsets={(value) => (inModal = value)} />
        </Modal>
      </Screen>
    ));
    v.expect(inScreen).toEqual(zeroInsets);
    v.expect(inModal).toEqual(edges(59, 0, 34, 0));
  });

  v.it(
    'a Screen passes on the safe-area edges it does not apply, in its own units',
    async () => {
      updateViewport(phone);
      let seen!: Insets;
      let column!: lng.ElementNode;
      await mount(() => (
        <Screen
          ref={column}
          padding={8}
          safeAreaEdges={['top', 'left', 'right']}
        >
          <Probe onInsets={(value) => (seen = value)} />
        </Screen>
      ));
      v.expect(seen).toEqual(edges(0, 0, 34, 0));
      // The column stops at the padding, not at the home indicator.
      v.expect([column.y, column.height]).toEqual([67, 844 - 67 - 8]);
      dispose!();

      // A design size halves the scene: what is left doubles in design units.
      updateViewport({
        ...phone,
        width: 960,
        height: 540,
        safeArea: edges(0, 0, 20, 0),
      });
      await mount(() => (
        <Screen
          padding={0}
          designSize={{ width: 1920, height: 1080 }}
          safeAreaEdges={['top']}
        >
          <Probe onInsets={(value) => (seen = value)} />
        </Screen>
      ));
      v.expect(seen).toEqual(edges(0, 0, 40, 0));
    },
  );

  v.it(
    'a Screen handles the keyboard for its children, a dialog opened from it does not',
    async () => {
      updateViewport(phone);
      let inScreen!: () => boolean;
      let inModal!: () => boolean;
      let runs = 0;
      await mount(() => (
        <Screen padding={8} safeAreaEdges={['top']}>
          <Probe
            onKeyboardHandled={(value) => (inScreen = value)}
            onRun={() => runs++}
          />
          <Modal visible label="Dialog">
            <Probe onKeyboardHandled={(value) => (inModal = value)} />
          </Modal>
        </Screen>
      ));
      v.expect(useInsets().keyboardHandled()).toBe(false);
      v.expect(inScreen()).toBe(true);
      v.expect(inModal()).toBe(false);
      // The Screen's frame follows the keyboard; what it passes on does not.
      v.expect(runs).toBe(1);
      updateViewport({ ...phone, keyboard: { height: 300 } });
      updateViewport({ ...phone, keyboard: { height: 0 } });
      await waitForUpdate();
      v.expect(runs).toBe(1);
    },
  );

  v.it('an InsetScope follows the window as it changes', async () => {
    updateViewport(phone);
    let area!: () => Insets;
    await mount(() => (
      <InsetScope consume={['top']} scale={2}>
        <Probe onEnvironment={(value) => (area = value)} />
      </InsetScope>
    ));
    v.expect(area()).toEqual(edges(0, 0, 17, 0));
    updateViewport({ ...phone, safeArea: edges(0, 44, 21, 44) });
    v.expect(area()).toEqual(edges(0, 22, 10.5, 22));
  });

  v.it(
    "the docs' tab bar runs under the home indicator and the cutout, and only its tabs clear them",
    async () => {
      // docs/essentials/insets.md, "Applying an inset once".
      let bar!: lng.ElementNode;
      let tabs!: lng.ElementNode;
      function TabBar() {
        const { safeArea } = useInsets();
        return (
          <SafeArea
            ref={bar}
            edges={['left', 'right', 'bottom']}
            width={windowSize().width}
            height={49 + safeArea().bottom}
            style={{ color: 0x101826ff }}
          >
            <view ref={tabs} width={100} height={49} />
          </SafeArea>
        );
      }
      for (const [input, x, inner] of [
        [phone, 0, 390],
        [
          {
            ...phone,
            width: 844,
            height: 390,
            safeArea: edges(0, 59, 21, 59),
          },
          59,
          844 - 118,
        ],
      ] as const) {
        updateViewport(input);
        await mount(() => (
          <Screen safeAreaEdges={['top']} padding={0}>
            <view width={windowSize().width} height={200} />
            <Spacer />
            <TabBar />
          </Screen>
        ));
        const { width, height, safeArea } = input;
        // The colour from edge to edge, down to the window's bottom.
        v.expect([bar.lng.absX, bar.width]).toEqual([0, width]);
        v.expect(bar.lng.absY + bar.height).toBe(height);
        // The tabs above the home indicator, clear of the sides.
        v.expect([tabs.lng.absX, tabs.lng.absY]).toEqual([
          x,
          height - safeArea.bottom - 49,
        ]);
        v.expect(tabs.parent!.width).toBe(inner);
        dispose!();
        dispose = undefined;
      }
    },
  );
});

v.describe('platform margins and the TV overscan floor', () => {
  let dispose: (() => void) | undefined;
  v.afterEach(() => {
    dispose?.();
    dispose = undefined;
    setOverscan('auto');
    setCapabilities('web');
  });

  /** The world position of a Screen's first child, and the Screen's column. */
  const firstChild = async (
    padding?: number,
  ): Promise<{ at: [number, number]; column: lng.ElementNode }> => {
    let child!: lng.ElementNode;
    let column!: lng.ElementNode;
    dispose = renderer.render(() => (
      <Screen ref={column} padding={padding}>
        <view ref={child} width={10} height={10} />
      </Screen>
    ));
    await waitForUpdate();
    return { at: [child.lng.absX, child.lng.absY], column };
  };
  const tv: ViewportInput = {
    width: 1920,
    height: 1080,
    scale: 1,
    safeArea: zeroInsets,
    reducedMotion: false,
  };

  v.it(
    'a phone Screen pads by the platform margin left and right, and not at the top or bottom',
    async () => {
      setCapabilities('ios');
      updateViewport(phone);
      v.expect(layoutMargin()).toBe(16);
      const { at, column } = await firstChild();
      // UIKit's system minimum layout margins: 16 at compact width.
      v.expect(at).toEqual([16, 59]);
      v.expect(column.width).toBe(358);
      v.expect(column.height).toBe(844 - 59 - 34);
    },
  );

  v.it('the margin follows the window class and the platform', async () => {
    setCapabilities('android');
    updateViewport({ ...phone, width: 700 });
    // Material's medium window margin.
    v.expect((await firstChild()).at[0]).toBe(24);
    dispose!();
    setCapabilities('ios');
    v.expect(layoutMargin()).toBe(20);
    updateViewport(phone);
    setCapabilities('android');
    v.expect(layoutMargin()).toBe(16);
    for (const target of ['roku', 'android-tv', 'apple-tv', 'tizen'] as const) {
      setCapabilities(target);
      v.expect(layoutMargin(), target).toBe(0);
    }
  });

  v.it('an explicit padding applies to all four edges', async () => {
    setCapabilities('ios');
    updateViewport(phone);
    v.expect((await firstChild(8)).at).toEqual([8, 59 + 8]);
  });

  v.it(
    'a TV that measures nothing keeps content inside the 5% action-safe floor',
    async () => {
      updateViewport(tv);
      v.expect(insets('overscan')).toEqual(zeroInsets);
      // The target alone moves it: Roku publishes no viewport.
      setCapabilities('roku');
      v.expect(insets('overscan')).toEqual(edges(54, 96, 54, 96));
      v.expect(insets('safeArea')).toEqual(edges(54, 96, 54, 96));
      v.expect(viewport().safeArea).toEqual(edges(54, 96, 54, 96));
      v.expect((await firstChild()).at).toEqual([96, 54]);
      dispose!();
      // 5% of the window, whatever its size.
      updateViewport({ ...tv, width: 1280, height: 720 });
      v.expect(insets('overscan')).toEqual(edges(36, 64, 36, 64));
      // A measured margin larger than the floor wins, per edge.
      setCapabilities('android-tv');
      updateViewport({ ...tv, insets: { overscan: edges(0, 0, 80, 0) } });
      v.expect(insets('overscan')).toEqual(edges(54, 96, 80, 96));
      // Leaving TV drops the floor.
      setCapabilities('web');
      v.expect(insets('overscan')).toEqual(edges(0, 0, 80, 0));
    },
  );

  v.it('setOverscan sets the floor, and 0 turns it off', async () => {
    updateViewport(tv);
    setCapabilities('roku');
    setOverscan(0);
    v.expect(insets('safeArea')).toEqual(zeroInsets);
    v.expect((await firstChild()).at).toEqual([0, 0]);
    dispose!();
    setOverscan(0.1);
    v.expect(insets('overscan')).toEqual(edges(108, 192, 108, 192));
    setOverscan(edges(10, 20, 30, 40));
    v.expect(insets('overscan')).toEqual(edges(10, 20, 30, 40));
    // A floor is a TV's: a phone or a browser has no overscan.
    setCapabilities('web');
    v.expect(insets('overscan')).toEqual(zeroInsets);
    setOverscan('auto');
    setCapabilities('roku');
    v.expect(insets('overscan')).toEqual(edges(54, 96, 54, 96));
  });

  v.it('tvOS keeps the safe area it measures', async () => {
    setCapabilities('apple-tv');
    updateViewport({
      ...tv,
      safeArea: edges(60, 80, 60, 80),
      insets: { overscan: edges(60, 80, 60, 80) },
    });
    v.expect((await firstChild()).at).toEqual([80, 60]);
  });

  v.it('a floor change re-runs only the readers of the edges it moved', () => {
    updateViewport(tv);
    let size = 0;
    let bars = 0;
    const stop = createRoot((dispose) => {
      createEffect(() => {
        void windowSize();
        size++;
      });
      createEffect(() => {
        void insets('statusBars');
        bars++;
      });
      return dispose;
    });
    setCapabilities('roku');
    setOverscan(0.1);
    v.expect([size, bars]).toEqual([1, 1]);
    stop();
  });

  v.it(
    'an overscan larger than the window leaves an empty screen, never a negative or NaN one',
    async () => {
      updateViewport(tv);
      setCapabilities('roku');
      // Two edges meet in the middle: a fraction is at most 0.5.
      setOverscan(0.6);
      v.expect(insets('overscan')).toEqual(edges(540, 960, 540, 960));
      const { column } = await firstChild();
      v.expect([column.width, column.height]).toEqual([0, 0]);
      dispose!();
      // Exact insets wider than the window, and amounts that are not ones.
      setOverscan(edges(0, 5000, 0, 5000));
      v.expect((await firstChild()).column.width).toBe(0);
      dispose!();
      setOverscan(edges(Number.NaN, -5, Infinity, 10));
      v.expect(insets('overscan')).toEqual(edges(0, 0, 0, 10));
      setOverscan(Number.NaN);
      v.expect(insets('overscan')).toEqual(zeroInsets);
      setOverscan(-1);
      v.expect(insets('safeArea')).toEqual(zeroInsets);
    },
  );
});

function Probe(props: {
  onInsets?(value: Insets): void;
  onEnvironment?(value: () => Insets): void;
  onKeyboardHandled?(value: () => boolean): void;
  onRun?(): void;
}) {
  const environment = useInsets();
  props.onInsets?.(environment.safeArea());
  props.onEnvironment?.(environment.safeArea);
  props.onKeyboardHandled?.(environment.keyboardHandled);
  if (props.onRun) {
    createEffect(() => {
      void environment.safeArea();
      void environment.keyboardHandled();
      props.onRun!();
    });
  }
  return null;
}
