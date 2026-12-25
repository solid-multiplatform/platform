/**
 * `<Video>`: a scene node that shows a video. The video is not drawn by the
 * scene. The host puts a surface under the scene (`videoSurface`), the
 * target's engine fills it (`videoPlayer`), and this node cuts the scene
 * open over it, so the video is seen through the node and the node's
 * children draw over the video.
 *
 * The surface shows only what of the node is seen: the part its clipping
 * ancestors and the scene's own edges leave (a scroller's viewport), and
 * nothing while the node's world alpha is 0. Hiding does not pause: that is
 * the app's to decide.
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
  sceneRect,
  spread,
  visibleSceneRect,
} from '@solid-multiplatform/platform';
import { loadService } from '@solid-multiplatform/platform/services';
import { bindMediaSession } from './media-session.mjs';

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

/** Whether the node's world alpha is above 0: no ancestor that counts is at 0. */
function seen(el) {
  for (let node = el; node; node = node.parent) {
    if (node.alpha === 0) return false;
    if (node.ignoreParentAlpha) return true;
  }
  return true;
}

/**
 * `rect` cut to the scene's root: nothing past its edges is drawn, so
 * nothing of the video is seen there either (a node sliding in from off
 * screen, a letterboxed stage).
 */
function inScene(rect, root) {
  const x = Math.max(rect.x, 0);
  const y = Math.max(rect.y, 0);
  return {
    x,
    y,
    width: Math.max(0, Math.min(rect.x + rect.width, root.w) - x),
    height: Math.max(0, Math.min(rect.y + rect.height, root.h) - y),
  };
}

const same = (a, b) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export function Video(props) {
  const [own, node] = splitProps(props, OWN);
  const el = createElement('node');
  spread(el, node, false);

  const [player, setPlayer] = createSignal();
  const [engineMediaSession, setEngineMediaSession] = createSignal(false);
  let surface;
  let disposed = false;
  let placed;

  // Without a handler a failure is an unhandled rejection, not silence.
  const report = (error) => {
    if (error?.code === 'aborted' || disposed) return;
    if (!own.onError) throw error;
    own.onError(error);
  };

  // The surface goes where the node is drawn (scaled with its ancestors),
  // clipped to what of it is seen. Read on the frames the renderer runs, and
  // once more when it goes idle: `frameTick` comes before a frame's own
  // updates.
  const follow = () => {
    const box = sceneRect(el);
    const clip = seen(el)
      ? inScene(visibleSceneRect(el, box), renderer.root)
      : { x: box.x, y: box.y, width: 0, height: 0 };
    if (placed && same(placed, box) && same(placed.clip, clip)) return;
    placed = {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      clip,
    };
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
      if (renderer.capabilities.effects.includes('cutout')) {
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
    // With autoplay the engine opens the source playing: one command.
    current
      .load(metadata ? { ...source, metadata } : source, {
        play: untrack(() => !!own.autoplay),
      })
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
    renderer.off?.('frameTick', follow);
    renderer.off?.('idle', follow);
    player()?.dispose();
    surface?.release();
  });

  return el;
}
