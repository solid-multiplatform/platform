// The app of ../android-video.mjs: it checks the Media3 engine and `<Video>`
// on the device and writes what it found to files/video.json, which the
// driver reads with `run-as`.
//
// First the player conformance suite, against the engine the generated entry
// installed (`videoPlayer`) on a surface of the host (`videoSurface`). Then a
// red scene with one `<Video>` playing a clip that is plain green: the driver
// looks for the green in a screenshot.
import { File, knownFolders } from '@nativescript/core';
import { useViewport } from '@solid-multiplatform/platform/app';
import { loadService } from '@solid-multiplatform/platform/services';
import { playerConformance } from '@solid-multiplatform/video/conformance';
import type { PlayerSnapshot } from '@solid-multiplatform/video/contract';
import { Video } from '@solid-multiplatform/video/scene';
import { createSignal, onMount, Show } from 'solid-js';

const CLIP = 'asset:///app/green.webm';
/** Where the video is, in scene units. */
const BOX = { x: 40, y: 120, width: 320, height: 180 };
const RED = 0xff0000ff;

// Timers that last: every interval, and a timeout with a delay. Counted for
// the suite's idle case. A zero-delay timeout is a deferred call, gone at
// once (the adapter releases an engine that way).
const lasting = new Set<unknown>();
for (const kind of ['Timeout', 'Interval'] as const) {
  const scope = globalThis as unknown as Record<string, Function>;
  const set = scope['set' + kind]!;
  const clear = scope['clear' + kind]!;
  scope['set' + kind] = (
    callback: (...args: unknown[]) => void,
    delay?: number,
    ...rest: unknown[]
  ) => {
    const handle: unknown = set(
      (...args: unknown[]) => {
        if (kind === 'Timeout') lasting.delete(handle);
        callback(...args);
      },
      delay,
      ...rest,
    );
    if (kind === 'Interval' || (delay ?? 0) > 0) lasting.add(handle);
    return handle;
  };
  scope['clear' + kind] = (handle: unknown) => {
    lasting.delete(handle);
    clear(handle);
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Result {
  capabilities?: unknown;
  conformance: { name: string; error?: string }[];
  scene?: {
    box: typeof BOX;
    viewport: { width: number; height: number };
    state: string;
    position: number;
    duration: number | null;
    later?: number;
    errors: string[];
  };
  done?: boolean;
  failure?: string;
}

export default function App() {
  const viewport = useViewport;
  const [scene, setScene] = createSignal(false);
  const result: Result = { conformance: [] };
  const file = File.fromPath(knownFolders.documents().path + '/video.json');
  const save = () => file.writeTextSync(JSON.stringify(result));
  let snapshot: PlayerSnapshot | undefined;
  const errors: string[] = [];

  async function conformance() {
    const [surfaces, players] = await Promise.all([
      loadService('videoSurface'),
      loadService('videoPlayer'),
    ]);
    const made: { release(): void }[] = [];
    const harness = {
      create() {
        const surface = surfaces.create();
        surface.place({ x: 0, y: 0, width: 160, height: 90 });
        made.push(surface);
        const player = players.create(surface);
        result.capabilities ??= player.capabilities;
        return player;
      },
      source: { src: CLIP },
      missing: { src: 'asset:///app/no-such-clip.webm' },
      elapse: (seconds: number) => wait(seconds * 1000),
      scheduled: () => lasting.size,
    };
    for (const c of playerConformance(harness)) {
      const entry: Result['conformance'][number] = { name: c.name };
      try {
        await Promise.race([
          c.run(),
          wait(60000).then(() => {
            throw new Error('timed out after 60 s');
          }),
        ]);
      } catch (error) {
        entry.error = String((error as Error).message ?? error);
      }
      for (const surface of made.splice(0)) surface.release();
      result.conformance.push(entry);
      save();
    }
  }

  async function watch() {
    setScene(true);
    for (let i = 0; i < 200; i++) {
      if (snapshot?.state === 'playing' && snapshot.position > 0.5) break;
      if (errors.length) break;
      await wait(100);
    }
    result.scene = {
      box: BOX,
      viewport: { width: viewport().width, height: viewport().height },
      state: snapshot?.state ?? 'none',
      position: snapshot?.position ?? 0,
      duration: snapshot?.duration ?? null,
      errors,
    };
    save();
    await wait(1500);
    result.scene.later = snapshot?.position ?? 0;
  }

  onMount(() => {
    save();
    conformance()
      .then(watch)
      .catch((error: Error) => {
        result.failure = String(error.stack ?? error);
      })
      .finally(() => {
        result.done = true;
        save();
      });
  });

  return (
    <view width={viewport().width} height={viewport().height} color={RED}>
      <Show when={scene()}>
        <Video
          {...BOX}
          src={CLIP}
          autoplay
          onSnapshot={(next) => (snapshot = next)}
          onError={(error) => errors.push(String(error))}
        />
      </Show>
    </view>
  );
}
