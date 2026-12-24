// The iOS phone viewport binding: the safe area split into kinds (status
// bar, home indicator, sensor housing), and the keyboard from one
// UIKeyboardWillChangeFrameNotification with UIKit's duration and curve, its
// frame taken from the screen's coordinates.
//
// Before, the binding zeroed the bars and the cutout, dropped the keyboard's
// timing, converted its frame from the window (wrong once the window is not at
// the screen's origin: Split View, Slide Over, Stage Manager), and wrote the
// colour scheme from the host's root view, which is pinned dark: every
// light-mode app turned dark on the first layout or keyboard event.
//
// Runs after `pnpm build`, like the other tests in this directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  insets,
  keyboard,
  updateViewport,
} from '../../dist/src/sdk/viewport.js';
import {
  bindIOSInsets,
  iosSoftKeyboard,
  IOS_KEYBOARD_EASING,
} from '../../hosts/nativescript/ios-insets.mjs';

const zero = { top: 0, right: 0, bottom: 0, left: 0 };
const rect = (x, y, width, height) => ({
  origin: { x, y },
  size: { width, height },
});

/**
 * An iPhone window at (100, 50) on its screen, the root view filling it, and
 * the notification center, all faked as NativeScript presents UIKit.
 */
function iphone({ width = 390, height = 844, safe, statusBar = 54 }) {
  const observers = new Map();
  let token = 0;
  globalThis.UIKeyboardWillChangeFrameNotification = 'willChangeFrame';
  globalThis.UIAccessibilityReduceMotionStatusDidChangeNotification =
    'reduceMotion';
  globalThis.UIKeyboardFrameEndUserInfoKey = 'frameEnd';
  globalThis.UIKeyboardAnimationDurationUserInfoKey = 'duration';
  globalThis.UIKeyboardAnimationCurveUserInfoKey = 'curve';
  globalThis.UIAccessibilityIsReduceMotionEnabled = () => false;
  globalThis.NSOperationQueue = { mainQueue: {} };
  globalThis.NSNotificationCenter = {
    defaultCenter: {
      addObserverForNameObjectQueueUsingBlock(name, _object, _queue, block) {
        const id = ++token;
        observers.set(id, { name, block });
        return id;
      },
      removeObserver(id) {
        observers.delete(id);
      },
    },
  };
  const screenSpace = {};
  const origin = { x: 100, y: 50 };
  const window = {
    safeAreaLayoutGuide: { layoutFrame: rect(0, 0, width, height) },
    windowScene: {
      statusBarManager: { statusBarFrame: rect(0, 0, width, statusBar) },
      screen: { coordinateSpace: screenSpace },
    },
  };
  const view = {
    window,
    bounds: rect(0, 0, width, height),
    safeAreaInsets: safe,
    convertRectFromView: (r) => r,
    convertRectFromCoordinateSpace(r, space) {
      assert.equal(space, screenSpace, 'converted from the screen');
      return rect(
        r.origin.x - origin.x,
        r.origin.y - origin.y,
        r.size.width,
        r.size.height,
      );
    },
  };
  const root = {
    ios: view,
    getActualSize: () => ({
      width: view.bounds.size.width,
      height: view.bounds.size.height,
    }),
    on() {},
    off() {},
  };
  let onSafeArea;
  const published = [];
  return {
    view,
    window,
    observers,
    published,
    bind() {
      return bindIOSInsets(root, {
        scale: () => 3,
        publish(input) {
          published.push(input);
          updateViewport(input);
        },
        observe(_view, update) {
          onSafeArea = update;
          return () => {
            onSafeArea = undefined;
          };
        },
      });
    },
    safeAreaChanged: () => onSafeArea(),
    /** UIKit posts the keyboard's next frame, in screen coordinates. */
    keyboard(frame, seconds = 0.25, curve = 7) {
      const userInfo = new Map([
        ['frameEnd', { CGRectValue: frame }],
        ['duration', seconds],
        ['curve', curve],
      ]);
      for (const { name, block } of observers.values()) {
        if (name === 'willChangeFrame') {
          block({ userInfo: { objectForKey: (key) => userInfo.get(key) } });
        }
      }
    },
  };
}

test('a docked keyboard covers the view from its top, with UIKit timing', () => {
  const phone = iphone({ safe: { top: 59, right: 0, bottom: 34, left: 0 } });
  const binding = phone.bind();
  // One keyboard observer: it also announces the hiding.
  assert.deepEqual(
    [...phone.observers.values()].map(({ name }) => name).sort(),
    ['reduceMotion', 'willChangeFrame'],
  );
  // The screen is 894 high below a window at y 50; the keyboard's top is at
  // screen y 700, which is the view's 650.
  phone.keyboard(rect(100, 700, 390, 194));
  assert.equal(keyboard().height, 194);
  assert.equal(keyboard().animation.duration, 250);
  assert.equal(keyboard().animation.easing, IOS_KEYBOARD_EASING);
  assert.deepEqual(insets('ime'), { ...zero, bottom: 194 });

  // A public curve maps to its timing function.
  phone.keyboard(rect(100, 894, 390, 194), 0.3, 0);
  assert.equal(keyboard().height, 0);
  assert.equal(keyboard().animation.duration, 300);
  assert.equal(keyboard().animation.easing, 'ease-in-out');
  // NSNumber values that reach the script unconverted read the same.
  phone.keyboard(
    rect(100, 700, 390, 194),
    { doubleValue: 0.25 },
    { doubleValue: 2 },
  );
  assert.equal(keyboard().animation.duration, 250);
  assert.equal(keyboard().animation.easing, 'ease-out');
  binding.dispose();
  assert.equal(phone.observers.size, 0);
});

test('a floating or undocked keyboard covers nothing', () => {
  const phone = iphone({
    width: 820,
    height: 1180,
    safe: { top: 24, right: 0, bottom: 20, left: 0 },
    statusBar: 24,
  });
  const binding = phone.bind();
  phone.keyboard(rect(100, 50 + 1180 - 100 - 300, 820, 300));
  assert.equal(keyboard().height, 0);
  // Docked again.
  phone.keyboard(rect(100, 50 + 1180 - 300, 820, 300));
  assert.equal(keyboard().height, 300);
  phone.keyboard(rect(100, 50 + 1180, 820, 300));
  assert.equal(keyboard().height, 0);
  binding.dispose();
});

test('the safe area is split into the status bar, home indicator and housing', () => {
  const phone = iphone({ safe: { top: 59, right: 0, bottom: 34, left: 0 } });
  const binding = phone.bind();
  assert.deepEqual(insets('statusBars'), { ...zero, top: 54 });
  assert.deepEqual(insets('navigationBars'), { ...zero, bottom: 34 });
  assert.deepEqual(insets('displayCutout'), { ...zero, top: 5 });
  assert.deepEqual(insets('systemGestures'), { ...zero, top: 54, bottom: 34 });
  assert.deepEqual(insets('mandatorySystemGestures'), {
    ...zero,
    top: 54,
    bottom: 34,
  });
  assert.deepEqual(insets('tappableElement'), { ...zero, top: 54 });
  // The groups are what UIKit measured.
  assert.deepEqual(insets('safeArea'), {
    top: 59,
    right: 0,
    bottom: 34,
    left: 0,
  });
  assert.deepEqual(insets('systemBars'), { ...zero, top: 54, bottom: 34 });

  // Landscape: no status bar; the housing is on the sides.
  phone.view.bounds = rect(0, 0, 844, 390);
  phone.window.safeAreaLayoutGuide.layoutFrame = rect(0, 0, 844, 390);
  phone.view.safeAreaInsets = { top: 0, right: 59, bottom: 21, left: 59 };
  phone.window.windowScene.statusBarManager.statusBarFrame = rect(0, 0, 0, 0);
  phone.safeAreaChanged();
  assert.deepEqual(insets('displayCutout'), {
    top: 0,
    right: 59,
    bottom: 0,
    left: 59,
  });
  assert.deepEqual(insets('statusBars'), zero);
  assert.deepEqual(insets('navigationBars'), { ...zero, bottom: 21 });
  binding.dispose();
});

test('hiding the status bar is read on refresh, as no safe area changes', () => {
  const phone = iphone({ safe: { top: 59, right: 0, bottom: 34, left: 0 } });
  const binding = phone.bind();
  assert.equal(insets('statusBars').top, 54);
  phone.window.windowScene.statusBarManager.statusBarFrame = rect(0, 0, 0, 0);
  binding.refresh();
  assert.equal(insets('statusBars').top, 0);
  assert.equal(insets('displayCutout').top, 59);
  assert.equal(insets('safeArea').top, 59);
  binding.dispose();
});

test('the binding never reads a colour scheme', () => {
  // The scheme's one writer is the colorScheme service. The host pins its
  // root view dark for its native controls, so a trait read there says dark
  // whatever the system is.
  const phone = iphone({ safe: { top: 59, right: 0, bottom: 34, left: 0 } });
  let reads = 0;
  const traits = {
    get traitCollection() {
      reads++;
      return { userInterfaceStyle: 2 };
    },
  };
  Object.defineProperties(phone.view, Object.getOwnPropertyDescriptors(traits));
  Object.defineProperties(
    phone.window,
    Object.getOwnPropertyDescriptors(traits),
  );
  globalThis.UIScreen = { mainScreen: traits };
  const binding = phone.bind();
  phone.keyboard(rect(100, 700, 390, 194));
  phone.safeAreaChanged();
  binding.refresh();
  assert.equal(phone.published.length, 4);
  assert.equal(reads, 0);
  binding.dispose();
});

test('a hardware keyboard shortcut bar covers its own height, a zero frame nothing', () => {
  const phone = iphone({ safe: { top: 59, right: 0, bottom: 34, left: 0 } });
  const binding = phone.bind();
  // Only the 55 pt bar is on screen; the rest of the frame is below it.
  phone.keyboard(rect(100, 50 + 844 - 55, 390, 300));
  assert.equal(keyboard().height, 55);
  // UIKit posts CGRectZero for some undocked transitions.
  phone.keyboard(rect(0, 0, 0, 0));
  assert.equal(keyboard().height, 0);
  // No duration: the change is not animated.
  phone.keyboard(rect(100, 700, 390, 194), 0);
  assert.equal(keyboard().height, 194);
  assert.equal(keyboard().animation, undefined);
  binding.dispose();
});

test('a keyboard announced while the view has no window is ignored', () => {
  const phone = iphone({ safe: { top: 59, right: 0, bottom: 34, left: 0 } });
  const binding = phone.bind();
  phone.keyboard(rect(100, 700, 390, 194));
  const count = phone.published.length;
  const window = phone.view.window;
  phone.view.window = null;
  phone.keyboard(rect(100, 894, 390, 194));
  assert.equal(phone.published.length, count);
  assert.equal(keyboard().height, 194);
  phone.view.window = window;
  binding.dispose();
});

test('a view below the status bar has no status bar inset', () => {
  // An iPad window in Stage Manager, under the scene's status bar strip.
  const phone = iphone({
    width: 700,
    height: 600,
    safe: { top: 0, right: 0, bottom: 0, left: 0 },
    statusBar: 24,
  });
  const binding = phone.bind();
  assert.deepEqual(insets('statusBars'), zero);
  assert.deepEqual(insets('displayCutout'), zero);
  assert.deepEqual(insets('safeArea'), zero);
  binding.dispose();
});

test("dismissing the keyboard ends editing in the view's window", () => {
  const calls = [];
  const view = { window: { endEditing: (force) => calls.push(force) } };
  const port = iosSoftKeyboard(view);
  port.dismiss();
  assert.deepEqual(calls, [true]);
  // A view not in a window yet has nothing being edited.
  view.window = null;
  port.dismiss();
  assert.deepEqual(calls, [true]);
});
