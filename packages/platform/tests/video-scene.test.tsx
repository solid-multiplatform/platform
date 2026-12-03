// `<Video>` in the scene, with a fake surface and a fake player in the
// service registry: what it asks the host and the engine for, where it puts
// the surface, and that nothing of it is left after it unmounts. The real
// surface, shader and engine are in tests/webgl/video.test.tsx.
import * as v from 'vitest';
import { createSignal } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { createFakePlayer } from '../../video/fake.mjs';
import { Video } from '../../video/scene.mjs';
import {
  CapabilityError,
  installServices,
  resetServices,
} from '../src/sdk/registry.js';
import { webServices } from '../src/hosts/web-services/index.js';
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

type Rect = { x: number; y: number; width: number; height: number };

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
    'takes one surface and one player, and cuts the scene over them',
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
            borderRadius={24}
            onPlayer={(player) => players.push(player)}
          />
        </view>
      ));
      // Until the host answers, the node draws nothing.
      v.expect(node.color).not.toBe(0xffffffff);
      v.expect(node.lng.shader?.shaderType).not.toBe('cutout');
      await settle();
      v.expect(fakes.surfaces).toHaveLength(1);
      v.expect(fakes.players).toHaveLength(1);
      v.expect(players).toEqual(fakes.players);
      const shader = node.lng.shader as unknown as {
        shaderType: string;
        props: { radius: number };
      };
      v.expect(shader.shaderType).toBe('cutout');
      v.expect(shader.props.radius).toBe(24);
      v.expect(node.color).toBe(0xffffffff);
      // The surface is where the node is, in scene coordinates.
      v.expect(fakes.surfaces[0]!.placed).toEqual([
        { x: 120, y: 60, width: 640, height: 360 },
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
      v.expect(states).toEqual(['loading', 'paused', 'playing']);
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

  v.it('binds a scene texture and unsubscribes when the video unmounts', async () => {
    let node!: lng.ElementNode;
    const texture = renderer.renderer.createTexture('ColorTexture', { color: 0x00ff00ff });
    const unsubscribe = v.vi.fn();
    let update!: (frame: typeof texture | undefined) => void;
    const remove = installServices({
      videoSurface: {
        create: () => ({
          container: {},
          place() {},
          release() {},
          subscribeTexture(listener: typeof update) {
            update = listener;
            return unsubscribe;
          },
        }),
      },
    });
    const [visible, setVisible] = createSignal(true);
    const dispose = renderer.render(() => (
      <lng.Show when={visible()}>
        <Video ref={node} width={320} height={180} />
      </lng.Show>
    ));
    try {
      await settle();
      v.expect(node.lng.shader?.shaderType).not.toBe('cutout');
      update(texture);
      v.expect(node.texture).toBe(texture);
      v.expect(node.color).toBe(0xffffffff);
      update(undefined);
      v.expect(node.texture).toBeNull();
      v.expect(node.color).toBe(0);
      setVisible(false);
      v.expect(unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
      remove();
    }
  });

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
    v.expect(surface.placed.at(-1)).toEqual({
      x: 200,
      y: 0,
      width: 320,
      height: 180,
    });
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

  v.it('on a backend that cannot erase, the node stays empty', async () => {
    // What SceneGraph declares: every effect but `cutout`.
    const declared = Object.getOwnPropertyDescriptor(scene, 'capabilities');
    Object.defineProperty(scene, 'capabilities', {
      configurable: true,
      value: { effects: ['rounded'], compositorProps: [] },
    });
    let node!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <Video ref={node} src={GOOD} autoplay width={320} height={180} />
    ));
    try {
      await settle();
      // The surface and the player are there; the scene is not cut.
      v.expect(fakes.surfaces[0]!.placed).toHaveLength(1);
      v.expect(fakes.players[0]!.snapshot.state).toBe('playing');
      v.expect(node.color).not.toBe(0xffffffff);
      v.expect(node.lng.shader?.shaderType).not.toBe('cutout');
    } finally {
      dispose();
      if (declared) Object.defineProperty(scene, 'capabilities', declared);
      else delete (scene as { capabilities?: unknown }).capabilities;
    }
  });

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
