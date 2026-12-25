// Audio Guide in a whole Roku app: startApp over the host's anchor
// (hosts/roku/anchor.tsx) and the real SceneGraph backend on the renderer's
// device fake, with the remote's keys going through the host's key source.
// With Audio Guide on, the focused control is spoken as the focus moves;
// off, the host supplies no sink, the scene keeps no semantics and nothing
// is registered with the firmware.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createSignal } from 'solid-js';
import type { HostContext, HostDefinition } from '../../src/host.js';
import type { RokuSurface } from '../../hosts/roku/anchor.js';
// `@roku-sdk/components` is this stub (vitest.config.ts).
import { keyHandler } from '../stubs/roku-sdk.mjs';

vi.mock('@roku-sdk/solid', async () => {
  const solid = await import('solid-js');
  const fake = await import('../../../renderer/tests/fakes/roku-sdk.mjs');
  return {
    ...fake,
    catchError: solid.catchError,
    createEffect: solid.createEffect,
    onCleanup: solid.onCleanup,
    onMount: solid.onMount,
  };
});
vi.mock('@roku-sdk/rsg-ts/runtime', async () => {
  const fake = await import('../../../renderer/tests/fakes/roku-sdk.mjs');
  return {
    ...fake,
    getAppInfo: () => ({ getManifestValue: () => '' }),
    getRegistry: () => Promise.reject(new Error('no registry in this test')),
  };
});

const { createRoot } = await import('solid-js');
const { createAnchor } = await import('../../hosts/roku/anchor.js');
const { startApp } = await import('../../src/host.js');
const { Column } = await import('../../src/primitives/index.js');
// A namespace: `semanticsHook` is a live binding.
const accessibility = await import('../../src/core/accessibility.js');

/** What AudioGuide.say was called with: [text, flushSpeech, dontRepeat]. */
let said: [string, boolean, boolean][];
let enabled: boolean;
/** AudioGuide.say throws, as a firmware that refuses it would. */
let sayThrows: boolean;
let handler: unknown;
let handlerCalls: number;
let guides: number;
let reported: string[];
let dispose: (() => void) | undefined;

beforeEach(() => {
  said = [];
  sayThrows = false;
  keyHandler.props = undefined;
  handler = undefined;
  handlerCalls = 0;
  guides = 0;
  reported = [];
  vi.stubGlobal('roku', {
    getRuntimeSingletonSync(name: string) {
      if (name !== 'SignalBeacon') throw new Error('not faked: ' + name);
      return { signal() {} };
    },
    TextToSpeechHostFunc: () => ({
      isEnabled: () => enabled,
      setEventHandler(next: unknown) {
        handlerCalls++;
        handler = next;
      },
    }),
    AudioGuideHostFunc: () => {
      guides++;
      return {
        say(text: string, flush: boolean, dontRepeat: boolean) {
          if (sayThrows) throw new Error('say refused');
          said.push([text, flush, dontRepeat]);
          return said.length;
        },
      };
    },
  });
  vi.spyOn(console, 'error').mockImplementation((text: unknown) => {
    reported.push(String(text));
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const turns = async (count = 6) => {
  for (let i = 0; i < count; i++)
    await new Promise((resolve) => setTimeout(resolve, 0));
};

/** The anchor as SceneGraph creates it, under `startApp` as `rokuHost` runs it. */
function rokuTestHost(
  onContext: (context: HostContext<RokuSurface>) => void,
): HostDefinition<RokuSurface> {
  return {
    target: 'roku',
    launch(run) {
      createRoot((done) => {
        dispose = done;
        const setup = createAnchor((context) => {
          onContext(context);
          return run(context);
        }, {}) as unknown as (
          inputs: { readonly videoevent: string },
          outputs: Record<string, (value: unknown) => void>,
        ) => unknown;
        setup(
          { videoevent: '' },
          { exitApp: () => {}, videocommand: () => {} },
        );
      });
    },
  };
}

/** Starts an app of three controls; returns the remote. */
async function start() {
  let context!: HostContext<RokuSurface>;
  const [checked, setChecked] = createSignal(false);
  startApp(
    rokuTestHost((given) => (context = given)),
    () => (
      <Column autofocus>
        <view width={400} height={100} onEnter={() => {}}>
          <text>One</text>
        </view>
        <view width={400} height={100} onEnter={() => {}}>
          <text>Two</text>
        </view>
        <view
          width={400}
          height={100}
          role="checkbox"
          ariaChecked={checked()}
          onEnter={() => setChecked((now) => !now)}
        >
          <text>Autoplay</text>
        </view>
      </Column>
    ),
    { renderer: { appWidth: 1920, appHeight: 1080 } },
  );
  await turns();
  const keys = context.keys as unknown as {
    dispatch(key: string, press: boolean): boolean;
  };
  return {
    context,
    async press(key: string) {
      keys.dispatch(key, true);
      keys.dispatch(key, false);
      await turns();
    },
  };
}

test('with Audio Guide on, the focused control is spoken as the remote moves the focus', async () => {
  enabled = true;
  const app = await start();
  expect(app.context.semantics).toBeDefined();
  expect(accessibility.semanticsHook).toBeDefined();
  // The host speaks for the app: the firmware's own reading of the focused
  // key handler, which holds every label of the app, is muted.
  expect(
    (keyHandler.props as { muteAudioGuide?: boolean } | undefined)
      ?.muteAudioGuide,
  ).toBe(true);
  // The first focus, as the app starts.
  expect(said).toEqual([['One, button', true, false]]);
  await app.press('down');
  await app.press('down');
  expect(said).toEqual([
    ['One, button', true, false],
    ['Two, button', true, false],
    ['Autoplay, checkbox, not checked', true, false],
  ]);
  // OK checks the box: the change is said, once.
  await app.press('OK');
  expect(said.slice(3)).toEqual([['checked', true, false]]);
  expect(reported).toEqual([]);
  // The channel closing stops listening to the firmware.
  dispose!();
  dispose = undefined;
  expect(handler).toBeNull();
  expect(handlerCalls).toBe(2);
});

test('with Audio Guide off at launch there is no sink, no semantics and nothing registered', async () => {
  enabled = false;
  const app = await start();
  expect(app.context.semantics).toBeUndefined();
  expect(accessibility.semanticsHook).toBeUndefined();
  // Nothing replaces the firmware's reading: it is left on.
  expect(
    (keyHandler.props as { muteAudioGuide?: boolean } | undefined)
      ?.muteAudioGuide,
  ).toBe(false);
  await app.press('down');
  await app.press('OK');
  expect(said).toEqual([]);
  expect(guides).toBe(0);
  expect(handlerCalls).toBe(0);
  expect(reported).toEqual([]);
});

test('an AudioGuide that refuses to speak is reported, and the scene keeps its semantics', async () => {
  enabled = true;
  sayThrows = true;
  const app = await start();
  expect(reported).toHaveLength(1);
  expect(reported[0]).toMatch(
    /^ROKU_A11Y AudioGuide\.say failed .*say refused/,
  );
  // Core's flush was not cut short by the throw: the focus still reaches
  // the sink, and once the firmware speaks the next move is said.
  sayThrows = false;
  await app.press('down');
  expect(said).toEqual([['Two, button', true, false]]);
  await app.press('down');
  await app.press('OK');
  expect(said.slice(1)).toEqual([
    ['Autoplay, checkbox, not checked', true, false],
    ['checked', true, false],
  ]);
});
