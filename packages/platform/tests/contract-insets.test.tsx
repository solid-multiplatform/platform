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
import { Screen } from '@solid-multiplatform/platform/app';
import { breakpoint } from '../src/sdk/responsive.js';
import type { Insets } from '../src/sdk/viewport.js';
import {
  setChromeInset,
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

  v.it('a reader of the breakpoint runs when the class changes, not the width', () => {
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
  });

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
      v.expect(keyboardAnimation()).toEqual({ duration: 250, easing: 'linear' });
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
      v.expect(keyboardAnimation()).toEqual({ duration: 150, easing: 'linear' });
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

  v.it('a SafeArea inside a Screen does not apply the edges again', async () => {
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
  });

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
        <Screen ref={column} padding={8} safeAreaEdges={['top', 'left', 'right']}>
          <Probe onInsets={(value) => (seen = value)} />
        </Screen>
      ));
      v.expect(seen).toEqual(edges(0, 0, 34, 0));
      // The column stops at the padding, not at the home indicator.
      v.expect([column.y, column.height]).toEqual([67, 844 - 67 - 8]);
      dispose!();

      // A design size halves the scene: what is left doubles in design units.
      updateViewport({ ...phone, width: 960, height: 540, safeArea: edges(0, 0, 20, 0) });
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
