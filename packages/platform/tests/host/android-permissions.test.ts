// `androidPermission(name)` from `@solid-multiplatform/platform/permissions/android`
// (hosts/android/permissions.mjs) is the Android provider's port
// (providers/android/permission.ts) behind the name-only signature. Before,
// it was a port of its own that reported `denied` for any permission asked
// for once, though Android would still show its prompt after a refusal it
// explains, and `prompt` for a permission the manifest does not declare.
import { afterEach, expect, test, vi } from 'vitest';
import { androidPermission } from '../../hosts/android/permissions.mjs';

const CAMERA = 'android.permission.CAMERA';
const MICROPHONE = 'android.permission.RECORD_AUDIO';

const device = vi.hoisted(() => {
  const state = {
    granted: false,
    /** Something else (a plugin) has the activity's one prompt open. */
    busy: false,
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
    // `Activity.requestPermissions`: one prompt at a time. A request made
    // while one is open is answered at once, with no results.
    requestPermissions(_names: unknown, requestCode: number) {
      const answered = (grantResults: number[]): void => {
        for (const handler of Array.from(
          handlers.get('activityRequestPermissions') ?? [],
        ))
          handler({ requestCode, grantResults });
      };
      if (state.busy) return answered([]);
      state.busy = true;
      state.prompts++;
      setTimeout(() => {
        state.busy = false;
        state.answer();
        answered([state.granted ? 0 : -1]);
      });
    },
  };
  const app = {
    foregroundActivity: activity,
    context: {
      getPackageName: () => 'app',
      getPackageManager: () => ({
        getPackageInfo: () => ({
          requestedPermissions: [CAMERA, MICROPHONE],
        }),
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
    busy: false,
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

test('ports for one permission share the open prompt', async () => {
  device.state.answer = () => {
    device.state.granted = true;
  };
  expect(
    await Promise.all([
      androidPermission(CAMERA).request(),
      androidPermission(CAMERA).request(),
    ]),
  ).toEqual(['granted', 'granted']);
  expect(device.state.prompts).toBe(1);
});

test('a permission asked for during another prompt gets its own afterwards', async () => {
  // The first is refused for good, the second allowed.
  device.state.answer = () => {
    device.state.granted = device.state.prompts === 2;
  };
  expect(
    await Promise.all([
      androidPermission(CAMERA).request(),
      androidPermission(MICROPHONE).request(),
    ]),
  ).toEqual(['denied', 'granted']);
  expect(device.state.prompts).toBe(2);
});

test('a request the system cancelled without asking is not a refusal', async () => {
  device.state.busy = true;
  const port = androidPermission(CAMERA);
  expect(await port.request()).toBe('prompt');
  expect(device.state.prompts).toBe(0);
  device.state.busy = false;
  device.state.answer = () => {
    device.state.granted = true;
  };
  expect(await port.request()).toBe('granted');
});
