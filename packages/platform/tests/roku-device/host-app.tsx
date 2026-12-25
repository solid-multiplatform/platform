// The device test of the Roku host, started the way an app is:
// startApp(rokuHost(), App). run-host.mjs installs it, presses keys, sends
// deep links and reads what this prints on the console:
//   - focus moves with the arrows and Select activates (a modal opens);
//   - Back inside the modal is handled, Back at the root is not (the host
//     then exits the channel);
//   - the links service has the launch deep link and hears input events;
//   - a setting written on one launch is read on the next;
//   - deviceInfo, locale and mediaCapabilities answer from the device;
//   - an aborted request rejects at once;
//   - nothing is scheduled once the scene has settled;
//   - a held arrow repeats until its release;
//   - launched with contentId=boot-error, the app throws while starting;
//   - launched with contentId=numeric-entry, Select opens a one-time-code
//     field (the PIN pad), then a number field (the numeric keyboard).
import {
  createEffect,
  createSignal,
  onMount,
  Show,
  type JSXElement,
} from 'solid-js';
import {
  activeElement,
  deviceInfo,
  mediaCapabilities,
  type ElementNode,
} from '@solid-multiplatform/platform';
import {
  createScreenHistory,
  List,
  Modal as Dialog,
  type ScreenHistory,
} from '@solid-multiplatform/platform/app';
import { AppShell } from '@solid-multiplatform/platform/app/entry';
import { startApp, type HostContext } from '@solid-multiplatform/platform/host';
import { Row } from '@solid-multiplatform/platform/primitives';
import {
  rokuHost,
  rokuKeyMap,
  type RokuSurface,
} from '@solid-multiplatform/platform/roku';
import {
  installedServices,
  loadService,
  serviceAvailable,
  useService,
} from '@solid-multiplatform/platform/services';
import { getRegistry } from '@roku-sdk/rsg-ts/runtime';
import robotoRegular from './fonts/Roboto-Regular.ttf';
import { BG, BUTTONS, FOCUSED, IDLE, MODAL, RAIL, SCREEN } from './host-cases.mjs';

// Every timer armed from here on, for the idle count. `timeout` is the
// test's own clock and is not counted.
let scheduled = 0;
const timeout = globalThis.setTimeout;
const interval = globalThis.setInterval;
globalThis.setTimeout = ((handler: () => void, ms?: number) => {
  scheduled++;
  return timeout(handler, ms);
}) as typeof globalThis.setTimeout;
globalThis.setInterval = ((handler: () => void, ms?: number) => {
  scheduled++;
  return interval(handler, ms);
}) as typeof globalThis.setInterval;
const sleep = (ms: number) => new Promise<void>((done) => timeout(done, ms));
const log = (line: string) => console.log('HOST ' + line);
/** The registry section the test's settings live in. */
const NAMESPACE = 'smp-host-test';

/** What the services answer, without printing anything that names the device. */
async function report(): Promise<void> {
  const scope = globalThis as Record<string, unknown>;
  // The web-standard globals the build installs (hosts/web-standard), and
  // whether an abort signal can be made and listened to.
  let abort = 'ok';
  try {
    new AbortController().signal.addEventListener('abort', () => {});
  } catch (error) {
    abort = String(error);
  }
  log(
    'GLOBALS ' +
      [
        'document',
        'window',
        'navigator',
        'localStorage',
        'history',
        'location',
        'URL',
        'URLSearchParams',
        'AbortController',
        'Event',
        'TextDecoder',
      ]
        .map((name) => name + '=' + typeof scope[name])
        .join(' ') +
      ' abort=' +
      abort,
  );
  log('SERVICES ' + installedServices().join(','));
  const info = (await deviceInfo()) as Awaited<
    ReturnType<typeof deviceInfo>
  > & {
    displayMode?: string;
  };
  log(
    `DEVICE platform=${info.platform} model=${typeof info.model === 'string' && info.model.length > 0} osVersion=${info.osVersion} appVersion=${info.appVersion} displayMode=${info.displayMode}`,
  );
  log('LOCALE ' + useService('locale').current());
  const settings = await loadService('settings');
  const before = await settings.get('launches');
  log('SETTINGS before=' + before);
  const next = String((Number(before) || 0) + 1);
  await settings.set('launches', next);
  log('SETTINGS wrote=' + (await settings.get('launches')));
  log('SETTINGS missing=' + (await settings.get('never-written')));

  // Encrypted storage: the value reads back, the registry holds something
  // else, and the last launch's value is still readable.
  const secure = await loadService('secureStorage');
  log('SECURE before=' + (await secure.get('token')));
  const secret = 'host-secret-' + next;
  await secure.set('token', secret);
  const stored =
    (await getRegistry()).create(NAMESPACE + '.secure').read('token') ?? '';
  let plain = '';
  for (let i = 0; i < 11; i++) plain += secret.charCodeAt(i).toString(16);
  log(
    `SECURE wrote=${await secure.get('token')} storedHex=${/^[0-9a-f]+$/.test(stored)} storedLength=${stored.length} holdsPlainText=${stored.includes(plain) || stored.includes(secret)}`,
  );

  log('MEMORY ' + JSON.stringify(useService('memory').get()));
  // The names the firmware gives its memory levels, which the provider reads.
  log(
    'MEMORY levels=' +
      Object.keys(
        (scope.roku as { MemoryLevel?: object } | undefined)?.MemoryLevel ?? {},
      ).join(','),
  );
  // Each key release, as the key events service raises it.
  useService('keyEvents')
    .target()
    .addEventListener('keyup', (event) =>
      log('KEYEVENTS keyup ' + (event as unknown as { key: string }).key),
    );
  const connectivity = useService('connectivity');
  connectivity.subscribe((online) =>
    log('CONNECTIVITY event online=' + online),
  );
  log('CONNECTIVITY online=' + connectivity.online());

  if (serviceAvailable('lifecycle') === 'available') {
    const lifecycle = await loadService('lifecycle');
    log('LIFECYCLE active=' + lifecycle.active());
    lifecycle.subscribe((active) => log('LIFECYCLE event active=' + active));
  }

  // The request service over the firmware's fetch: a public HTTPS page, with
  // a header, and a host that does not exist.
  const { fetch: request } = await loadService('request');
  try {
    const response = await request('https://example.com/', {
      headers: { accept: 'text/html' },
    });
    const body = await response.text();
    log(
      `FETCH page status=${response.status} ok=${response.ok} body=${body.includes('Example Domain')}`,
    );
  } catch (error) {
    log('FETCH page rejected ' + String(error).slice(0, 120));
  }
  try {
    const response = await request('https://no-such-host.invalid/');
    log(`FETCH missing status=${response.status} ok=${response.ok}`);
  } catch (error) {
    log('FETCH missing rejected ' + String(error).slice(0, 120));
  }
  // The deadline, against a server that answers after 5 s.
  const started = Date.now();
  try {
    const response = await request('https://httpbin.org/delay/5', {
      timeoutMs: 2000,
    });
    log(`FETCH deadline status=${response.status}`);
  } catch (error) {
    log(
      `FETCH deadline rejected ${(error as Error)?.name} ms=${Date.now() - started}`,
    );
  }
  // Aborted while the firmware's fetch is on its way: it rejects at once.
  const controller = new AbortController();
  const aborted = request('https://example.com/', {
    signal: controller.signal,
  });
  controller.abort();
  try {
    await aborted;
    log('FETCH abort resolved');
  } catch (error) {
    log('FETCH abort rejected ' + (error as Error).name);
  }

  // What the device plays, as roDeviceInfo answers on the Task thread.
  const asked = Date.now();
  const caps = await mediaCapabilities();
  log(`CAPS ${JSON.stringify(caps)} ms=${Date.now() - asked}`);
  // The video surface's bridge reads the same answers, every key stated.
  const surface = useService('videoSurface').create();
  const bridge = surface.container as {
    features(): Record<string, boolean> | undefined;
  };
  log('VIDEOFEATURES ' + JSON.stringify(bridge.features()));
  surface.release();
}

function Modal(props: { close: () => void }): JSXElement {
  let node!: ElementNode;
  onMount(() => node.setFocus());
  return (
    <view
      ref={node}
      x={MODAL.x}
      y={MODAL.y}
      width={MODAL.w}
      height={MODAL.h}
      color={MODAL.color}
      onBack={() => {
        log('BACK consumed');
        props.close();
        return true;
      }}
    />
  );
}

/**
 * The device case for screen history: a keyed card list, two detail routes, a
 * modal on the second, and the shared exit confirmation at the root. The
 * runner drives it with Select and Back and reads the keys restore logged.
 */
function ScreenHistoryApp(props: {
  links: { subscribe(listener: (link: string) => void): () => void };
}): JSXElement {
  const [items, setItems] = createSignal([
    { id: 'a' },
    { id: 'b' },
    { id: 'c' },
  ]);
  const [modal, setModal] = createSignal(true);
  let screen!: ScreenHistory<Record<string, never>>;
  screen = createScreenHistory<Record<string, never>>({
    capture: () => ({}),
    restore: (entry, context) => {
      log(
        `SH RESTORE reason=${context.reason} keys=${
          entry.focus?.keys.join(',') ?? 'none'
        }`,
      );
      // Revalidate and reorder: the focused card keeps its key but not its
      // index.
      if (entry.path === '/cards')
        setItems([{ id: 'c' }, { id: 'a' }, { id: 'b' }]);
    },
    fallbackPath: '/cards',
    onBackEmpty: 'confirm-exit',
  });
  createEffect(() => log('SH PATH ' + screen.current().path));
  createEffect(() => {
    const el = activeElement();
    if (el !== undefined && screen.current().path === '/cards')
      log('SH ACTIVE ' + el.id);
  });
  props.links.subscribe((link) => {
    if (!link.includes('contentId=screen-idle')) return;
    const before = scheduled;
    void sleep(2000).then(() => log('SH IDLE timers=' + (scheduled - before)));
  });
  onMount(() => log('SH READY'));

  return (
    <AppShell>
      <Show
        when={screen.current().path === '/detail/2'}
        fallback={
          <Show
            when={screen.current().path === '/detail/1'}
            fallback={
              <List
                focusKey="cards"
                autofocus
                selected={1}
                each={items()}
                itemKey={(item: { id: string }) => item.id}
                onSelect={() => {
                  log('SH SELECT');
                  screen.push('/detail/1');
                }}
              >
                {(item: { id: string }) => (
                  <view id={item.id} width={300} height={150} />
                )}
              </List>
            }
          >
            <view
              id="detail1"
              width={400}
              height={150}
              autofocus
              onEnter={() => {
                log('SH OPEN2');
                screen.push('/detail/2');
              }}
            />
          </Show>
        }
      >
        <view id="detail2" width={400} height={150}>
          <Dialog
            visible={modal()}
            label="Screen history"
            onRequestClose={() => {
              setModal(false);
              log('SH MODAL closed path=' + screen.current().path);
            }}
          >
            <view id="modal-card" width={400} height={150} />
          </Dialog>
        </view>
      </Show>
    </AppShell>
  );
}

/**
 * Numeric entry: the first Select opens a one-time-code field, which the host
 * puts on the PIN pad; the next a number field, which it puts on the keyboard
 * dialog in its numeric domain.
 */
function NumericEntryApp(props: {
  context: HostContext<RokuSurface>;
}): JSXElement {
  const purposes = ['one-time-code', 'number'] as const;
  let next = 0;
  onMount(() => log('NUM READY'));
  return (
    <view
      width={SCREEN.w}
      height={SCREEN.h}
      color={BG}
      autofocus
      onEnter={() => {
        const purpose = purposes[next++ % purposes.length]!;
        const editor = props.context.text!.createEditor({
          label: purpose,
          purpose,
          onChange: (value) => log('NUM change ' + value),
          onSubmit: (value) => log('NUM submit ' + value),
          onBlur: () => {
            log('NUM closed');
            editor.dispose();
          },
        });
        editor.focus();
        log('NUM open ' + purpose);
        return true;
      }}
    />
  );
}

/**
 * The tvOS scroll-into-view case: a rail longer than the screen. Select on the
 * focused first card jumps to the eighth with `scrollToIndex`, which must
 * bring it wholly on screen.
 */
function RailApp(): JSXElement {
  const [focused, setFocused] = createSignal(0);
  let row!: ElementNode;
  onMount(() => log('RAIL READY'));
  return (
    <view
      width={SCREEN.w}
      height={SCREEN.h}
      color={BG}
      onBack={() => {
        log('RAIL BACK');
        return true;
      }}
    >
      <Row
        ref={row}
        autofocus
        x={RAIL.x}
        y={RAIL.y}
        width={SCREEN.w}
        height={RAIL.h}
        gap={RAIL.gap}
      >
        {Array.from({ length: RAIL.count }, (_, i) => (
          <view
            id={`rail${i}`}
            width={RAIL.w}
            height={RAIL.h}
            color={focused() === i ? FOCUSED : IDLE}
            onFocusChanged={(has: boolean) => {
              if (!has) return;
              setFocused(i);
              log('RAIL FOCUS ' + i);
            }}
            onEnter={() => {
              log('RAIL JUMP');
              row.scrollToIndex(RAIL.jumpTo);
              return true;
            }}
          />
        ))}
      </Row>
    </view>
  );
}

function App(context: HostContext<RokuSurface>): JSXElement {
  log('START');
  /** The device keyboard, for an e-mail address. */
  const edit = () => {
    const editor = context.text!.createEditor({
      label: 'Email',
      purpose: 'email',
      onChange: (value) => log('EDITOR change ' + value),
      onSubmit: (value) => log('EDITOR submit ' + value),
      onBlur: () => {
        log('EDITOR closed');
        editor.dispose();
      },
    });
    editor.focus();
    log('EDITOR open');
  };
  const links = useService('links');
  const initial = links.initial();
  log('LINK initial ' + initial);
  if (initial?.includes('contentId=boot-error'))
    throw new Error('HOST deliberate boot error');
  if (initial?.includes('contentId=screen-history'))
    return <ScreenHistoryApp links={links} />;
  if (initial?.includes('contentId=rail')) return <RailApp />;
  if (initial?.includes('contentId=numeric-entry'))
    return <NumericEntryApp context={context} />;
  links.subscribe((link) => {
    log('LINK event ' + link);
    if (link.includes('contentId=idle-check')) {
      const before = scheduled;
      void sleep(2000).then(() => log('IDLE timers=' + (scheduled - before)));
    }
  });
  const [focused, setFocused] = createSignal(-1);
  const [modal, setModal] = createSignal(false);
  let row!: ElementNode;
  void report()
    .then(() => sleep(1000))
    .then(
      () => log('READY'),
      (error: unknown) =>
        log('ERROR ' + String((error as Error)?.stack ?? error)),
    );
  return (
    <view
      width={SCREEN.w}
      height={SCREEN.h}
      color={BG}
      // Every repeat is logged and consumed, so a held key moves focus once
      // and the host, which repeats only while the app consumes, keeps going
      // until the release.
      onCaptureKey={(event: { key: string; repeat: boolean }) => {
        if (!event.repeat) return false;
        log('REPEAT ' + event.key);
        return true;
      }}
      onCaptureKeyRelease={(event: { key: string }) => {
        log('RELEASE ' + event.key);
        return false;
      }}
      onPlayPause={() => {
        log('KEY PlayPause');
        return true;
      }}
    >
      <text x={BUTTONS[0]!.x} y={120} fontFamily="Roboto" fontSize={48}>
        Roku host test
      </text>
      <Row
        ref={row}
        autofocus
        scroll="none"
        x={BUTTONS[0]!.x}
        y={BUTTONS[0]!.y}
        width={BUTTONS[2]!.x + BUTTONS[2]!.w - BUTTONS[0]!.x}
        height={BUTTONS[0]!.h}
        gap={BUTTONS[1]!.x - BUTTONS[0]!.x - BUTTONS[0]!.w}
      >
        {BUTTONS.map((button, index) => (
          <view
            width={button.w}
            height={button.h}
            color={focused() === index ? FOCUSED : IDLE}
            onFocusChanged={(has: boolean) => {
              if (!has) return;
              setFocused(index);
              log('FOCUS b' + index);
            }}
            onEnter={() => {
              log('SELECT b' + index);
              // The last button opens the keyboard, the others the modal.
              if (index === BUTTONS.length - 1) edit();
              else {
                setModal(true);
                log('MODAL open');
              }
              return true;
            }}
          />
        ))}
      </Row>
      <Show when={modal()}>
        <Modal
          close={() => {
            setModal(false);
            log('MODAL closed');
            row.setFocus();
          }}
        />
      </Show>
    </view>
  );
}

startApp(rokuHost({ namespace: NAMESPACE }), App, {
  fonts: [{ fontFamily: 'Roboto', fontUrl: robotoRegular }],
  keyMap: rokuKeyMap,
});
