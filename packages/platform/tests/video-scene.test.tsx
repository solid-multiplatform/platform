// `<Video>` in the scene, with a fake surface and a fake player in the
// service registry: what it asks the host and the engine for, where it puts
// the surface, and that nothing of it is left after it unmounts. The real
// surface, shader and engine are in tests/webgl/video.test.tsx.
import * as v from 'vitest';
import { createSignal, Show } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { createFakePlayer } from '../../video/fake.mjs';
import { rokuVideo } from '../../video/roku.mjs';
import { Video } from '../../video/scene.mjs';
import { rokuVideoSurface } from '../hosts/roku/video-surface.js';
import {
  CapabilityError,
  installServices,
  resetServices,
} from '../src/sdk/registry.js';
import { webServices } from '../src/hosts/web-services/index.js';
import { rokuVideoHost } from './roku-video-host.mjs';
import { renderer } from './setup.js';

const GOOD = 'https://media.test/film.webm';
const GONE = 'https://media.test/gone.webm';

const scene = renderer.renderer as unknown as {
  emit(event: string, data?: unknown): void;
  eventListeners: Map<string, Set<unknown>>;
};
const listening = (event: string) => scene.eventListeners.get(event)?.size ?? 0;
// The services resolve as promises, and so does a load.
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

type Box = { x: number; y: number; width: number; height: number };
type Rect = Box & { clip?: Box };

/** A placement whose whole rectangle is seen. */
const whole = (box: Box): Rect => ({ ...box, clip: box });

function host() {
  const surfaces: { placed: Rect[]; released: boolean }[] = [];
  const players: ReturnType<typeof createFakePlayer>[] = [];
  const remove = installServices({
    videoSurface: {
      create() {
        const surface = {
          container: {},
          placed: [] as Rect[],
          released: false,
          place: (rect: Rect) => void surface.placed.push({ ...rect }),
          release: () => void (surface.released = true),
        };
        surfaces.push(surface);
        return surface;
      },
    },
    videoPlayer: {
      create: () => {
        const player = createFakePlayer({ failures: { [GONE]: 'not-found' } });
        players.push(player);
        return player;
      },
    },
  } as never);
  return { surfaces, players, remove };
}

v.describe('<Video>', () => {
  let fakes: ReturnType<typeof host>;
  v.beforeEach(() => {
    fakes = host();
  });
  v.afterEach(() => {
    fakes.remove();
  });

  v.it(
    'takes one surface and one player while keeping the DOM node transparent',
    async () => {
      let node!: lng.ElementNode;
      const players: unknown[] = [];
      const dispose = renderer.render(() => (
        <view x={100} y={50}>
          <Video
            ref={node}
            x={20}
            y={10}
            width={640}
            height={360}
            src={GOOD}
            autoplay
            onPlayer={(player) => players.push(player)}
          />
        </view>
      ));
      await settle();
      v.expect(fakes.surfaces).toHaveLength(1);
      v.expect(fakes.players).toHaveLength(1);
      v.expect(players).toEqual(fakes.players);
      v.expect(fakes.players[0]!.snapshot.state).toBe('playing');
      v.expect(node.color).not.toBe(0xffffffff);
      v.expect(node.lng.shader?.shaderType).not.toBe('cutout');
      // The surface is where the node is, in scene coordinates, and all of
      // it is seen.
      v.expect(fakes.surfaces[0]!.placed).toEqual([
        whole({ x: 120, y: 60, width: 640, height: 360 }),
      ]);
      dispose();
    },
  );

  v.it(
    'loads its source, plays it when asked, and loads the next one',
    async () => {
      const [src, setSrc] = createSignal<string | undefined>(GOOD);
      const states: string[] = [];
      const dispose = renderer.render(() => (
        <Video
          src={src()}
          autoplay
          width={320}
          height={180}
          onSnapshot={(snapshot) => states.push(snapshot.state)}
        />
      ));
      await settle();
      const player = fakes.players[0]!;
      // Opened playing, in one command: never paused on the way.
      v.expect(states).toEqual(['loading', 'playing']);
      player.advance(3);
      v.expect(player.snapshot.position).toBe(3);

      setSrc({ src: GOOD, startAt: 5 } as never);
      await settle();
      v.expect(player.snapshot.state).toBe('playing');
      v.expect(player.snapshot.position).toBe(5);

      setSrc(undefined);
      await settle();
      v.expect(player.snapshot.state).toBe('idle');
      dispose();
    },
  );

  v.it('moves the surface when a frame finds the node elsewhere', async () => {
    const [x, setX] = createSignal(0);
    const dispose = renderer.render(() => (
      <view x={x()}>
        <Video width={320} height={180} />
      </view>
    ));
    await settle();
    const surface = fakes.surfaces[0]!;
    v.expect(surface.placed).toHaveLength(1);
    // A frame with the node where it was: nothing to do.
    scene.emit('frameTick', {});
    scene.emit('idle');
    v.expect(surface.placed).toHaveLength(1);
    setX(200);
    v.expect(surface.placed).toHaveLength(1);
    scene.emit('frameTick', {});
    v.expect(surface.placed.at(-1)).toEqual(
      whole({ x: 200, y: 0, width: 320, height: 180 }),
    );
    dispose();
  });

  v.it(
    'shows only what its clipping ancestors leave, and nothing at a world alpha of 0',
    async () => {
      const frames = listening('frameTick');
      const idles = listening('idle');
      const [y, setY] = createSignal(0);
      const [alpha, setAlpha] = createSignal(1);
      const dispose = renderer.render(() => (
        // A scroller: a clipping viewport, its content moved by `y`, and a
        // card in it that fades.
        <view x={100} y={50} width={400} height={300} clipping>
          <view y={y()}>
            <view alpha={alpha()}>
              <Video x={20} width={320} height={180} src={GOOD} autoplay />
            </view>
          </view>
        </view>
      ));
      await settle();
      const surface = fakes.surfaces[0]!;
      v.expect(surface.placed.at(-1)).toEqual(
        whole({ x: 120, y: 50, width: 320, height: 180 }),
      );
      const frame = () => scene.emit('frameTick', {});

      // Scrolled up by half the node: only its lower half is in the viewport.
      setY(-90);
      frame();
      v.expect(surface.placed.at(-1)).toEqual({
        x: 120,
        y: -40,
        width: 320,
        height: 180,
        clip: { x: 120, y: 50, width: 320, height: 90 },
      });
      // Out of the viewport: nothing of it is seen.
      setY(-200);
      frame();
      const gone = surface.placed.at(-1)!;
      v.expect(gone).toMatchObject({ x: 120, y: -150, width: 320 });
      v.expect(gone.clip!.height).toBe(0);
      // Back in.
      setY(0);
      frame();
      v.expect(surface.placed.at(-1)).toEqual(
        whole({ x: 120, y: 50, width: 320, height: 180 }),
      );

      // An ancestor faded out hides it, where it is; faded in, it is back.
      setAlpha(0);
      scene.emit('idle');
      v.expect(surface.placed.at(-1)).toEqual({
        x: 120,
        y: 50,
        width: 320,
        height: 180,
        clip: { x: 120, y: 50, width: 0, height: 0 },
      });
      // Hidden, not paused: pausing is the app's to decide.
      v.expect(fakes.players[0]!.snapshot.state).toBe('playing');
      setAlpha(1);
      scene.emit('idle');
      v.expect(surface.placed.at(-1)).toEqual(
        whole({ x: 120, y: 50, width: 320, height: 180 }),
      );
      // Nothing moved: nothing is placed again.
      const placements = surface.placed.length;
      frame();
      scene.emit('idle');
      v.expect(surface.placed).toHaveLength(placements);

      dispose();
      v.expect(listening('frameTick')).toBe(frames);
      v.expect(listening('idle')).toBe(idles);
    },
  );

  v.it("is cut off at the scene's own edges", async () => {
    const [x, setX] = createSignal(1800);
    const dispose = renderer.render(() => (
      <Video x={x()} y={-50} width={320} height={180} src={GOOD} autoplay />
    ));
    await settle();
    const surface = fakes.surfaces[0]!;
    // Past the right and the top of the 1920x1080 scene: nothing is drawn
    // there, so only the part inside it is seen.
    v.expect(surface.placed.at(-1)).toEqual({
      x: 1800,
      y: -50,
      width: 320,
      height: 180,
      clip: { x: 1800, y: 0, width: 120, height: 130 },
    });
    // All of it off the scene, as a page that slides in starts: hidden.
    setX(1920);
    scene.emit('idle');
    v.expect(surface.placed.at(-1)!.clip).toMatchObject({ width: 0 });
    dispose();
  });

  v.it('follows a scaled ancestor', async () => {
    const dispose = renderer.render(() => (
      <view x={100} y={100} width={400} height={200} scale={0.5} pivot={0}>
        <Video x={40} y={20} width={320} height={180} />
      </view>
    ));
    await settle();
    v.expect(fakes.surfaces[0]!.placed.at(-1)).toEqual(
      whole({ x: 120, y: 110, width: 160, height: 90 }),
    );
    dispose();
  });

  v.it('leaves nothing behind when it unmounts', async () => {
    const frames = listening('frameTick');
    const idles = listening('idle');
    const dispose = renderer.render(() => (
      <Video src={GOOD} autoplay width={320} height={180} />
    ));
    await settle();
    v.expect(listening('frameTick')).toBe(frames + 1);
    v.expect(listening('idle')).toBe(idles + 1);
    dispose();
    v.expect(fakes.players[0]!.snapshot.state).toBe('disposed');
    v.expect(fakes.surfaces[0]!.released).toBe(true);
    v.expect(listening('frameTick')).toBe(frames);
    v.expect(listening('idle')).toBe(idles);
  });

  v.it('unmounted before the host answered, it takes nothing', async () => {
    const dispose = renderer.render(() => <Video src={GOOD} />);
    dispose();
    await settle();
    v.expect(fakes.surfaces).toHaveLength(0);
    v.expect(fakes.players).toHaveLength(0);
  });

  v.it(
    'with mediaSession, the system controls show and drive the player',
    async () => {
      const calls: unknown[][] = [];
      const handlers = new Map<
        string,
        (details?: { seekTime: number }) => void
      >();
      const removeSession = installServices({
        mediaSession: {
          setMetadata: (metadata) => calls.push(['metadata', metadata.title]),
          setPlaybackState: (state) => calls.push(['state', state]),
          setPositionState: (state) =>
            calls.push(['position', state.position, state.duration]),
          setActionHandler(action, handler) {
            if (handler) handlers.set(action, handler as never);
            else handlers.delete(action);
          },
        },
      });
      const dispose = renderer.render(() => (
        <Video
          src={GOOD}
          autoplay
          width={320}
          height={180}
          mediaSession={{ title: 'A film' }}
        />
      ));
      await settle();
      const player = fakes.players[0]!;
      v.expect(calls[0]).toEqual(['metadata', 'A film']);
      v.expect(calls.filter((call) => call[0] === 'state').at(-1)).toEqual([
        'state',
        'playing',
      ]);
      v.expect(calls.at(-1)).toEqual(['position', 0, 10]);
      // Ticks are not reported: the system moves the position itself.
      calls.length = 0;
      player.advance(1);
      player.advance(1);
      v.expect(calls).toEqual([]);
      // A jump is.
      await player.seek(8);
      v.expect(calls).toEqual([['position', 8, 10]]);

      handlers.get('pause')!();
      await settle();
      v.expect(player.snapshot.state).toBe('paused');
      handlers.get('seekto')!({ seekTime: 3 });
      handlers.get('seekforward')!();
      await settle();
      v.expect(player.snapshot.position).toBe(10);
      handlers.get('seekbackward')!();
      handlers.get('play')!();
      await settle();
      v.expect(player.snapshot).toMatchObject({
        state: 'playing',
        position: 0,
      });

      calls.length = 0;
      dispose();
      v.expect(handlers.size).toBe(0);
      v.expect(calls).toEqual([['state', 'none']]);
      removeSession();
    },
  );

  v.it(
    'without mediaSession, the system controls are not touched',
    async () => {
      const touched: string[] = [];
      const removeSession = installServices({
        mediaSession: {
          setMetadata: () => void touched.push('metadata'),
          setPlaybackState: () => void touched.push('state'),
          setActionHandler: () => void touched.push('handler'),
        },
      });
      const dispose = renderer.render(() => <Video src={GOOD} autoplay />);
      await settle();
      dispose();
      v.expect(touched).toEqual([]);
      removeSession();
    },
  );

  v.it(
    'uses one media session while the engine handles background audio',
    async () => {
      const player = createFakePlayer({
        capabilities: { systemControls: true },
      });
      const states: string[] = [];
      const remove = installServices({
        videoPlayer: { create: () => player },
        mediaSession: {
          setMetadata: () => {},
          setPlaybackState: (state) => void states.push(state),
          setActionHandler: () => {},
        },
      });
      const dispose = renderer.render(() => (
        <Video src={GOOD} mediaSession={{ title: 'Film' }} />
      ));
      try {
        await settle();
        v.expect(states.at(-1)).toBe('paused');
        await player.setBackgroundAudio(true);
        await settle();
        v.expect(states.at(-1)).toBe('none');
        const unbound = states.length;
        await player.play();
        v.expect(states).toHaveLength(unbound);
        await player.setBackgroundAudio(false);
        await settle();
        v.expect(states.at(-1)).toBe('playing');
      } finally {
        dispose();
        remove();
      }
    },
  );

  v.it('reports a source that cannot be loaded', async () => {
    const errors: { name: string; code: string }[] = [];
    const dispose = renderer.render(() => (
      <Video
        src={GONE}
        autoplay
        onError={(error) => errors.push(error as never)}
      />
    ));
    await settle();
    v.expect(errors).toHaveLength(1);
    v.expect(errors[0]).toMatchObject({
      name: 'PlayerError',
      code: 'not-found',
    });
    v.expect(fakes.players[0]!.snapshot.state).toBe('error');
    dispose();
  });

  v.it('reports a host that has no video surface', async () => {
    resetServices();
    const errors: unknown[] = [];
    const dispose = renderer.render(() => (
      <Video src={GOOD} onError={(error) => errors.push(error)} />
    ));
    await settle();
    v.expect(errors).toHaveLength(1);
    v.expect(errors[0]).toBeInstanceOf(CapabilityError);
    v.expect((errors[0] as CapabilityError).capability).toBe('videoSurface');
    dispose();
    installServices(webServices);
  });
});

v.describe('<Video> on Roku', () => {
  // The model of the host's Video layer answers a turn later, through two
  // fields: let it.
  const turns = async () => {
    for (let i = 0; i < 4; i++)
      await new Promise((resolve) => setTimeout(resolve, 0));
  };

  v.it(
    "puts the host's Video node at the element, gives it the remote, and has one",
    async () => {
      const bridge = rokuVideoHost();
      const handlers = new Map<string, () => void>();
      const remove = installServices({
        videoSurface: rokuVideoSurface(bridge),
        videoPlayer: rokuVideo,
        // The Roku host's port: the remote's transport keys.
        mediaSession: {
          setMetadata() {},
          setPlaybackState() {},
          setPositionState() {},
          setActionHandler(action, handler) {
            if (handler) handlers.set(action, handler as never);
            else handlers.delete(action);
          },
        },
      } as never);
      const [second, setSecond] = createSignal(false);
      const errors: unknown[] = [];
      const dispose = renderer.render(() => (
        <view>
          <Video
            x={100}
            y={100}
            width={640}
            height={360}
            src="https://example.test/a.mp4"
            autoplay
            mediaSession={{ title: 'A film' }}
          />
          <Show when={second()}>
            <Video
              width={320}
              height={180}
              onError={(error) => errors.push(error)}
            />
          </Show>
        </view>
      ));
      try {
        await settle();
        await turns();
        // One bounds command, before the open: the node where the element
        // is, in the scene's units, which are the UI's.
        v.expect(bridge.commands().map((command) => command.op)).toEqual([
          'bounds',
          'open',
        ]);
        v.expect(bridge.commands()[0]).toEqual({
          op: 'bounds',
          x: 100,
          y: 100,
          width: 640,
          height: 360,
          shown: true,
        });
        v.expect(bridge.video).toMatchObject({
          translation: [100, 100],
          width: 640,
          height: 360,
          visible: true,
          state: 'playing',
        });

        // The media session is <Video>'s, as on every host.
        handlers.get('pause')!();
        await turns();
        v.expect(bridge.video.state).toBe('paused');

        // The firmware has one Video node.
        setSecond(true);
        await settle();
        v.expect(errors).toHaveLength(1);
        v.expect(errors[0]).toMatchObject({
          name: 'CapabilityError',
          capability: 'videoSurface',
        });
      } finally {
        dispose();
        remove();
      }
      await turns();
      v.expect(bridge.video).toMatchObject({
        visible: false,
        state: 'stopped',
      });
      v.expect(handlers.size).toBe(0);
    },
  );
});
