// The device test of the Roku video player (packages/video/roku.mjs) behind
// `<Video>` (packages/video/scene.mjs) on the host's video surface.
// run-video.mjs installs this app and drives it with launch parameters and
// remote keys. One `<Video>`, and its player, serve every source the app
// opens. It prints:
//   - READY, then OPEN, OPENED (or OPEN_FAILED with the code, the HTTP status
//     and the firmware's errorCode and errorInfo) and each state the player
//     reports (STATE);
//   - every array of commands the player sends (CMD) and of events the host
//     sends back (EVT); SolidVideo.brs prints each command it runs, the
//     surface's too, and where it puts the node (VIDEOBS);
//   - the tracks of the source (TRACKS);
//   - a second `<Video>`'s error (SECOND);
//   - the pending timer count after teardown.
// Launch parameters: `url`, or `urls` (`|` between them) for a zap of five
// loads within a second; `mode` (`paused` or `play`), `start`, `type`, `live`;
// `rect` (`x,y,width,height`, the whole scene without it) where the `<Video>`
// is; `second=1` mounts a second `<Video>`.
// Keys: Select covers part of the video with an opaque bar; Up selects the
// next caption track (and then none), Left none, Down the next audio track;
// Play, Rev and Fwd reach the player through the media session; Right
// unmounts the `<Video>` and reports the timers left.
import {
  createSignal,
  onCleanup,
  onMount,
  Show,
  type JSXElement,
} from 'solid-js';
import type { VideoSurface } from '@solid-multiplatform/platform/video';
import { startApp, type HostContext } from '@solid-multiplatform/platform/host';
import { rokuHost, type RokuSurface } from '@solid-multiplatform/platform/roku';
import {
  installServices,
  useService,
} from '@solid-multiplatform/platform/services';
import type { Player, Source } from '../../../video/contract.mjs';
import { rokuVideo, type RokuVideoBridge } from '../../../video/roku.mjs';
import { Video } from '../../../video/scene.mjs';

const log = (line: string) => console.log('VIDEO ' + line);

// Every timer still pending, counted so teardown can prove it left none.
const timers = new Set<unknown>();
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realSetInterval = globalThis.setInterval;
const realClearInterval = globalThis.clearInterval;
globalThis.setTimeout = ((handler: () => void, ms?: number) => {
  const id = realSetTimeout(() => {
    timers.delete(id);
    handler();
  }, ms);
  timers.add(id);
  return id;
}) as typeof setTimeout;
globalThis.clearTimeout = ((id: number) => {
  timers.delete(id);
  return realClearTimeout(id);
}) as typeof clearTimeout;
globalThis.setInterval = ((handler: () => void, ms?: number) => {
  const id = realSetInterval(handler, ms);
  timers.add(id);
  return id;
}) as typeof setInterval;
globalThis.clearInterval = ((id: number) => {
  timers.delete(id);
  return realClearInterval(id);
}) as typeof clearInterval;

type Message = Record<string, unknown>;
const brief = (item: Message, keys: string[]) =>
  keys
    .filter((key) => item[key] !== undefined && item[key] !== '')
    .map((key) =>
      typeof item[key] === 'object'
        ? `${key}=${JSON.stringify(item[key])}`
        : `${key}=${String(item[key])}`,
    )
    .join(',');

/** A surface's bridge, with what crosses it printed. */
function traced(bridge: RokuVideoBridge): RokuVideoBridge {
  return {
    ...bridge,
    send(json) {
      const commands = JSON.parse(json) as Message[];
      log(
        'CMD ' +
          commands
            .map((command) =>
              brief(command, [
                'seq',
                'op',
                'source',
                'streamFormat',
                'paused',
                'mute',
                'live',
                'startAt',
                'seconds',
                'id',
                'value',
              ]),
            )
            .join(' | '),
      );
      bridge.send(json);
    },
    subscribe(listener) {
      return bridge.subscribe((events) => {
        log(
          'EVT ' +
            (events as Message[])
              .map((event) =>
                brief(event, [
                  'seq',
                  'source',
                  'type',
                  'state',
                  'position',
                  'duration',
                  'audiotrack',
                  'texttrack',
                  'captionmode',
                  'code',
                ]),
              )
              .join(' | '),
        );
        listener(events);
      });
    },
  };
}

// The whole scene: where the `<Video>` is without a `rect`.
const FULL = { x: 0, y: 0, width: 1920, height: 1080 };

// The engine, on the host's surface, with what its bridge carries printed.
installServices({
  videoPlayer: {
    create: (surface: VideoSurface) =>
      rokuVideo.create({
        ...surface,
        container: traced(surface.container as RokuVideoBridge),
      }),
  },
});

function App(context: HostContext<RokuSurface>): JSXElement {
  void context;
  const [covered, setCovered] = createSignal(false);
  const [line, setLine] = createSignal('waiting');
  const [mounted, setMounted] = createSignal(true);
  const [rect, setRect] = createSignal(FULL);
  const [second, setSecond] = createSignal(false);
  let player: Player | undefined;
  // A link that came before the `<Video>` had its player.
  let waiting: (() => void) | undefined;

  const show = (text: string) => {
    setLine(text);
    log(text);
  };

  const watch = (each: Player) => {
    let tracks = '';
    each.subscribe((snapshot) => {
      const error = snapshot.error;
      show(
        `STATE ${snapshot.state} position=${snapshot.position.toFixed(2)} duration=${snapshot.duration ?? 'null'}` +
          (error
            ? ` error=${error.code} status=${error.status ?? 'none'}`
            : ''),
      );
      const now =
        `audio=${snapshot.audioTracks.map((item) => item.id).join(',')}` +
        ` text=${snapshot.textTracks.map((item) => item.id).join(',')}` +
        ` selected=${snapshot.audioTrack}/${snapshot.textTrack}`;
      if (now !== tracks) log('TRACKS ' + (tracks = now));
    });
  };

  const load = (source: Source, play: boolean, label: string) =>
    player!.load(source, { play }).then(
      () => show(`${label} OPENED`),
      (error: { code?: string; status?: number; cause?: unknown }) =>
        show(
          `${label} OPEN_FAILED ${error.code ?? 'unknown'} status=${error.status ?? 'none'} cause=${JSON.stringify(error.cause ?? null)}`,
        ),
    );

  const open = (link: string | null) => {
    // Roku's Hermes has no URL; the link is a small query string.
    const query: Record<string, string> = {};
    for (const pair of (link ?? '').split('?')[1]?.split('&') ?? []) {
      const at = pair.indexOf('=');
      if (at > 0)
        query[decodeURIComponent(pair.slice(0, at))] = decodeURIComponent(
          pair.slice(at + 1),
        );
    }
    const urls = (query.urls ?? query.url ?? '').split('|').filter(Boolean);
    if (!urls.length) {
      show('README no url');
      return;
    }
    const play = query.mode === 'play';
    const source = (src: string): Source => ({
      src,
      ...(query.type && { type: query.type }),
      ...(query.live === 'true' && { live: true }),
      ...(Number(query.start) > 0 && { startAt: Number(query.start) }),
    });
    const [x, y, width, height] = (query.rect ?? '').split(',').map(Number);
    setRect(
      height! > 0 ? { x: x!, y: y!, width: width!, height: height! } : FULL,
    );
    setSecond(query.second === '1');
    show(
      `OPEN count=${urls.length} mode=${play ? 'play' : 'paused'} start=${query.start ?? 0} rect=${JSON.stringify(rect())}`,
    );
    // A zap: five loads within a second, each overtaking the one before.
    const start = () =>
      urls.forEach((src, index) =>
        index === 0
          ? void load(source(src), play, 'LOAD0')
          : realSetTimeout(
              () => void load(source(src), play, 'LOAD' + index),
              index * 200,
            ),
      );
    if (player) start();
    else {
      waiting = start;
      setMounted(true);
    }
  };

  // The next item of a list, after the selected one; null after the last.
  const next = <T,>(ids: T[], current: T | null) => {
    const at = current === null ? -1 : ids.indexOf(current);
    return at + 1 < ids.length ? ids[at + 1] : null;
  };

  const onKey = (input: Event) => {
    // The host raises keydown events only on the 'keydown' listener.
    const event = input as KeyboardEvent;
    const key = String(event.key);
    const snapshot = player?.snapshot;
    if (key === 'Enter') {
      const on = !covered();
      setCovered(on);
      log('COVER ' + (on ? 'on' : 'off'));
    } else if (key === 'ArrowUp' && player && snapshot) {
      const id = next(
        snapshot.textTracks.map((item) => item.id),
        snapshot.textTrack,
      );
      log('SELECT text ' + id);
      player.selectTextTrack(id).catch((error) => log('SELECT failed ' + error));
    } else if (key === 'ArrowLeft' && player) {
      log('SELECT text null');
      player
        .selectTextTrack(null)
        .catch((error) => log('SELECT failed ' + error));
    } else if (key === 'ArrowDown' && player && snapshot) {
      const ids = snapshot.audioTracks.map((item) => item.id);
      const id = next(ids, snapshot.audioTrack) ?? ids[0];
      if (id === undefined) return;
      log('SELECT audio ' + id);
      player.selectAudioTrack(id).catch((error) => log('SELECT failed ' + error));
    } else if (key === 'ArrowRight') {
      // Unmounted: `<Video>` disposes its player and releases the surface.
      setMounted(false);
      player = undefined;
      realSetTimeout(() => show('TEARDOWN pending=' + timers.size), 150);
    }
  };

  onMount(() => {
    const links = useService('links');
    const target = useService('keyEvents').target();
    target.addEventListener('keydown', onKey);
    log('READY');
    open(links.initial());
    links.subscribe((link) => open(link));
    onCleanup(() => target.removeEventListener('keydown', onKey));
  });

  // Nothing in this scene is opaque but the bar and the text: SceneGraph
  // cannot cut the scene open over the video, which shows where the scene is
  // transparent.
  return (
    <view width={1920} height={1080}>
      <Show when={mounted()}>
        <Video
          x={rect().x}
          y={rect().y}
          width={rect().width}
          height={rect().height}
          mediaSession={{ title: 'Roku video test' }}
          onPlayer={(created) => {
            player = created;
            watch(created);
            const run = waiting;
            waiting = undefined;
            run?.();
          }}
          onError={(error) =>
            log('VIDEO_ERROR ' + String((error as Error)?.message ?? error))
          }
        />
      </Show>
      <Show when={second()}>
        <Video
          width={320}
          height={180}
          onError={(error) => {
            const failure = error as { name?: string; capability?: string };
            log(
              `SECOND ${failure.name} ${failure.capability} ${(error as Error).message}`,
            );
          }}
        />
      </Show>
      <Show when={covered()}>
        {/* Opaque, over the lower part of the video: drawn above it. */}
        <view
          x={rect().x}
          y={rect().y + rect().height * 0.6}
          width={rect().width}
          height={rect().height * 0.2}
          color="#ff0000ff"
        />
      </Show>
      <text x={40} y={980} width={1800} color="#ffffffff" fontSize={22}>
        {line()}
      </text>
    </view>
  );
}

startApp(rokuHost(), App);
