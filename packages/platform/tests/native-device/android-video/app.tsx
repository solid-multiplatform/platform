// The app of ../android-video.mjs: it checks the Media3 engine and `<Video>`
// on the device and writes what it found to files/video.json, which the
// driver reads with `run-as`.
//
// First the player conformance suite, against the engine the generated entry
// installed (`videoPlayer`) on a surface of the host (`videoSurface`). Then a
// red scene with one `<Video>` playing a clip that is plain green: the driver
// looks for the green in a screenshot. Then the video half out of a clipping
// parent, over a scene that draws nothing: the driver looks for green outside
// that parent. Then picture-in-picture: entered and
// left through the player, and entered by the system when the app is left.
// Between those steps the app waits for the driver, which checks the device
// from outside and then makes the file the app is waiting for.
import { File, knownFolders } from '@nativescript/core';
import { useViewport } from '@solid-multiplatform/platform/app';
import { loadService } from '@solid-multiplatform/platform/services';
import { playerConformance } from '@solid-multiplatform/video/conformance';
import type {
  Player,
  PlayerSnapshot,
} from '@solid-multiplatform/video/contract';
import { Video } from '@solid-multiplatform/video/scene';
import { createSignal, onMount, Show } from 'solid-js';

const CLIP = 'asset:///app/green.webm';
const SOURCE = {
  src: CLIP,
  metadata: { title: 'Solid Video Probe', artist: 'Media3' },
};
/** Fit a 16:9 video within the viewport, with red space on both sides. */
function videoBox(viewportWidth: number) {
  const x = 40;
  const width = Math.min(320, Math.floor((viewportWidth - 2 * x) / 16) * 16);
  return { x, y: 120, width, height: (width * 9) / 16 };
}
const RED = 0xff0000ff;

// Media3 polls the position with an interval. NativeScript and the renderer
// also schedule one-shot callbacks in this app. The isolated Android engine
// suite checks both intervals and timeouts.
const intervals = new Set<unknown>();
const setIntervalBeforeProbe = globalThis.setInterval;
const clearIntervalBeforeProbe = globalThis.clearInterval;
globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
  const handle = setIntervalBeforeProbe(...args);
  intervals.add(handle);
  return handle;
}) as typeof setInterval;
globalThis.clearInterval = (handle) => {
  if (handle !== undefined) intervals.delete(handle);
  clearIntervalBeforeProbe(handle);
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Result {
  capabilities?: unknown;
  conformance: { name: string; error?: string }[];
  scene?: {
    box: ReturnType<typeof videoBox>;
    viewport: { width: number; height: number };
    state: string;
    position: number;
    duration: number | null;
    later?: number;
    errors: string[];
  };
  /** The video is half out of its clipping parent. */
  cut?: boolean;
  /** Each step as it is reached; the driver reads them in order. */
  pip?: { available: boolean; auto: boolean; steps: string[] };
  background?: { phase: string; before?: number; after?: number };
  done?: boolean;
  failure?: string;
}

export default function App() {
  const viewport = useViewport;
  const box = () => videoBox(viewport().width);
  const [scene, setScene] = createSignal(false);
  const [cut, setCut] = createSignal(false);
  const result: Result = { conformance: [] };
  const file = File.fromPath(knownFolders.documents().path + '/video.json');
  const save = () => file.writeTextSync(JSON.stringify(result));
  let snapshot: PlayerSnapshot | undefined;
  let player: Player | undefined;
  const errors: string[] = [];
  const folder = knownFolders.documents().path;
  /** Waits until the driver has looked: it makes files/<name>. */
  const driver = async (name: string) => {
    while (!File.exists(folder + '/' + name)) await wait(200);
  };
  const reach = async (test: () => boolean, what: string) => {
    for (let i = 0; i < 100 && !test(); i++) await wait(100);
    if (!test()) throw new Error('never: ' + what);
  };

  async function pictureInPicture() {
    const current = player!;
    const pip = (result.pip = {
      available: current.capabilities.pip,
      auto: current.capabilities.autoPip,
      steps: [] as string[],
    });
    const step = (name: string) => {
      pip.steps.push(name);
      save();
    };
    save();
    if (!pip.available) return;
    // The driver looks at the task before anything is entered.
    await driver('start');
    await current.enterPip();
    await reach(() => snapshot?.pip === true, 'snapshot.pip');
    step('entered');
    await driver('entered');
    await current.exitPip();
    await reach(() => snapshot?.pip === false, 'snapshot.pip false');
    step('left');
    await driver('left');
    if (!pip.auto) return;
    // The system enters by itself only for a video that is playing.
    await current.seek(0);
    await current.play();
    await current.setAutoPip(true);
    await reach(() => snapshot?.state === 'playing', 'playing');
    step('armed');
    // The driver presses Home.
    await reach(() => snapshot?.pip === true, 'the system entering');
    step('auto-entered');
    await driver('auto-entered');
    await current.exitPip();
    await reach(() => snapshot?.pip === false, 'snapshot.pip false');
    await current.setAutoPip(false);
    step('auto-left');
  }

  /**
   * The driver's `--pip-loop <rounds>`: that many rounds of enterPip and
   * exitPip and nothing else. The driver looks at the screen after each.
   */
  async function pipLoop(rounds: number) {
    const current = player!;
    const pip = (result.pip = {
      available: current.capabilities.pip,
      auto: current.capabilities.autoPip,
      steps: [] as string[],
    });
    save();
    if (!pip.available) return;
    for (let round = 1; round <= rounds; round++) {
      await driver('start-' + round);
      await current.enterPip();
      await reach(() => snapshot?.pip === true, 'snapshot.pip');
      pip.steps.push('entered-' + round);
      save();
      await driver('entered-' + round);
      await current.exitPip();
      await reach(() => snapshot?.pip === false, 'snapshot.pip false');
      pip.steps.push('left-' + round);
      save();
    }
  }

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
      scheduled: () => intervals.size,
    };
    for (const c of playerConformance(harness)) {
      const entry: Result['conformance'][number] = { name: c.name };
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      try {
        const deadline = new Promise<never>((_, reject) => {
          watchdog = setTimeout(
            () => reject(new Error('timed out after 60 s')),
            60000,
          );
        });
        await Promise.race([c.run(), deadline]);
      } catch (error) {
        entry.error = String((error as Error).message ?? error);
      } finally {
        clearTimeout(watchdog);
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
      box: box(),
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

  async function cutOff() {
    setCut(true);
    await wait(500);
    result.cut = true;
    save();
    await driver('cut-checked');
    setCut(false);
  }

  async function backgroundPlayback() {
    const current = player!;
    if (!current.capabilities.backgroundAudio) return;
    await driver('start-background');
    await current.setRate(0.5);
    await current.setBackgroundAudio(true);
    await current.seek(0);
    await current.play();
    await reach(() => snapshot?.state === 'playing', 'background clip playing');
    const background = (result.background = { phase: 'enabled' });
    save();

    // Sample after the driver has confirmed that Home is in front.
    await driver('home-with-background');
    const before = current.snapshot.position;
    await reach(
      () => current.snapshot.position > before + 0.25,
      'position advancing while the app is in the background',
    );
    Object.assign(background, {
      phase: 'advanced',
      before,
      after: current.snapshot.position,
    });
    save();

    await driver('return-from-background');
    await current.stop();
    background.phase = 'stopped';
    save();
    await driver('stopped-checked');

    await current.setBackgroundAudio(false);
    await current.load(SOURCE);
    await current.play();
    await reach(() => snapshot?.state === 'playing', 'foreground clip playing');
    background.phase = 'disabled';
    save();

    await reach(() => snapshot?.state === 'paused', 'pause on Home');
    background.phase = 'paused';
    save();
    await driver('pause-checked');
    await current.stop();
  }

  onMount(() => {
    save();
    // Written by the driver before the launch for `--pip-loop`.
    const loop = File.fromPath(folder + '/pip-loop');
    const rounds = File.exists(loop.path) ? Number(loop.readTextSync()) : 0;
    (rounds > 0
      ? watch().then(() => pipLoop(rounds))
      : conformance()
          .then(watch)
          .then(cutOff)
          .then(pictureInPicture)
          .then(backgroundPlayback)
    )
      .catch((error: Error) => {
        result.failure = String(error.stack ?? error);
      })
      .finally(() => {
        result.done = true;
        save();
      });
  });

  return (
    <view
      width={viewport().width}
      height={viewport().height}
      color={cut() ? 0 : RED}
    >
      <Show when={scene()}>
        <view {...box()} clipping={cut()}>
          <Video
            y={cut() ? -box().height / 2 : 0}
            width={box().width}
            height={box().height}
            src={SOURCE}
            autoplay
            onPlayer={(created) => (player = created)}
            onSnapshot={(next) => (snapshot = next)}
            onError={(error) => errors.push(String(error))}
          >
            <view
              x={box().width / 2 - 16}
              y={12}
              width={32}
              height={32}
              color={RED}
            />
          </Video>
        </view>
      </Show>
    </view>
  );
}
