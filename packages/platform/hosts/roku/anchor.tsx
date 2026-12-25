/**
 * The SceneGraph side of the Roku host: one anchor node (`SolidApp`) whose
 * group is the app's surface. It starts the app when the scene mounts it,
 * feeds remote keys to the host's key source, and stops the app when the
 * scene goes away.
 */
import { defineAnchorNode, FieldType } from '@roku-sdk/rsg-ts';
import { KeyHandler } from '@roku-sdk/components';
import {
  catchError,
  createElement,
  createEffect,
  insertNode,
  onCleanup,
  onMount,
  setProp,
} from '@roku-sdk/solid';
import { Config, createBackDispatcher } from '@solid-multiplatform/platform';
import {
  createMemoryHistory,
  type Disposer,
  type HostContext,
} from '@solid-multiplatform/platform/host';
import type { SemanticsSink } from '@solid-multiplatform/platform/semantics';
import {
  installServices,
  loadService,
  peekService,
  serviceAvailable,
} from '@solid-multiplatform/platform/services';
import { SceneGraphRenderer } from '@solid-multiplatform/renderer/roku';
import { rokuEditorHost } from './editor';
import { createKeySource, type RokuKeyRepeat } from './keys';
import { createNativeTextEntry } from './native-text-entry';
import { reportError } from './report';
import { createRokuMotionHost } from './native-motion';
import { rokuSemantics } from './semantics';
import {
  createRokuLaunch,
  createRokuMediaQuery,
  rokuServices,
  type RokuLaunchMode,
} from './services';
import { setTaskRoot } from './worker-task';

/** The SceneGraph group the app draws in. */
export type RokuSurface = object;

export interface RokuHostOptions {
  /**
   * The registry section this app's settings live in. Defaults to `app`.
   */
  namespace?: string;
  /**
   * Run `x`, `y` and `alpha` animations on SceneGraph's render thread.
   * Defaults to true; `false` keeps every property on the JS clock.
   */
  nativeMotion?: boolean;
  /**
   * How a held key repeats. SceneGraph sends one press and one release for
   * a held key, so the host repeats it: a `keydown` with `repeat` set after
   * `delay` ms (400), then every `interval` ms (110), while the app consumes
   * the repeats. `keys` lists the keys that repeat (the four arrows). `false`
   * sends one `keydown` per press.
   */
  keyRepeat?: RokuKeyRepeat | false;
  /**
   * When the firmware is told the launch is complete (the `AppLaunchComplete`
   * beacon certification times). `first-frame` (the default): when the scene
   * has written its first frame. `manual`: when the app calls `launchReady()`
   * from `@solid-multiplatform/platform/launch`, once its home screen has its
   * content, or `launchReady({ after: 'playback' })` for a deep link into a
   * video; `launchDialog('start' | 'end')` marks a dialog before home. A boot
   * error completes the launch at once in either mode.
   */
  launch?: RokuLaunchMode;
}

/** The app failed to start: say so on screen instead of leaving it black. */
function showBootError(
  root: ReturnType<typeof createElement>,
  error: unknown,
  semantics: SemanticsSink | undefined,
): void {
  const text = 'This app could not start';
  // The firmware's reading of the screen is muted while there is a sink.
  semantics?.register({ role: 'status', label: text, live: 'assertive' });
  const message =
    error instanceof Error ? error.stack || error.message : String(error);
  reportError('ROKU_BOOT_ERROR', error);
  const panel = createElement('rectangle');
  setProp(panel, 'width', 1920);
  setProp(panel, 'height', 1080);
  setProp(panel, 'color', '0x5A0000FF');
  insertNode(root, panel);
  const title = createElement('label');
  setProp(title, 'translation', [120, 120]);
  setProp(title, 'color', '0xFFFFFFFF');
  setProp(title, 'text', text);
  insertNode(root, title);
  const detail = createElement('label');
  setProp(detail, 'translation', [120, 220]);
  setProp(detail, 'width', 1680);
  setProp(detail, 'wrap', true);
  setProp(detail, 'maxLines', 16);
  setProp(detail, 'color', '0xFFFFFFFF');
  setProp(detail, 'text', message);
  insertNode(root, detail);
}

export function createAnchor(
  run: (context: HostContext<RokuSurface>) => Disposer,
  options: RokuHostOptions,
) {
  return defineAnchorNode(
    {
      componentName: 'SolidApp',
      extends: 'Group' as const,
      // The video player talks to the scene's Video layer through these
      // (components/SolidVideo.brs): a JSON array of commands out, a JSON
      // array of events back in. Both are inert when the app plays no video.
      inputFields: { videoevent: FieldType.String('') },
      // Set when Back was pressed and nothing in the app handled it. The
      // scene observes it and the channel's main loop closes the screen.
      outputFields: {
        exitApp: FieldType.Boolean(false),
        videocommand: FieldType.String(''),
      },
    },
    (inputs, outputs) => {
      const videoListeners = new Set<(event: unknown) => void>();
      const subscribeVideo = (listener: (event: unknown) => void) => {
        videoListeners.add(listener);
        return () => videoListeners.delete(listener);
      };
      const launch = createRokuLaunch(options.launch, subscribeVideo);
      createEffect(() => {
        const raw = inputs.videoevent;
        if (!raw) return;
        let event: unknown;
        try {
          event = JSON.parse(raw);
        } catch (error) {
          reportError('ROKU_VIDEO event is not JSON', error);
          return;
        }
        // A copy: a listener may unsubscribe while it runs.
        for (const listener of Array.from(videoListeners)) {
          try {
            listener(event);
          } catch (error) {
            reportError('ROKU_VIDEO listener failed', error);
          }
        }
      });
      const root = createElement('group');
      const keys = createKeySource(options.keyRepeat);
      // The router's stack lives here: Roku has no browser history to read.
      const history = createMemoryHistory();
      // One Back dispatcher beside it. Screen history registers the
      // navigation; at the root the dispatcher closes the channel.
      const exit = () => outputs.exitApp(true);
      const back = createBackDispatcher({ onExit: exit });
      const entry = createNativeTextEntry(root);
      // The keyboard dialog takes the remote as it opens.
      const text: typeof entry = {
        ...entry,
        open(request) {
          keys.releaseAll();
          return entry.open(request);
        },
      };
      let stop: Disposer | undefined;
      let removeServices: (() => void) | undefined;
      // Audio Guide speaks the focused control when the user has it on as
      // the app starts; off, there is no sink and the scene keeps no
      // semantics. Asked here, before the key handler below is made: with a
      // sink, the firmware's own reading of that focused node (every label
      // in the app) is muted.
      const semantics = rokuSemantics();
      // Whether the app's first screen is up (the error screen counts), so a
      // later failure is reported, not drawn over the app.
      let launched = false;
      let failed = false;
      const firstFrame = () => {
        launched = true;
        launch.firstFrame();
      };
      /**
       * A failure before the first screen. The SDK renders this component in
       * its own `ErrorBoundary`, so a throw from the app's first render never
       * reaches a `try` around `run` below; it is handled here instead, where
       * the screen can still be drawn.
       */
      const handleBootError = (error: unknown) => {
        if (launched) {
          reportError('ROKU_APP_ERROR', error);
          return;
        }
        // The error screen is the first screen, in either launch mode.
        launched = true;
        failed = true;
        showBootError(root, error, semantics);
        launch.complete();
      };
      onMount(() => {
        setTaskRoot(root);
        // The focus manager marks a handled key by `preventDefault`; that is
        // how the key source learns whether Back was consumed.
        Config.preventDefaultOnHandledKeys = true;
        // One query of what the device plays, shared by the service and the
        // video adapter; nothing is asked until one of them wants it.
        const media = createRokuMediaQuery();
        removeServices = installServices(
          rokuServices(options.namespace ?? 'app', keys, media, launch),
        );
        // The video player's seam (packages/video/roku.mjs): its commands go
        // out through the anchor's output field, the host's events arrive on
        // its input field.
        const videoHost = {
          send: (command: string) => outputs.videocommand(command),
          subscribe: subscribeVideo,
          // Every key true or false, from the device's answers; undefined
          // until they are in (the first call asks).
          features: () => media.videoFeatures(),
          // The provider is installed by `rokuServices`; its port type is
          // declared in `src/sdk/media.ts`, which this host build does not
          // pull in (see `rokuMediaSession`).
          mediaSession: (
            peekService as unknown as (
              name: string,
            ) => Record<string, unknown> | undefined
          )('mediaSession'),
        };
        (globalThis as Record<string, unknown>).__smpRokuVideoHost = videoHost;
        onCleanup(() => {
          if (
            (globalThis as Record<string, unknown>).__smpRokuVideoHost ===
            videoHost
          )
            delete (globalThis as Record<string, unknown>).__smpRokuVideoHost;
          videoListeners.clear();
        });
        // A channel that opted in to Instant Resume must answer the
        // firmware's suspend and resume whether or not the app listens.
        if (serviceAvailable('lifecycle') === 'available')
          loadService('lifecycle').catch((error: unknown) =>
            reportError('ROKU_LIFECYCLE unavailable', error),
          );
        let scene: SceneGraphRenderer | undefined;
        try {
          // The SDK renders this component in its own `ErrorBoundary`, which
          // owns the app's first render; a throw there is routed to that
          // boundary and never reaches a `try` around `run`. `catchError`
          // gives that render an owner whose only error handler is
          // `handleBootError`, so a boot failure still draws its screen.
          stop = catchError(
            () =>
              run({
                target: 'roku',
                surface: root,
                native: root,
                keys,
                semantics,
                history,
                back,
                exit,
                text: rokuEditorHost(text, (reason) =>
                  reportError('ROKU_EDITOR', reason),
                ),
                createRenderer: (settings) =>
                  (scene = new SceneGraphRenderer(
                    settings,
                    root,
                    // Native motion is on unless the app turns it off; a host
                    // without it falls back to the JS clock for every property.
                    options.nativeMotion === false
                      ? {}
                      : createRokuMotionHost(),
                  )),
                // Each font file the app imported is registered with the scene.
                // An entry for another backend (an SDF atlas) has no file here.
                loadFonts: (fonts) =>
                  Promise.all(
                    fonts.map((font) =>
                      scene && typeof font.fontUrl === 'string'
                        ? scene.loadFont(font as never)
                        : undefined,
                    ),
                  ).then(() => undefined),
              }),
            handleBootError,
          );
        } catch (error) {
          handleBootError(error);
        }
        // The first screen is up once the scene has written the app's first
        // render (`reprocessUpdates` runs after the pending writes); the
        // launch is complete then unless the app completes it. Not on the
        // first `idle`: that is a settled scene, and a run that loops (a
        // loading spinner) holds it for good. A boot error has no frame to
        // wait for. Solid defers an error handler to the end of the effect
        // it is caught in, so `handleBootError` may not have run yet for a
        // throw in `run` itself: `launched` is left to it.
        if (scene && stop && !failed) scene.reprocessUpdates(firstFrame);
        else launch.complete();
      });
      onCleanup(() => {
        try {
          stop?.();
        } finally {
          keys.dispose();
          text.dispose();
          semantics?.dispose();
          removeServices?.();
          setTaskRoot(undefined);
        }
      });
      return (
        <KeyHandler
          handleAllKeys
          gainFocus
          // The host's sink says what is focused in the app; the firmware's
          // default reading of this node would read all of it again.
          muteAudioGuide={semantics !== undefined}
          // Focus moved elsewhere in SceneGraph: a key that is down now
          // releases there. (A dialog on `scene.dialog` leaves this node in
          // the focus chain; the keyboard dialog releases keys as it opens.)
          onFocusedChild={(child) => {
            if (child == null) keys.releaseAll();
          }}
          onKeyEvent={({ key, press }) => {
            // The system keyboard dialog has the remote while it is open.
            if (text.ownsInput()) return;
            const handled = keys.dispatch(key, press);
            if (!handled && press && key === 'back') {
              // The key already went through the focus path: only the
              // dispatcher's remaining precedence (before-focus work,
              // navigation, root policy) is left.
              back.handle({ synthesize: false });
            }
          }}
        >
          {root as unknown as import('solid-js').JSX.Element}
        </KeyHandler>
      );
    },
  );
}
