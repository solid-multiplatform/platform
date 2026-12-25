// `androidPermission(name)` from `@solid-multiplatform/platform/permissions/android`
// (hosts/android/permissions.mjs) is the Android provider's port
// (providers/android/permission.ts) behind the name-only signature. Before,
// it was a port of its own that reported `denied` for any permission asked
// for once, though Android would still show its prompt after a refusal it
// explains, and `prompt` for a permission the manifest does not declare.
import { afterEach, expect, test, vi } from 'vitest';
import { androidPermission } from '../../hosts/android/permissions.mjs';

const CAMERA = 'android.permission.CAMERA';

const device = vi.hoisted(() => {
  const state = {
    granted: false,
    /** What `shouldShowRequestPermissionRationale` says. */
    rationale: false,
    prompts: 0,
    /** The user's answer to the prompt. */
    answer: (): void => {},
  };
  const handlers = new Map<string, Set<(data: unknown) => void>>();
  const flags = new Map<string, boolean>();
  const activity = {
    shouldShowRequestPermissionRationale: () => state.rationale,
    requestPermissions(_names: unknown, requestCode: number) {
      state.prompts++;
      state.answer();
      queueMicrotask(() => {
        for (const handler of Array.from(
          handlers.get('activityRequestPermissions') ?? [],
        ))
          handler({ requestCode });
      });
    },
  };
  const app = {
    foregroundActivity: activity,
    context: {
      getPackageName: () => 'app',
      getPackageManager: () => ({
        getPackageInfo: () => ({ requestedPermissions: [CAMERA] }),
      }),
      checkSelfPermission: () => (state.granted ? 0 : -1),
      getSharedPreferences: () => ({
        getBoolean: (key: string, fallback: boolean) =>
          flags.get(key) ?? fallback,
        edit() {
          const editor = {
            putBoolean(key: string, value: boolean) {
              flags.set(key, value);
              return editor;
            },
            apply() {},
          };
          return editor;
        },
      }),
    },
    on(event: string, handler: (data: unknown) => void) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(handler);
    },
    off(event: string, handler: (data: unknown) => void) {
      handlers.get(event)?.delete(handler);
    },
  };
  return { state, flags, app };
});

vi.mock('@nativescript/core', () => ({
  Application: { android: device.app },
}));

vi.stubGlobal('android', {
  content: { pm: { PackageManager: { GET_PERMISSIONS: 4096 } } },
});
vi.stubGlobal('java', { lang: { String } });
// The runtime's Java array constructor.
(Array as unknown as { create: unknown }).create = (
  _type: unknown,
  length: number,
) => new Array(length);

afterEach(() => {
  Object.assign(device.state, {
    granted: false,
    rationale: false,
    prompts: 0,
    answer: () => {},
  });
  device.flags.clear();
});

test('a refusal the system would explain is still prompt, not denied', async () => {
  const port = androidPermission(CAMERA);
  expect(await port.query()).toBe('prompt');
  device.state.answer = () => {
    device.state.rationale = true;
  };
  expect(await port.request()).toBe('prompt');
  expect(await port.query()).toBe('prompt');
  expect(device.state.prompts).toBe(1);
  // Refused again, and the system will not ask any more.
  device.state.answer = () => {
    device.state.rationale = false;
  };
  expect(await port.request()).toBe('denied');
  expect(await port.request()).toBe('denied');
  expect(device.state.prompts).toBe(2);
});

test('granted needs no prompt', async () => {
  device.state.granted = true;
  const port = androidPermission(CAMERA);
  expect(await port.query()).toBe('granted');
  expect(await port.request()).toBe('granted');
  expect(device.state.prompts).toBe(0);
});

test('a permission the manifest does not declare is unavailable', async () => {
  const port = androidPermission('android.permission.READ_CONTACTS');
  expect(await port.query()).toBe('unavailable');
  expect(await port.request()).toBe('unavailable');
  expect(device.state.prompts).toBe(0);
});
