// The Android phone host's Back: an androidx `OnBackPressedCallback` that is
// enabled only while the scene wants Back, so that at the root the system
// handles the press itself (with predictive back, it goes home with its own
// preview). Android and NativeScript are fakes here; the emulator run is
// tests/native-device/android-probe.mjs.
import { afterEach, expect, test, vi } from 'vitest';
import { createBackDispatcher } from '../../src/sdk/shortcuts.js';

type Callback = {
  enabled: boolean;
  removed: boolean;
  dispatcher?: { handle(): boolean };
  handleOnBackPressed(): void;
  setEnabled(enabled: boolean): void;
  remove(): void;
};

const added: { owner: unknown; callback: Callback }[] = [];
const activity = {
  getOnBackPressedDispatcher: () => ({
    addCallback: (owner: unknown, callback: Callback) =>
      added.push({ owner, callback }),
  }),
};
const lifecycle: Record<string, (activity: object) => void>[] = [];
let sdk = 36;

// What the host reads of NativeScript's `Application.android`.
const app = {
  foregroundActivity: activity,
  getNativeApplication: () => ({
    registerActivityLifecycleCallbacks: (callbacks: never) =>
      lifecycle.push(callbacks),
  }),
} as never;

// NativeScript's `extend`: a Java subclass whose methods are the given ones.
vi.stubGlobal('androidx', {
  activity: {
    OnBackPressedCallback: {
      extend: (methods: object) =>
        class {
          enabled: boolean;
          removed = false;
          constructor(enabled: boolean) {
            this.enabled = enabled;
            Object.assign(this, methods);
          }
          setEnabled(enabled: boolean) {
            this.enabled = enabled;
          }
          remove() {
            this.removed = true;
          }
        },
    },
  },
});
vi.stubGlobal('android', {
  os: {
    Build: {
      VERSION: {
        get SDK_INT() {
          return sdk;
        },
      },
    },
  },
  app: {
    Application: {
      ActivityLifecycleCallbacks: class {
        constructor(methods: object) {
          Object.assign(this, methods);
        }
      },
    },
  },
});

const { bindAndroidBack, keepNativeScriptBackCallbackOff } =
  await import('../../hosts/nativescript/back.android.ts');

afterEach(() => {
  added.length = 0;
  lifecycle.length = 0;
});

test('the callback is enabled only while the scene wants Back', () => {
  const exit = vi.fn();
  const back = createBackDispatcher({ onExit: exit });
  const stop = bindAndroidBack(app, back);
  expect(added).toHaveLength(1);
  const { owner, callback } = added[0]!;
  // Tied to the activity's lifecycle, as androidx expects.
  expect(owner).toBe(activity);
  // At the root nothing wants Back: the system handles it.
  expect(callback.enabled).toBe(false);

  let depth = 1;
  const remove = back.onBack(
    () => {
      depth--;
      return true;
    },
    () => depth > 0,
  );
  expect(callback.enabled).toBe(true);
  // The system delivers the press to the enabled callback.
  callback.handleOnBackPressed();
  expect(depth).toBe(0);
  expect(exit).not.toHaveBeenCalled();

  remove();
  expect(callback.enabled).toBe(false);

  const removeHandler = back.push(() => true);
  expect(callback.enabled).toBe(true);
  removeHandler();
  expect(callback.enabled).toBe(false);

  stop();
  expect(callback.removed).toBe(true);
  // Nothing follows the dispatcher after unbinding.
  back.push(() => true);
  expect(callback.enabled).toBe(false);
});

test('NativeScript adds no callback of its own from API 33', () => {
  sdk = 36;
  keepNativeScriptBackCallbackOff(app);
  expect(lifecycle).toHaveLength(1);
  // NativeScript's onCreate skips its callback when this flag is set; it has
  // to be set before onCreate, which is when onActivityPreCreated runs.
  const created = {} as { _onBackPressed?: boolean };
  lifecycle[0]!.onActivityPreCreated!(created);
  expect(created._onBackPressed).toBe(true);

  // Below 33 it adds none, and nothing is registered.
  lifecycle.length = 0;
  sdk = 30;
  keepNativeScriptBackCallbackOff(app);
  expect(lifecycle).toHaveLength(0);
});
