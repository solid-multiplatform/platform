// The Android service probe's app: one step per service, run by a deep link
//
//   solidprobe://run/<step>?id=<result id>&<argument>=<value>
//
// and answered with a JSON file, files/probe/<id>.json, that the driver
// (../android-probe.mjs) reads with `run-as`. Steps go through the SDK
// functions an app would call, so each one exercises the registry, the lazy
// manifest and the provider behind it.
import { mountMobileScene } from './mobile-scene';
import { Application, File, knownFolders } from '@nativescript/core';
import { createSignal, onCleanup, Show } from 'solid-js';
import {
  Config,
  createRenderer,
  type BackDispatcher,
  displayInfo,
  displayRefreshRate,
  type ElementNode,
  loadFonts,
  rootNode,
} from '@solid-multiplatform/platform';
import {
  HostScope,
  Screen,
  Spacer,
  Text,
  TextField,
} from '@solid-multiplatform/platform/app';
import { appEntry } from '@solid-multiplatform/platform/app/entry';
import type { EditorHost } from '@solid-multiplatform/platform/editor';
import {
  createScenePointer,
  type PointerSource,
} from '@solid-multiplatform/platform/input';
import { dismissKeyboard } from '@solid-multiplatform/platform/keyboard';
import {
  createAudioPlayer,
  type AudioPlayer,
} from '@solid-multiplatform/platform/audio';
import { authenticate } from '@solid-multiplatform/platform/biometrics';
import { getCalendarEvents } from '@solid-multiplatform/platform/calendar';
import { capturePhoto } from '@solid-multiplatform/platform/capture';
import { getContacts } from '@solid-multiplatform/platform/contacts';
import * as device from '@solid-multiplatform/platform/device';
import {
  downloadText,
  downloadUrl,
} from '@solid-multiplatform/platform/download';
import { mediaCapabilities } from '@solid-multiplatform/platform/drm';
import * as files from '@solid-multiplatform/platform/files';
import {
  getCurrentPosition,
  watchPosition,
} from '@solid-multiplatform/platform/geolocation';
import { openDirections, openMap } from '@solid-multiplatform/platform/maps';
import {
  configureMediaSession,
  enterFullscreen,
  exitFullscreen,
} from '@solid-multiplatform/platform/media';
import {
  locale as sceneLocale,
  useBoldText,
  useHighContrast,
  useTextScale,
} from '@solid-multiplatform/platform/i18n';
import { request } from '@solid-multiplatform/platform/network';
import { createPermissions } from '@solid-multiplatform/platform/permissions';
import {
  bindPreferences,
  wantsReducedMotion,
} from '@solid-multiplatform/platform/preferences';
import { Announcer, SafeArea } from '@solid-multiplatform/platform/primitives';
import {
  sensorAvailable,
  watchSensor,
  type SensorType,
} from '@solid-multiplatform/platform/sensors';
import {
  connectionQuality,
  installedServices,
  installServices,
  loadService,
  peekService,
  serviceAvailable,
  type ServiceName,
} from '@solid-multiplatform/platform/services';
import {
  ANDROID_PREVIEW_SERVICES,
  ANDROID_TV_PREVIEW_SERVICES,
  androidPermissions,
  androidServices,
  detectAndroidFeatures,
} from '@solid-multiplatform/platform/services/android';
import { createShortcuts } from '@solid-multiplatform/platform/shortcuts';
import {
  bindColorScheme,
  useColorScheme,
} from '@solid-multiplatform/platform/theme';
import {
  keyboard,
  viewport,
  windowSize,
} from '@solid-multiplatform/platform/viewport';
import { getDefaultPlatform } from '@solid-multiplatform/renderer/platform';

declare const android: any;
declare const java: any;

type Args = Record<string, string>;
type Step = (args: Args, id: string) => unknown;
/** Returned by a step that keeps writing its own result file. */
const RECORDING = Symbol('recording');

const directory = knownFolders.documents().path + '/probe';
new java.io.File(directory).mkdirs();
const write = (id: string, result: unknown): void =>
  File.fromPath(`${directory}/${id}.json`).writeTextSync(
    JSON.stringify(result),
  );
const describe = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/** A subscription's events, rewritten to its result file as they arrive. */
function recorder(id: string, initial: Record<string, unknown> = {}) {
  const events: unknown[] = [];
  const flush = () => write(id, { ok: true, value: { ...initial, events } });
  flush();
  return (event: unknown) => {
    events.push(event);
    flush();
  };
}

const subscriptions = new Map<string, () => void>();
const stop = (name: string): boolean => {
  const dispose = subscriptions.get(name);
  subscriptions.delete(name);
  dispose?.();
  return dispose !== undefined;
};

/** The longest gap between frames while `work` runs: main-thread stalls. */
async function frameGaps<T>(work: () => Promise<T>) {
  const choreographer = android.view.Choreographer.getInstance();
  let last = 0;
  let worst = 0;
  let frames = 0;
  let running = true;
  const callback = new android.view.Choreographer.FrameCallback({
    doFrame(nanos: number) {
      if (last) worst = Math.max(worst, (nanos - last) / 1e6);
      last = nanos;
      frames++;
      if (running) choreographer.postFrameCallback(callback);
    },
  });
  choreographer.postFrameCallback(callback);
  const started = Date.now();
  try {
    return { value: await work(), ms: Date.now() - started, frames, worst };
  } finally {
    running = false;
  }
}

/** Two seconds of a 440 Hz tone as a WAV file. */
function tone(): Uint8Array {
  const rate = 8000;
  const samples = rate * 2;
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++)
      view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++)
    view.setInt16(
      44 + i * 2,
      Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000),
      true,
    );
  return bytes;
}

let sceneMounts = 0;
/** Idle events of every scene this process mounted, for the idle markers. */
let sceneIdles = 0;

/** The keyboard-field scene's band around its field (../android-viewport.mjs). */
const FIELD_BAND = 0xd0307cff;

/** A node's box in scene units: the probe's scenes neither scale nor rotate. */
function boxOf(node: ElementNode) {
  let x = 0;
  let y = 0;
  for (let at: ElementNode | undefined = node; at; at = at.parent) {
    x += at.x || 0;
    y += at.y || 0;
  }
  return { x, y, width: node.width, height: node.height };
}

/**
 * A form as an app writes it: a `Screen` whose one field, in a coloured
 * band, sits at the bottom, under where the keyboard rises. The field opens
 * the host's editor through the app context, and the scene takes taps
 * while this is mounted, as `startApp` wires them.
 */
function KeyboardField(props: {
  host: { target?: string; keys?: EventTarget; text?: EditorHost };
  input?: PointerSource;
  band: (node: ElementNode) => void;
  field: (node: ElementNode) => void;
}) {
  if (props.input) {
    const pointer = createScenePointer(rootNode, {}, props.host.keys as any);
    const disconnect = props.input.connect(pointer);
    onCleanup(() => {
      disconnect();
      pointer.dispose();
    });
  }
  const entry = appEntry(
    () => (
      <Screen>
        <Text>Keyboard field</Text>
        <Spacer />
        <view ref={props.band} width={320} height={112} color={FIELD_BAND}>
          <view x={8} y={8} width={304} height={96}>
            <TextField
              ref={props.field}
              width={304}
              height={96}
              label="Last field"
            />
          </view>
        </view>
      </Screen>
    ),
    {},
  );
  return (
    <HostScope.Provider
      value={{ target: props.host.target as any, text: props.host.text }}
    >
      {entry.root()}
    </HostScope.Provider>
  );
}

export function mount(
  _plugins: unknown,
  fontRoot?: string,
  _input?: unknown,
  host?: {
    target?: string;
    keys?: EventTarget;
    back?: BackDispatcher;
    text?: EditorHost;
  },
) {
  if (
    host?.target === 'android' &&
    Application.android.startActivity
      ?.getIntent()
      .getBooleanExtra('solidLayoutProbe', false)
  )
    return mountMobileScene(fontRoot, host);
  const form = host?.target === 'android-tv' ? 'tv' : 'phone';
  const mount = ++sceneMounts;
  const app = Application.android as any;

  // What the host installed by itself, before the probe adds its own layer.
  const hostServices = installedServices();
  const started = Date.now();
  const features = detectAndroidFeatures(app);
  const detectMs = Date.now() - started;
  const removeServices = installServices(
    androidServices({
      form,
      app,
      features,
      namespace: 'probe',
      jobs: {
        // An hour away: the driver forces it with `cmd jobscheduler run`.
        probe: {
          className: 'dev.solidprobe.ProbeJobService',
          id: 7001,
          delayMs: 3600000,
        },
      },
      keyTarget: host?.keys,
      preview: true,
    }),
  );
  const permissions = createPermissions(androidPermissions(app));
  let player: AudioPlayer | undefined;
  let restoreBars: (() => void) | undefined;
  let field: any;
  let stopSession: (() => void) | undefined;
  // The keyboard-field scene, shown in place of the probe's own.
  const [fieldScene, setFieldScene] = createSignal(false);
  let fieldBand: ElementNode | undefined;
  let fieldBox: ElementNode | undefined;

  const steps: Record<string, Step> = {
    boot: () => ({
      form,
      hostServices,
      services: installedServices(),
      // Everything else is offered by default, and `verify` must pass it.
      preview: [
        ...ANDROID_PREVIEW_SERVICES,
        ...(form === 'tv' ? ANDROID_TV_PREVIEW_SERVICES : []),
      ],
      features,
      detectMs,
      keyboardEvent: typeof (globalThis as any).KeyboardEvent,
      fetch: typeof globalThis.fetch,
      sdk: android.os.Build.VERSION.SDK_INT,
    }),
    available: (args) =>
      Object.fromEntries(
        args
          .names!.split(',')
          .map((name) => [name, serviceAvailable(name as ServiceName)]),
      ),

    clipboard: async (args) => {
      await device.writeClipboard(args.text!);
      return device.readClipboard();
    },
    'clipboard-read': () => device.readClipboard(),
    share: (args) =>
      device.share({ title: 'Probe', text: args.text, url: args.url }),
    'share-file': async () => {
      await files.writeFileText('share/probe.txt', 'shared by the probe');
      const port = (await loadService('share')) as any;
      return port.share({ title: 'Probe file', files: ['share/probe.txt'] });
    },
    haptics: async (args) => {
      if (args.ms) await device.vibrate(Number(args.ms));
      else if (args.effect === 'selection') await device.selectionFeedback();
      else if (args.effect)
        await device.notificationFeedback(
          args.effect as device.HapticNotification,
        );
      else await device.impact('heavy');
      return 'done';
    },
    deviceInfo: () => device.deviceInfo(),
    battery: () => device.batteryState(),
    memory: () => device.deviceMemory(),
    'memory-pressure-subscribe': (_args, id) => {
      const record = recorder(id);
      subscriptions.set('memory-pressure', device.onMemoryPressure(record));
      return RECORDING;
    },
    display: () => ({ ...displayInfo(), current: displayRefreshRate() }),
    // The keyboard with the host's animation of its last change.
    viewport: () => ({ ...viewport(), keyboard: keyboard() }),
    activityState: () => {
      const activity = app.foregroundActivity ?? app.startActivity;
      const config = activity.getResources().getConfiguration();
      return {
        mount,
        locale: config.getLocales().get(0).toLanguageTag(),
        fontScale: config.fontScale,
        density: config.densityDpi,
        // What the scene has of them: the host updates both in place.
        textScale: useTextScale(),
        sceneLocale: sceneLocale(),
      };
    },
    // The software keyboard, raised by a native text field of the probe's
    // own: what the host reports for it is the subject, not the field.
    keyboard: (args) => {
      const activity = app.foregroundActivity ?? app.startActivity;
      const keyboard = activity.getSystemService(
        android.content.Context.INPUT_METHOD_SERVICE,
      );
      if (args.show === '1') {
        field ??= new android.widget.EditText(activity);
        if (!field.getParent())
          activity.addContentView(
            field,
            new android.view.ViewGroup.LayoutParams(1, 1),
          );
        // Once the field is attached and laid out: asked earlier, the
        // system has no focused editor to serve yet and does nothing.
        field.post(
          new java.lang.Runnable({
            run() {
              field.requestFocus();
              keyboard.showSoftInput(field, 0);
            },
          }),
        );
        return true;
      }
      if (!field) return false;
      keyboard.hideSoftInputFromWindow(field.getWindowToken(), 0);
      field.getParent()?.removeView(field);
      return true;
    },
    // A Screen with a field at the bottom in place of the probe's scene
    // (show=1), or the probe's scene back (show=0). Returns where the layout
    // put the field and its band, in scene units, before any keyboard.
    keyboardField: async (args) => {
      fieldBand = fieldBox = undefined;
      setFieldScene(args.show === '1');
      if (args.show !== '1') return false;
      let last = '';
      for (let n = 0; n < 100; n++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (!fieldBand || !fieldBox || !(fieldBand.y > 0)) continue;
        const now = JSON.stringify([boxOf(fieldBand), boxOf(fieldBox)]);
        if (now === last)
          return {
            scale: windowSize().scale,
            band: boxOf(fieldBand),
            field: boxOf(fieldBox),
          };
        last = now;
      }
      throw new Error('the keyboard-field scene was not laid out');
    },
    dismissKeyboard: () => {
      dismissKeyboard();
      return true;
    },
    // A rect in scene units left to the app's own swipes (none without
    // `x`); returns the scene's pixels per unit.
    systemGestures: async (args) => {
      const port = await loadService('systemGestures');
      port.exclude(
        args.x === undefined
          ? []
          : [
              {
                x: Number(args.x),
                y: Number(args.y),
                width: Number(args.width),
                height: Number(args.height),
              },
            ],
      );
      return windowSize().scale;
    },
    keepAwake: async (args) => {
      await device.keepAwake(args.on === '1');
      return args.on === '1';
    },
    orientation: async (args) => {
      await device.lockOrientation(args.lock as device.OrientationLock);
      return args.lock;
    },
    systemBars: (args) => {
      restoreBars?.();
      restoreBars = undefined;
      if (args.restore === '1') return args;
      const bar = (content?: string, hidden?: string) => ({
        ...(content ? { content: content as device.SystemBarContent } : {}),
        ...(hidden ? { hidden: hidden === '1' } : {}),
      });
      restoreBars = device.applySystemBarStyle({
        statusBar: bar(args.status, args.statusHidden),
        navigationBar: bar(args.navigation, args.navigationHidden),
      });
      return args;
    },
    openExternal: async (args) => {
      await device.openExternal(args.url!);
      return args.url;
    },

    settings: async (args) => {
      const store = await loadService('settings');
      if (args.set !== undefined) await store.set(args.key!, args.set);
      if (args.remove === '1') await store.remove(args.key!);
      return store.get(args.key!);
    },
    secure: async (args) => {
      const store = await loadService('secureStorage');
      if (args.set !== undefined) await store.set(args.key!, args.set);
      if (args.remove === '1') await store.remove(args.key!);
      return store.get(args.key!);
    },
    lifecycle: async () => (await loadService('lifecycle')).active(),
    'lifecycle-subscribe': async (_args, id) => {
      const port = await loadService('lifecycle');
      const record = recorder(id, { active: port.active() });
      subscriptions.set('lifecycle', port.subscribe(record));
      return RECORDING;
    },
    connectivity: async () => (await loadService('connectivity')).online(),
    // The connectivity service is synchronous: the first read answers.
    'connection-quality': () => connectionQuality() ?? null,
    'connectivity-subscribe': async (_args, id) => {
      const port = await loadService('connectivity');
      const record = recorder(id, { online: port.online() });
      subscriptions.set('connectivity', port.subscribe(record));
      return RECORDING;
    },
    unsubscribe: (args) => stop(args.name!),
    notify: async (args) => {
      const port = await loadService('notifications');
      await port.show({
        id: args.tag,
        title: args.title ?? 'Probe notification',
        body: args.body ?? 'from the Android probe',
        data: { probe: 'yes' },
      });
      return port.permission();
    },
    'notification-permission': async () =>
      (await loadService('notifications')).permission(),
    'notification-request': async () =>
      (await loadService('notifications')).request(),
    permission: (args) => permissions.query(args.name!),
    'permission-request': (args) => permissions.request(args.name!),
    job: async () => {
      await (await loadService('jobs')).schedule('probe');
      return 'scheduled';
    },
    locale: () => peekService('locale')?.current(),
    colorScheme: () => peekService('colorScheme')?.current(),
    // What the service reads now, and what its binding has applied: the
    // second follows the system only through the provider's listeners.
    preferences: () => ({
      mount,
      service: peekService('preferences')!.get(),
      applied: {
        textScale: useTextScale(),
        boldText: useBoldText(),
        highContrast: useHighContrast(),
        reducedMotion: wantsReducedMotion(),
      },
    }),
    // Through the announcer, as an app speaks; whether a screen reader is on.
    announce: async (args) => {
      Announcer.setupTimers();
      // Functions: strings next to each other are said as one phrase.
      await Announcer.speak(args.text!.split('|').map((phrase) => () => phrase))
        .series;
      return { active: peekService('speech')!.active!() };
    },
    'colorScheme-subscribe': (_args, id) => {
      const record = recorder(id, {
        current: peekService('colorScheme')?.current(),
      });
      const unbind = bindColorScheme();
      const unsubscribe = peekService('colorScheme')!.subscribe((scheme) =>
        record({ scheme, signal: useColorScheme() }),
      );
      subscriptions.set('colorScheme', () => {
        unbind();
        unsubscribe();
      });
      return RECORDING;
    },
    keys: (_args, id) => {
      const target = peekService('keyEvents')!.target();
      const record = recorder(id);
      const listener = (event: any) =>
        record({ type: event.type, key: event.key, repeat: event.repeat });
      target.addEventListener('keydown', listener);
      target.addEventListener('keyup', listener);
      const layer = createShortcuts([
        {
          combo: 'ArrowDown',
          handler: () => record({ shortcut: 'ArrowDown' }),
        },
      ]);
      subscriptions.set('keys', () => {
        target.removeEventListener('keydown', listener);
        target.removeEventListener('keyup', listener);
        layer.dispose();
      });
      return RECORDING;
    },

    biometrics: (args) =>
      authenticate({
        reason: 'Probe sign-in',
        fallbackTitle: args.fallback === '1' ? 'Use PIN' : undefined,
      }),
    camera: () => capturePhoto(),
    fs: async () => {
      const directories = files.fileDirectories();
      await files.writeFileText('probe-fs/a.txt', 'héllo ✓');
      const bytes = new Uint8Array(70000);
      for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7) % 251;
      // A view over part of a buffer must be written as only that part.
      await files.writeFileBytes(
        directories.cache + '/probe-fs/b.bin',
        bytes.subarray(1000, 66000),
      );
      const back = await files.readFileBytes(
        directories.cache + '/probe-fs/b.bin',
      );
      const refused: Record<string, string> = {};
      for (const path of [
        '../outside.txt',
        'probe-fs/../../shared_prefs/x.xml',
        '/data/local/tmp/x',
        'file:///sdcard/x',
        directories.documents + '/../databases/x',
      ]) {
        try {
          await files.readFileText(path);
          refused[path] = 'READ';
        } catch (error) {
          refused[path] = describe(error);
        }
      }
      const listed = await files.listFiles('probe-fs');
      await files.removeFile('probe-fs/a.txt');
      return {
        directories,
        text: await files
          .readFileText('probe-fs/a.txt')
          .catch(() => 'gone after remove'),
        bytesMatch:
          back.length === 65000 &&
          back.every((value, i) => value === ((i + 1000) * 7) % 251),
        listed,
        existsAfterRemove: await files.fileExists('probe-fs/a.txt'),
        refused,
      };
    },
    'fs-read': (args) => files.readFileText(args.path!),
    // Not a service: what the runtime's own `fetch` does, for the `request`
    // provider Android does not have yet.
    fetch: async (args) => {
      const started = Date.now();
      const response = await Promise.race([
        globalThis.fetch(args.url!),
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error('no answer in 8 s')), 8000),
        ),
      ]);
      return {
        status: response.status,
        text: (await response.text()).slice(0, 80),
        ms: Date.now() - started,
      };
    },
    pick: async (args) => {
      const picked = await files.pickFiles({
        accept: args.accept,
        multiple: args.multiple === '1',
      });
      return Promise.all(
        picked.map(async (file) => ({
          name: file.name,
          type: file.type,
          size: file.size,
          text: (await file.text()).slice(0, 80),
          bytes: (await file.bytes()).length,
        })),
      );
    },
    download: async (args) => {
      await downloadText(args.text ?? 'probe download', args.name!);
      return args.name;
    },
    'download-url': (args) => {
      downloadUrl(args.url!, args.name);
      return args.name;
    },
    // A request through the service: its answer or its failure, how long it
    // took (after the abort, with `abortMs`), and the HTTP cache's hits.
    // `read` reads the body as `text` (the default), `json` or `bytes` (its
    // length and a checksum); `redirect` is the request's redirect mode.
    request: async (args) => {
      const controller = new AbortController();
      const started = Date.now();
      let abortedAt: number | undefined;
      const timer =
        args.abortMs === undefined
          ? undefined
          : setTimeout(() => {
              abortedAt = Date.now();
              controller.abort();
            }, Number(args.abortMs));
      try {
        const response = await request(args.url!, {
          signal: controller.signal,
          ...(args.timeoutMs === undefined
            ? {}
            : { timeoutMs: Number(args.timeoutMs) }),
          ...(args.redirect === undefined
            ? {}
            : { redirect: args.redirect as RequestRedirect }),
        });
        let body: unknown;
        if (args.read === 'json') body = await response.json();
        else if (args.read === 'bytes') {
          const bytes = new Uint8Array(await response.arrayBuffer());
          let sum = 0;
          for (const [i, byte] of bytes.entries())
            sum = (sum + byte * (i + 1)) % 65521;
          body = { length: bytes.length, sum };
        } else body = await response.text();
        return {
          status: response.status,
          body,
          url: response.url,
          redirected: response.redirected,
          location: response.headers.get('location'),
          source: response.headers.get('x-android-response-source'),
          ms: Date.now() - started,
          hits: android.net.http.HttpResponseCache.getInstalled()?.getHitCount(),
        };
      } catch (error) {
        return {
          name: (error as Error).name,
          message: (error as Error).message,
          ms: Date.now() - started,
          sinceAbort: abortedAt === undefined ? null : Date.now() - abortedAt,
        };
      } finally {
        clearTimeout(timer);
      }
    },
    // The renderer's own load of an image or data URL (AndroidPlatform).
    'platform-fetch': async (args) => {
      const Platform = getDefaultPlatform()!;
      const bytes = (await new Platform().fetch(
        args.url!,
        'arraybuffer',
      )) as ArrayBuffer;
      return {
        bytes: bytes.byteLength,
        hits: android.net.http.HttpResponseCache.getInstalled()?.getHitCount(),
      };
    },
    geo: (args) =>
      getCurrentPosition({
        enableHighAccuracy: true,
        timeout: Number(args.timeout ?? 20000),
      }),
    'geo-watch': (_args, id) => {
      const record = recorder(id);
      subscriptions.set(
        'geo',
        watchPosition({ enableHighAccuracy: true }, record),
      );
      return RECORDING;
    },
    sensors: () =>
      Object.fromEntries(
        (
          [
            'accelerometer',
            'gyroscope',
            'magnetometer',
            'barometer',
            'light',
            'proximity',
            'step-counter',
          ] as SensorType[]
        ).map((type) => [type, sensorAvailable(type)]),
      ),
    'sensor-watch': (args, id) => {
      let count = 0;
      let latest: unknown;
      const flush = () => write(id, { ok: true, value: { count, latest } });
      flush();
      subscriptions.set(
        'sensor',
        watchSensor(args.type as SensorType, (reading) => {
          latest = reading;
          // Not every reading: the file write would dominate the measurement.
          if (count++ % 10 === 0) flush();
        }),
      );
      return RECORDING;
    },
    maps: async (args) => {
      if (args.to)
        await openDirections({
          destination: args.to,
          mode: args.mode as never,
        });
      else
        await openMap({
          center: { latitude: 52.37, longitude: 4.9 },
          markers: [{ latitude: 52.37, longitude: 4.9, title: 'Probe' }],
          zoom: 12,
        });
      return 'opened';
    },
    contacts: async (args) => {
      const measured = await frameGaps(() =>
        getContacts({
          search: args.search,
          limit: args.limit ? Number(args.limit) : undefined,
          ...(args.after ? { after: args.after } : {}),
        } as never),
      );
      return {
        count: measured.value.length,
        ms: measured.ms,
        frames: measured.frames,
        worstFrameGapMs: Math.round(measured.worst * 10) / 10,
        first: measured.value.slice(0, 2),
        last: measured.value[measured.value.length - 1]?.id,
      };
    },
    'contacts-seed': (args) => {
      // Test data only: the provider under test never writes contacts.
      const resolver = app.context.getContentResolver();
      const Contract = android.provider.ContactsContract;
      const Operation = android.content.ContentProviderOperation;
      const start = Number(args.from ?? 0);
      const total = start + Number(args.count ?? 300);
      for (let from = start; from < total; from += 50) {
        const batch = new java.util.ArrayList();
        for (let i = from; i < Math.min(total, from + 50); i++) {
          const raw = batch.size();
          batch.add(
            Operation.newInsert(Contract.RawContacts.CONTENT_URI)
              .withValue('account_type', null)
              .withValue('account_name', null)
              .build(),
          );
          const data = (mimetype: string, values: Record<string, string>) => {
            const insert = Operation.newInsert(Contract.Data.CONTENT_URI)
              .withValueBackReference('raw_contact_id', raw)
              .withValue('mimetype', mimetype);
            for (const [name, value] of Object.entries(values))
              insert.withValue(name, value);
            batch.add(insert.build());
          };
          data('vnd.android.cursor.item/name', {
            data1: `Seed Person${i}`,
            data2: 'Seed',
            data3: `Person${i}`,
          });
          data('vnd.android.cursor.item/phone_v2', {
            data1: `+3120555${String(i).padStart(4, '0')}`,
            data2: '2',
          });
          data('vnd.android.cursor.item/email_v2', {
            data1: `seed${i}@example.test`,
            data2: '2',
          });
        }
        resolver.applyBatch(Contract.AUTHORITY, batch);
      }
      // Seeding leaves thousands of dead wrappers of Java objects behind.
      // Left to the collector, they stopped the main thread in the middle of
      // the read the check measures: a worst frame gap of 100 to 150 ms in 6
      // of 7 runs on a loaded API 36 phone emulator, at most 50 ms in 12 of
      // 12 after this collection. It is the test's own garbage, so it goes
      // here, not into the provider's frame gaps. NativeScript exposes gc()
      // by default (`--expose_gc`).
      const collect = (globalThis as { gc?: () => void }).gc;
      if (typeof collect !== 'function')
        throw new Error('gc() is not exposed: the seeding garbage stays');
      collect();
      return total;
    },
    calendar: async (args) => {
      const measured = await frameGaps(() =>
        getCalendarEvents({
          start: Number(args.start),
          end: Number(args.end),
          limit: args.limit ? Number(args.limit) : undefined,
        }),
      );
      return {
        events: measured.value,
        ms: measured.ms,
        worstFrameGapMs: Math.round(measured.worst * 10) / 10,
      };
    },
    'audio-play': async () => {
      const directories = files.fileDirectories();
      const path = directories.cache + '/probe-tone.wav';
      await files.writeFileBytes(path, tone());
      player ??= createAudioPlayer();
      await player.play(
        { id: 'tone', url: 'file://' + path, title: 'Probe tone' },
        { volume: 0.2 },
      );
      return { playing: player.playing(), track: player.track()?.id };
    },
    'audio-pause': async () => {
      await player?.pause();
      return { playing: player?.playing() };
    },
    'audio-stop': async () => {
      await player?.stop();
      return { playing: player?.playing() };
    },
    'media-session': (_args, id) => {
      const record = recorder(id);
      stopSession?.();
      stopSession = configureMediaSession({
        metadata: { title: 'Probe Track', artist: 'Solid Probe' },
        playbackState: 'playing',
        position: { duration: 120, position: 5 },
        actions: {
          play: () => record('play'),
          pause: () => record('pause'),
          nexttrack: () => record('nexttrack'),
          stop: () => record('stop'),
        },
      });
      return RECORDING;
    },
    'media-session-clear': () => {
      stopSession?.();
      stopSession = undefined;
      return 'cleared';
    },
    fullscreen: async (args) => {
      if (args.on === '1') await enterFullscreen();
      else await exitFullscreen();
      return args.on;
    },
    mediaCapabilities: () => mediaCapabilities(),
    // A handler on the host's Back dispatcher, as a screen registers one:
    // while it is held the scene wants Back and records each press.
    'back-hold': (_args, id) => {
      stop('back');
      const back = host?.back;
      if (back === undefined) throw new Error('The host passed no dispatcher');
      let pressed = (_event: unknown) => {};
      subscriptions.set(
        'back',
        back.push(() => {
          pressed({ at: Date.now() });
          return true;
        }),
      );
      pressed = recorder(id, { wants: back.wants() });
      return RECORDING;
    },
    'back-release': () => ({
      released: stop('back'),
      wants: host?.back?.wants(),
    }),
  };

  async function run(link: string): Promise<void> {
    const match =
      /^(?:solidprobe:\/\/|https:\/\/links\.example\.test\/)run\/([^?]+)(?:\?(.*))?$/.exec(
        link,
      );
    if (!match) return;
    const args: Args = {};
    for (const pair of (match[2] ?? '').split('&')) {
      if (!pair) continue;
      const at = pair.indexOf('=');
      args[decodeURIComponent(at < 0 ? pair : pair.slice(0, at))] =
        at < 0 ? '' : decodeURIComponent(pair.slice(at + 1));
    }
    const name = match[1]!;
    const id = args.id ?? name;
    try {
      const step = steps[name];
      if (!step) throw new Error('Unknown probe step: ' + name);
      const value = await step(args, id);
      if (value !== RECORDING) write(id, { ok: true, value: value ?? null });
    } catch (error) {
      write(id, { ok: false, error: describe(error) });
    }
  }

  // The links service is the probe's own command channel.
  let stopLinks = () => {};
  void loadService('links').then((links) => {
    stopLinks = links.subscribe((link) => void run(link));
    const initial = links.initial();
    if (initial) void run(initial);
  });

  // A scene, so the probe is an ordinary app with a renderer to keep smooth.
  if (fontRoot) {
    void loadFonts([
      {
        type: 'msdf',
        fontFamily: 'Lato',
        atlasUrl: fontRoot + '/Lato-Regular.msdf.png',
        atlasDataUrl: fontRoot + '/Lato-Regular.msdf.json',
      },
    ]).catch((error: unknown) => console.error(error));
    Config.fontSettings = { fontFamily: 'Lato', fontSize: 32 };
  }
  const { render, renderer } = createRenderer();
  // The idle gate's markers (../android-idle.mjs): the first frame, for the
  // cold start, and each time the scene goes idle, which opens its window.
  const scene = renderer as unknown as {
    on(event: string, listener: () => void): void;
    once(event: string, listener: () => void): void;
  };
  scene.once('frameTick', () =>
    android.util.Log.i('SolidScene', 'first frame'),
  );
  scene.on('idle', () =>
    android.util.Log.i('SolidScene', 'idle ' + ++sceneIdles),
  );
  // The system's text size and motion settings, as `mountApp` binds them
  // for an app: this probe mounts itself.
  const unbindPreferences = bindPreferences();
  // The window in one colour, edge to edge, and the safe area in another:
  // the driver finds both in a screenshot. Numbers, not "#rrggbbaa": the
  // generated webpack configuration does not convert colour strings.
  const dispose = render(() => (
    <Show
      when={fieldScene()}
      fallback={
        <view
          width={viewport().width}
          height={viewport().height}
          color={0x101820ff}
        >
          <SafeArea mode="margin" style={{ color: 0x1f6f5cff }} />
          <text
            x={48}
            y={viewport().insets.safeArea.top + 48}
            fontSize={Math.round(32 * useTextScale())}
            color={0xffffffff}
          >
            Android service probe
          </text>
        </view>
      }
    >
      <KeyboardField
        host={host ?? {}}
        input={_input as PointerSource | undefined}
        band={(node) => (fieldBand = node)}
        field={(node) => (fieldBox = node)}
      />
    </Show>
  ));
  return () => {
    stopLinks();
    for (const name of Array.from(subscriptions.keys())) stop(name);
    stopSession?.();
    restoreBars?.();
    unbindPreferences();
    removeServices();
    dispose();
  };
}
