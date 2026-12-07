/**
 * `<Video>`: a scene node backed by the host's video surface and player.
 * A host can draw underneath a cutout or publish textures for the scene.
 *
 * Nothing here runs while the scene is idle: the node follows its own
 * rectangle from the renderer's frame events, which only come with a frame.
 */
import {
  createEffect,
  createSignal,
  onCleanup,
  splitProps,
  untrack,
} from 'solid-js';
import {
  createElement,
  getRenderer,
  spread,
} from '@solid-multiplatform/platform';
import { loadService } from '@solid-multiplatform/platform/services';

// Not the node's: `color` and `shader` are the cut's, and are dropped.
const OWN = [
  'src',
  'autoplay',
  'borderRadius',
  'onPlayer',
  'onSnapshot',
  'onError',
  'mediaSession',
  'color',
  'shader',
];

const STEP = 10;

/**
 * The player in the system's media controls (lock screen, notification,
 * headset and remote keys), through the host's `mediaSession` service.
 * Returns the function that takes it out again.
 */
function bindMediaSession(player, session, metadata, report) {
  const by = (delta) => player.seek(player.snapshot.position + delta);
  const actions = {
    play: () => player.play(),
    pause: () => player.pause(),
    stop: () => player.stop(),
    seekto: (details) => player.seek(details.seekTime),
    seekbackward: () => by(-STEP),
    seekforward: () => by(STEP),
  };
  for (const action of Object.keys(actions))
    session.setActionHandler(action, (details) => {
      actions[action](details).catch(report);
    });
  session.setMetadata(metadata);
  let last = {};
  const publish = (s) => {
    const state =
      s.state === 'playing' || s.state === 'buffering'
        ? 'playing'
        : s.state === 'paused' || s.state === 'ended'
          ? 'paused'
          : 'none';
    if (state !== last.state) session.setPlaybackState(state);
    // The system moves a playing position forward by itself. It is told
    // when playback starts or stops, changes speed or length, or jumps:
    // not on every tick.
    if (
      s.duration !== null &&
      (state !== last.state ||
        s.rate !== last.rate ||
        s.duration !== last.duration ||
        (state === 'playing'
          ? Math.abs(s.position - last.position) > 2.5
          : s.position !== last.position))
    )
      session.setPositionState?.({
        duration: s.duration,
        position: Math.min(s.position, s.duration),
        playbackRate: s.rate,
      });
    last = { state, rate: s.rate, duration: s.duration, position: s.position };
  };
  publish(player.snapshot);
  const unsubscribe = player.subscribe(publish);
  return () => {
    unsubscribe();
    for (const action of Object.keys(actions))
      session.setActionHandler(action, undefined);
    session.setPlaybackState('none');
  };
}

export function Video(props) {
  const [own, node] = splitProps(props, OWN);
  const el = createElement('node');
  spread(el, node, false);

  const [player, setPlayer] = createSignal();
  const [engineMediaSession, setEngineMediaSession] = createSignal(false);
  let surface;
  let disposed = false;
  let placed;
  let unsubscribeTexture;

  // Without a handler a failure is an unhandled rejection, not silence.
  const report = (error) => {
    if (error?.code === 'aborted' || disposed) return;
    if (!own.onError) throw error;
    own.onError(error);
  };

  // The surface goes where the node is. Read on the frames the renderer
  // runs, and once more when it goes idle: `frameTick` comes before a
  // frame's own updates.
  const follow = () => {
    const x = el.absX || 0;
    const y = el.absY || 0;
    const width = el.width || 0;
    const height = el.height || 0;
    if (
      placed &&
      placed.x === x &&
      placed.y === y &&
      placed.width === width &&
      placed.height === height
    )
      return;
    placed = { x, y, width, height };
    surface.place(placed);
  };

  const renderer = getRenderer();
  Promise.all([loadService('videoSurface'), loadService('videoPlayer')])
    .then(([surfaces, players]) => {
      if (disposed) return;
      surface = surfaces.create();
      const created = players.create(surface);
      created.subscribe((snapshot) => {
        if (created.capabilities.systemControls)
          setEngineMediaSession(snapshot.backgroundAudio);
        own.onSnapshot?.(snapshot);
      });
      // The host registered `cutout` with the surface; until now the node
      // drew nothing. A backend that cannot erase (SceneGraph) says so, and
      // the node stays empty: what is behind it has to be transparent.
      if (surface.subscribeTexture) {
        let hasTexture = false;
        if (own.borderRadius) el.borderRadius = own.borderRadius;
        unsubscribeTexture = surface.subscribeTexture((texture) => {
          el.texture = texture ?? null;
          if (!!texture !== hasTexture) {
            hasTexture = !!texture;
            el.color = hasTexture ? 0xffffffff : 0;
          }
        });
      } else if (renderer.capabilities.effects.includes('cutout')) {
        el.shader = ['cutout', { radius: own.borderRadius ?? 0 }];
        el.color = 0xffffffff;
      }
      follow();
      renderer.on('frameTick', follow);
      renderer.on('idle', follow);
      own.onPlayer?.(created);
      setPlayer(created);
    })
    .catch(report);

  createEffect(() => {
    const current = player();
    const src = own.src;
    if (!current) return;
    if (!src) {
      if (current.snapshot.state !== 'idle') current.stop().catch(report);
      return;
    }
    const source = typeof src === 'string' ? { src } : src;
    const metadata = source.metadata ?? untrack(() => own.mediaSession);
    current
      .load(metadata ? { ...source, metadata } : source)
      .then(() => (own.autoplay ? current.play() : undefined))
      .catch(report);
  });

  createEffect(() => {
    const current = player();
    const metadata = own.mediaSession;
    if (!current || !metadata || engineMediaSession()) return;
    let unbind;
    let left = false;
    // A host without a media session has nothing to wire.
    loadService('mediaSession').then(
      (session) => {
        if (!left)
          unbind = bindMediaSession(current, session, metadata, report);
      },
      () => {},
    );
    onCleanup(() => {
      left = true;
      unbind?.();
    });
  });

  onCleanup(() => {
    disposed = true;
    unsubscribeTexture?.();
    renderer.off?.('frameTick', follow);
    renderer.off?.('idle', follow);
    player()?.dispose();
    surface?.release();
  });

  return el;
}
