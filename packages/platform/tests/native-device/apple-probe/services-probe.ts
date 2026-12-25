// Runs inside the generated app on a simulator (tests/cli/apple-smoke.sh):
// uses each service the Apple host installed through the registry and writes
// one result per service to Documents/services-probe.json. The file is
// rewritten after every service, so a crash still leaves the earlier results.
import { checkPhoneSemantics } from './semantics.mjs';
import {
  installedServices,
  loadService,
  peekService,
  serviceAvailable,
} from '@solid-multiplatform/platform/services';
import type {} from '@solid-multiplatform/platform/biometrics';
import { applySystemBarStyle } from '@solid-multiplatform/platform/device';
import type {} from '@solid-multiplatform/platform/files';
import type {} from '@solid-multiplatform/platform/geolocation';
import { bindMediaKeys } from '@solid-multiplatform/platform/media';
import {
  useHighContrast,
  useTextScale,
} from '@solid-multiplatform/platform/i18n';
import { bindPreferences } from '@solid-multiplatform/platform/preferences';
import { createShortcuts } from '@solid-multiplatform/platform/shortcuts';
import type { EditorHost } from '@solid-multiplatform/platform/editor';
import { dismissKeyboard } from '@solid-multiplatform/platform/keyboard';
import {
  bindColorScheme,
  useColorScheme,
} from '@solid-multiplatform/platform/theme';
import {
  insets,
  keyboard,
  viewport,
  windowSize,
  type InsetGroup,
  type InsetKind,
} from '@solid-multiplatform/platform/viewport';

const NSDocumentDirectory = 9;
const NSUserDomainMask = 1;

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/**
 * The part of the native host the probe drives: its key bridge, its root
 * view, whose layout event the viewport binding listens to, and the editor
 * host `TextField` opens its native field with.
 */
export type ServicesProbeHost = {
  keys: { tap(key: string, keyCode?: number, modifiers?: number): boolean };
  root: { notify(data: { eventName: string; object: unknown }): void };
  text: EditorHost;
};

/** Waits up to `seconds` for `done`; whether it came. */
async function until(done: () => boolean, seconds: number): Promise<boolean> {
  for (let n = 0; n < seconds * 5 && !done(); n++) await wait(200);
  return done();
}

/** The inset kinds and groups check.mjs reads on a phone. */
const PHONE_INSETS: readonly (InsetKind | InsetGroup)[] = [
  'statusBars',
  'navigationBars',
  'displayCutout',
  'systemGestures',
  'tappableElement',
  'systemBars',
  'safeArea',
];

/**
 * Whether the simulator forwards the Mac's keyboard, which keeps iOS from
 * showing its own; undefined where GameController cannot say.
 */
function hardwareKeyboard(): boolean | undefined {
  try {
    return typeof GCKeyboard === 'undefined'
      ? undefined
      : GCKeyboard.coalescedKeyboard != null;
  } catch {
    return undefined;
  }
}

export async function runServicesProbe(
  form: 'phone' | 'tv',
  host: ServicesProbeHost,
): Promise<void> {
  // The probe is mounted without `mountApp`, which binds the user's text
  // size and contrast for an app: it binds them itself.
  bindPreferences();
  const results: Record<string, unknown> = {};
  const file =
    NSSearchPathForDirectoriesInDomains(
      NSDocumentDirectory,
      NSUserDomainMask,
      true,
    ).firstObject + '/services-probe.json';
  const write = () =>
    NSString.stringWithString(
      JSON.stringify(results),
    ).writeToFileAtomicallyEncodingError(file, true, NSUTF8StringEncoding);
  const check = async (name: string, run: () => unknown) => {
    try {
      results[name] = (await run()) ?? 'ok';
    } catch (error) {
      results[name] = 'fail: ' + String(error);
    }
    write();
  };

  if (form === 'phone')
    await check('sceneSemantics', () => checkPhoneSemantics(host));
  results.form = form;
  // The simulator's model, which decides the safe area check.mjs expects.
  const environment = NSProcessInfo.processInfo.environment;
  results.device = {
    name: environment.objectForKey('SIMULATOR_DEVICE_NAME') ?? null,
    model: environment.objectForKey('SIMULATOR_MODEL_IDENTIFIER') ?? null,
  };
  results.installed = installedServices();
  results.unavailable = (
    [
      'appReview',
      'battery',
      'biometrics',
      'clipboard',
      'geolocation',
      'haptics',
      'notifications',
      'orientation',
      'share',
      'systemBars',
    ] as const
  ).filter((name) => serviceAvailable(name) === 'unavailable');
  write();

  // The scene life cycle, which Info.plist's UIApplicationSceneManifest
  // turns on (the build writes it): one connected scene, NativeScript's
  // window in it, and the scene's delegate.
  await check('scene', () => {
    const application = UIApplication.sharedApplication;
    const scene = application.connectedScenes.anyObject();
    return {
      manifest: !!NSBundle.mainBundle.objectForInfoDictionaryKey(
        'UIApplicationSceneManifest',
      ),
      connectedScenes: application.connectedScenes.count,
      windowHasScene: !!application.delegate?.window?.windowScene,
      delegate: scene?.delegate
        ? NSStringFromClass(scene.delegate.class())
        : null,
    };
  });

  await check('settings', async () => {
    const store = await loadService('settings');
    await store.set('probe', 'value');
    expect((await store.get('probe')) === 'value', 'read after write');
    expect(
      NSUserDefaults.standardUserDefaults.stringForKey('solid:probe') ===
        'value',
      'key is not namespaced',
    );
    await store.remove('probe');
    expect((await store.get('probe')) === null, 'read after remove');
  });
  await check('deviceInfo', async () => {
    const info = await (await loadService('deviceInfo')).get();
    expect(info.platform === (form === 'tv' ? 'tv' : 'ios'), info.platform);
    expect(!!info.model, 'model');
    expect(/^\d+(\.\d+)*$/.test(info.osVersion ?? ''), 'osVersion');
    return JSON.stringify(info);
  });
  await check('locale', () => {
    const tag = peekService('locale')?.current();
    expect(/^[a-z]{2,3}(-[A-Za-z0-9]+)*$/.test(tag ?? ''), String(tag));
    return tag;
  });
  await check('colorScheme', () => {
    const port = peekService('colorScheme');
    expect(port !== undefined, 'not synchronous');
    const scheme = port!.current();
    expect(scheme === 'light' || scheme === 'dark', String(scheme));
    port!.subscribe(() => {})();
    return scheme;
  });
  // What a system-themed app sees (bindColorScheme) stays the system's after
  // the host lays out again. iOS pins its root view dark for its native
  // controls, and a viewport update once reported that as the scheme. The
  // smoke script starts the simulator light, so only a dark leak fails.
  await check('colorSchemeStable', async () => {
    const system = peekService('colorScheme')!.current();
    const unbind = bindColorScheme();
    try {
      // What a layout pass and a settings change run in the viewport binding.
      host.root.notify({ eventName: 'layoutChanged', object: host.root });
      NSNotificationCenter.defaultCenter.postNotificationNameObject(
        UIAccessibilityReduceMotionStatusDidChangeNotification,
        null,
      );
      await wait(500);
      expect(
        useColorScheme() === system,
        'useColorScheme() ' + useColorScheme() + ', the system ' + system,
      );
      return system;
    } finally {
      unbind();
    }
  });
  await check('memory', () => {
    const info = peekService('memory')?.get();
    expect((info?.deviceMemoryGb ?? 0) > 0, 'deviceMemoryGb');
    return String(info?.deviceMemoryGb);
  });
  await check('memoryWarning', async () => {
    const port = peekService('memory');
    expect(typeof port?.subscribe === 'function', 'no subscribe');
    const levels: string[] = [];
    const warn = () =>
      NSNotificationCenter.defaultCenter.postNotificationNameObject(
        UIApplicationDidReceiveMemoryWarningNotification,
        UIApplication.sharedApplication,
      );
    const stop = port!.subscribe!((level) => levels.push(level));
    warn();
    await until(() => levels.length > 0, 2);
    stop();
    // None after the subscriber stopped.
    warn();
    await wait(300);
    expect(levels.join() === 'critical', 'reported ' + JSON.stringify(levels));
    return levels.join();
  });
  // Dynamic Type: the smoke script launches at the largest accessibility
  // size and switches to the default size once it sees this.
  await check('textScale', async () => {
    // The category UIKit reports, so a miss tells a setting the system did
    // not apply from a scale the host did not follow.
    const category = () =>
      UIApplication.sharedApplication.preferredContentSizeCategory;
    const atLaunch = useTextScale();
    const launchCategory = category();
    results.awaitingContentSize = true;
    write();
    await until(() => Math.abs(useTextScale() - 1) < 0.05, 10);
    const atDefault = useTextScale();
    // Recorded whatever happens: at the default size a TV must keep its
    // design size even where it ignores the setting (check.mjs).
    results.textScaleAt = {
      launch: atLaunch,
      default: atDefault,
      launchCategory,
      defaultCategory: category(),
    };
    expect(
      atLaunch > 2.5,
      'useTextScale() ' + atLaunch + ' at launch (' + launchCategory + ')',
    );
    expect(
      Math.abs(atDefault - 1) < 0.05,
      'useTextScale() ' +
        atDefault +
        ' at the default size (' +
        category() +
        ')',
    );
    return atLaunch + ' -> ' + atDefault;
  });
  // Increase Contrast, which the smoke script turns on once it sees this.
  await check('highContrast', async () => {
    const before = useHighContrast();
    results.awaitingContrast = true;
    write();
    await until(() => useHighContrast() !== before, 10);
    const after = useHighContrast();
    expect(!before && after, 'useHighContrast() ' + before + ' -> ' + after);
    return before + ' -> ' + after;
  });
  // The service listens where the host raises keys: the key bridge the
  // remote feeds on tvOS and a hardware keyboard on iOS.
  await check('keyEvents', () => {
    const port = peekService('keyEvents');
    expect(port !== undefined, 'not installed');
    expect(
      port!.target() === (host.keys as unknown),
      'the target is not the host key bridge',
    );
    expect(port!.primaryModifier?.() === 'meta', 'primaryModifier');
    let played = 0;
    const stopMedia = bindMediaKeys({ playpause: () => played++ });
    const consumed = host.keys.tap('MediaPlayPause') === false;
    stopMedia();
    expect(played === 1, 'bindMediaKeys ran ' + played + ' times');
    expect(consumed, 'bindMediaKeys left MediaPlayPause unhandled');
    let fired = 0;
    const shortcuts = createShortcuts([
      {
        combo: 'ArrowUp',
        handler: () => {
          fired++;
          return true;
        },
      },
    ]);
    host.keys.tap('ArrowUp');
    shortcuts.dispose();
    expect(fired === 1, 'an ArrowUp shortcut fired ' + fired + ' times');
    // Command is Mod on both: an iPad keyboard's Cmd-K. 8 is the bridge's
    // META bit, 75 the key's legacy code.
    let searched = 0;
    const search = createShortcuts([
      {
        combo: 'Mod+K',
        handler: () => {
          searched++;
          return true;
        },
      },
    ]);
    const consumedK = host.keys.tap('k', 75, 8) === false;
    host.keys.tap('k', 75);
    search.dispose();
    expect(searched === 1, 'a Mod+K shortcut fired ' + searched + ' times');
    expect(consumedK, 'createShortcuts left Mod+K unhandled');
    return 'MediaPlayPause reached bindMediaKeys, ArrowUp and Mod+K reached createShortcuts';
  });
  await check('lifecycle', async () => {
    const port = await loadService('lifecycle');
    for (let n = 0; n < 50 && !port.active(); n++) await wait(200);
    expect(port.active(), 'not active');
    port.subscribe(() => {})();
  });
  await check('keepAwake', async () => {
    const port = await loadService('keepAwake');
    const application = UIApplication.sharedApplication;
    await port.set(true);
    expect(application.idleTimerDisabled === true, 'idle timer still on');
    await port.set(false);
    expect(application.idleTimerDisabled === false, 'idle timer still off');
  });
  if (form === 'phone') {
    await check('systemBars', async () => {
      const window = UIApplication.sharedApplication.keyWindow!;
      const controller = window.rootViewController!;
      const manager = window.windowScene!.statusBarManager!;
      const before = controller.preferredStatusBarStyle;
      const wasHidden = manager.statusBarHidden;
      const home = controller.prefersHomeIndicatorAutoHidden;
      const restore = applySystemBarStyle({
        statusBar: { content: 'light', hidden: !wasHidden },
        navigationBar: { hidden: !home },
      });
      const waitForVisibility = async (hidden: boolean) => {
        for (let i = 0; i < 50 && manager.statusBarHidden !== hidden; i++)
          await wait(100);
        expect(
          manager.statusBarHidden === hidden,
          'system status bar visibility',
        );
      };
      try {
        await waitForVisibility(!wasHidden);
        expect(controller.preferredStatusBarStyle === 1, 'light glyphs');
        expect(
          controller.prefersHomeIndicatorAutoHidden !== home,
          'home indicator preference',
        );
      } finally {
        restore();
      }
      await waitForVisibility(wasHidden);
      expect(controller.preferredStatusBarStyle === before, 'glyphs restored');
      expect(
        controller.prefersHomeIndicatorAutoHidden === home,
        'home indicator restored',
      );
      return 'status bar visibility and controller preferences applied and restored';
    });
    // The inset kinds the host publishes, as the scene reads them, with the
    // status bar shown again. check.mjs holds them to the model.
    await check('insetsCheck', async () => {
      expect(await until(() => windowSize().width > 0, 5), 'no window size');
      // The bar the systemBars check hid and showed again reaches the scene
      // with the next layout: read once it has, or after 5 s whatever is
      // there (check.mjs fails a 0).
      await until(() => insets('statusBars').top > 0, 5);
      results.insets = Object.fromEntries(
        PHONE_INSETS.map((kind) => [kind, insets(kind)]),
      );
      return JSON.stringify(results.insets);
    });
    // A field of the editor host TextField uses raises the keyboard, which
    // the scene reads with UIKit's timing; dismissKeyboard() ends the edit.
    await check('keyboard', async () => {
      const trip: Record<string, unknown> = {
        hardwareKeyboard: hardwareKeyboard(),
      };
      results.keyboardTrip = trip;
      let blurred = 0;
      const editor = host.text.createEditor({
        label: 'Services probe field',
        onChange: () => {},
        onBlur: () => blurred++,
      });
      try {
        editor.setBounds({ x: 24, y: 160, width: 240, height: 44 });
        await wait(300);
        editor.focus();
        await until(() => keyboard().height > 0, 10);
        const shown = keyboard();
        trip.height = shown.height;
        trip.duration = shown.animation?.duration ?? 0;
        dismissKeyboard();
        await until(() => keyboard().height === 0, 10);
        trip.afterDismiss = keyboard().height;
        await until(() => blurred > 0, 2);
        trip.blurred = blurred;
        return (
          `${trip.height} pt over ${trip.duration} ms, ` +
          `${trip.afterDismiss} after dismissKeyboard(), ${blurred} blur`
        );
      } finally {
        editor.dispose();
      }
    });
    await check('clipboard', async () => {
      const port = await loadService('clipboard');
      await port.writeText('solid-probe');
      expect((await port.readText()) === 'solid-probe', 'round trip');
    });
    await check('battery', async () => {
      const state = await (await loadService('battery')).get();
      expect(
        UIDevice.currentDevice.batteryMonitoringEnabled === false,
        'monitoring left on',
      );
      return state === undefined
        ? 'no battery reported'
        : JSON.stringify(state);
    });
    await check('haptics', async () => {
      // A simulator has no Taptic Engine: this shows the UIKit generators
      // accept every call, not that anything was felt.
      const port = await loadService('haptics');
      await port.impact('light');
      await port.selection!();
      for (const type of ['success', 'warning', 'error'] as const)
        await port.notification!(type);
    });
    await check('biometrics', async () => {
      // A simulator has no enrolled face or finger: the refusal is the result.
      const result = await (
        await loadService('biometrics')
      ).authenticate({ reason: 'Services probe' });
      expect(result.success === false, 'authenticated without enrolment');
      expect(
        result.error === 'not-enrolled' || result.error === 'unavailable',
        String(result.error),
      );
      return String(result.error);
    });
    await check('notifications', async () => {
      // Asking would show the system prompt: only the current permission.
      const permission = await (
        await loadService('notifications')
      ).permission();
      expect(permission === 'prompt', permission);
      return permission;
    });
  }
  await check('fileSystem', async () => {
    const port = peekService('fileSystem');
    expect(port !== undefined, 'not synchronous');
    const files = port!;
    expect(!!files.cacheDirectory, 'cacheDirectory');
    expect(
      (files.documentDirectory !== undefined) === (form === 'phone'),
      'documentDirectory ' + files.documentDirectory,
    );
    await files.writeText('probe/a.txt', 'héllo');
    expect((await files.readText('probe/a.txt')) === 'héllo', 'text');
    const bytes = new Uint8Array([0, 1, 2, 250]);
    const cached = files.cacheDirectory + '/probe/b.bin';
    await files.writeBytes(cached, bytes);
    expect((await files.readBytes(cached)).join() === bytes.join(), 'bytes');
    const listed = await files.list('probe');
    expect(
      listed.some((entry) => entry.name === 'a.txt'),
      'list',
    );
    expect(listed.find((entry) => entry.name === 'a.txt')?.size === 6, 'size');
    await files.remove('probe/a.txt');
    await files.remove(cached);
    expect(!(await files.exists('probe/a.txt')), 'removed');
    let refused = false;
    await files.readText('../../etc/hosts').catch(() => (refused = true));
    expect(refused, 'read outside the app directories');
    refused = false;
    await files.exists('/etc/hosts').catch(() => (refused = true));
    expect(refused, 'absolute path outside the app directories');
  });
  await check('mediaSession', () => {
    const session = peekService('mediaSession');
    expect(session !== undefined, 'not synchronous');
    const center = MPNowPlayingInfoCenter.defaultCenter();
    const artwork = NSBundle.mainBundle.pathForResourceOfTypeInDirectory(
      'check',
      'png',
      'app/icons',
    );
    if (!artwork) throw new Error('Packaged artwork is missing');
    const artworkURL = NSURL.fileURLWithPath(artwork).absoluteString;
    if (!artworkURL) throw new Error('Unable to open the packaged artwork URL');
    session!.setMetadata({
      title: 'Probe',
      artist: 'Solid',
      artwork: [{ src: artworkURL }],
    });
    session!.setPlaybackState('playing');
    session!.setPositionState?.({ duration: 60, position: 5 });
    const info = center.nowPlayingInfo;
    expect(info?.objectForKey(MPMediaItemPropertyTitle) === 'Probe', 'title');
    expect(!!info?.objectForKey(MPMediaItemPropertyArtwork), 'artwork');
    expect(
      info?.objectForKey(MPMediaItemPropertyPlaybackDuration) === 60,
      'duration',
    );
    const play = MPRemoteCommandCenter.sharedCommandCenter().playCommand;
    session!.setActionHandler('play', () => {});
    expect(play.enabled === true, 'play command not enabled');
    session!.setActionHandler('play', undefined);
    expect(play.enabled === false, 'play command left enabled');
    session!.setPlaybackState('none');
    expect(!center.nowPlayingInfo, 'now playing info left behind');
  });
  await check('secureStorage', async () => {
    const store = await loadService('secureStorage');
    await store.set('probe', 'secret');
    expect((await store.get('probe')) === 'secret', 'read after write');
    await store.remove('probe');
    expect((await store.get('probe')) === null, 'read after remove');
  });
  if (form === 'phone') {
    await check('geolocation', async () => {
      // The smoke script granted the permission and set the simulated place.
      const port = peekService('geolocation');
      expect(port !== undefined, 'not synchronous');
      const near = (value: number, wanted: number) =>
        Math.abs(value - wanted) < 0.01;
      // CoreLocation answers `locationUnknown` (kCLErrorDomain 1) until the
      // simulator has a fix, so a first call can fail a few seconds in.
      let once:
        | Awaited<ReturnType<NonNullable<typeof port>['getCurrent']>>
        | undefined;
      for (let attempt = 0; attempt < 6 && once === undefined; attempt++) {
        try {
          once = await port!.getCurrent({ timeout: 20000 });
        } catch (error) {
          const message = String((error as Error)?.message ?? error);
          if (
            attempt === 5 ||
            !/kCLError|locationUnknown|error 1/.test(message)
          )
            throw error;
          await wait(1000);
        }
      }
      if (once === undefined) throw new Error('no position after six attempts');
      expect(near(once.latitude, 48.8584), 'latitude ' + once.latitude);
      expect(near(once.longitude, 2.2945), 'longitude ' + once.longitude);
      let watched: number | undefined;
      const stop = port!.watch({}, (position) => (watched = position.latitude));
      for (let n = 0; n < 50 && watched === undefined; n++) await wait(200);
      stop();
      expect(watched !== undefined, 'no watched position within 10 s');
      expect(near(watched!, 48.8584), 'watched latitude ' + watched);
      return once.latitude + ',' + once.longitude;
    });
    if (serviceAvailable('orientation') === 'available')
      await check('orientation', async () => {
        const port = await loadService('orientation');
        const application = UIApplication.sharedApplication;
        const window = application.keyWindow;
        const scene = window?.windowScene;
        expect(!!scene, 'no window scene');
        // What the delegate tells UIKit the window supports. UIApplication's
        // own method of that name only reads Info.plist.
        const allowed = () =>
          Number(
            application.delegate?.applicationSupportedInterfaceOrientationsForWindow?.(
              application,
              window!,
            ),
          );
        const declared = allowed();
        // UIInterfaceOrientation: 1 portrait, 3 and 4 landscape.
        const turned = async (landscape: boolean) => {
          for (let n = 0; n < 40; n++) {
            if (Number(scene!.interfaceOrientation) >= 3 === landscape)
              return true;
            await wait(200);
          }
          return false;
        };
        await port.lock('landscape');
        expect(allowed() === 24, 'landscape lock allows ' + allowed());
        expect(await turned(true), 'did not turn to landscape');
        // The sensor housing is on a side now: check.mjs reads both sides.
        if (await until(() => windowSize().width > windowSize().height, 5))
          results.landscapeInsets = {
            safeArea: insets('safeArea'),
            displayCutout: insets('displayCutout'),
          };
        await port.lock('portrait');
        expect(allowed() === 2, 'portrait lock allows ' + allowed());
        expect(await turned(false), 'did not turn back to portrait');
        // The lock holds: UIKit refuses a rotation out of it.
        let refusal = '';
        scene!.requestGeometryUpdateWithPreferencesErrorHandler(
          UIWindowSceneGeometryPreferencesIOS.alloc().initWithInterfaceOrientations(
            24,
          ),
          (error) => {
            refusal = error.localizedDescription;
          },
        );
        await wait(2500);
        expect(
          Number(scene!.interfaceOrientation) < 3,
          'turned to landscape while locked to portrait',
        );
        await port.lock('any');
        expect(allowed() === declared, 'unlocked allows ' + allowed());
        return 'Info.plist allows ' + declared + '; refused: ' + refusal;
      });
  }
  // The host installs `links` only when the delegate method it added is live.
  results.delegateOpensURLs =
    UIApplication.sharedApplication.delegate?.respondsToSelector(
      'application:openURL:options:',
    ) === true;
  const links = peekService('links');
  let opened: string | undefined;
  const stopLinks = links?.subscribe((link) => (opened = link));
  const arrives = async (link: string, seconds: number) => {
    for (let n = 0; n < seconds * 5 && opened !== link; n++) await wait(200);
    return opened === link;
  };
  await check('openExternal', async () => {
    // The app's own URL scheme: the system hands the URL straight back.
    const port = await loadService('openExternal');
    if (!links) return 'loaded only: nothing here receives the URL';
    await port.open('solidprobe://services/probe?from=app');
  });
  if (links) {
    await check('links', async () => {
      expect(
        await arrives('solidprobe://services/probe?from=app', 10),
        'the URL this app opened did not arrive: ' + opened,
      );
      return opened;
    });
    // Soft: the system may ask the user before it opens a URL for simctl.
    await check('linksFromSystem', async () => {
      const lifecycle = await loadService('lifecycle');
      const seen: boolean[] = [];
      const stop = lifecycle.subscribe((active) => seen.push(active));
      // The smoke script opens the URL with `simctl openurl` once it sees this.
      results.awaitingLink = true;
      write();
      const arrived = await arrives(
        'solidprobe://services/probe?from=simctl',
        15,
      );
      stop();
      expect(arrived, 'not delivered; lifecycle changes: ' + seen.join());
      return opened;
    });
  }
  stopLinks?.();
  await check('connectivity', async () => {
    const port = await loadService('connectivity');
    const before = port.online();
    expect(typeof before === 'boolean', 'online()');
    let reported: boolean | undefined;
    const stop = port.subscribe((online) => (reported = online));
    for (let n = 0; n < 25 && reported === undefined; n++) await wait(200);
    stop();
    expect(reported !== undefined, 'no path update within 5 s');
    return 'online ' + before + ', monitor ' + reported;
  });
  await check('colorSchemeChange', async () => {
    const port = peekService('colorScheme');
    expect(port !== undefined, 'not synchronous');
    const before = port!.current();
    let changed: string | undefined;
    const stop = port!.subscribe((scheme) => (changed = scheme));
    // And through the SDK, as a system-themed app follows it.
    const unbind = bindColorScheme();
    // The smoke script flips the simulator's appearance once it sees this.
    results.awaitingAppearance = true;
    write();
    await until(() => changed !== undefined, 15);
    await wait(200);
    stop();
    const followed = useColorScheme();
    unbind();
    expect(changed !== undefined, 'no change reported after ' + before);
    expect(changed !== before, 'reported ' + changed + ' again');
    expect(port!.current() === changed, 'current() disagrees');
    expect(followed === changed, 'useColorScheme() stayed ' + followed);
    return before + ' -> ' + changed;
  });
  if (form === 'phone') {
    // Last: the system may put its review prompt over the app.
    await check('appReview', async () => {
      const requested = await (await loadService('appReview')).request();
      expect(requested === true, 'no scene to ask in');
      return 'requested';
    });
  }
  // What the host published, as the scene reads it; check.mjs judges it.
  results.viewport = viewport();
  results.done = true;
  write();
}
