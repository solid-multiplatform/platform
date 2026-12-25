// The poster wall, run by the desktop runtime and judged by run.mjs: 200
// posters, 1000 x 1500 JPEGs from the driver's server, shown at 200 x 300 in
// six columns that scroll to their end and back while the posters load. The
// app measures, and prints one line `POSTERS <json>`:
//
// - every decoded image the renderer uploads (texImage2D of a decoded
//   image): how many and the largest, against the source and the box;
// - whether the renderer asks for display-size decodes
//   (capabilities.images.decodeToSize) and its memoryInfo();
// - the frame intervals while the wall scrolls and its posters load, and
//   the CPU time the JavaScript thread takes a frame meanwhile;
// - the process's peak and resident memory at the end;
// - loaded and failed events.
//
// `__solid.args[0]` is the server's address. `__solid.args[1]`, if given,
// keeps the wall going by (end and back, again) for that many seconds, for a
// longer look through the lab (`lab desktop perf` and `mem`).
import { createSignal } from 'solid-js';
import { createRenderer } from '@solid-multiplatform/platform';
import { startDesktop } from '@solid-multiplatform/host-desktop';

const [server = '', seconds = '0'] = __solid.args;
const COUNT = 200;
const COLUMNS = 6;
const W = 200;
const H = 300;
const GAP = 10;
const WALL = Math.ceil(COUNT / COLUMNS) * (H + GAP);
const VIEW = 720;
/** Scrolling speed, layout units a second. */
const SPEED = 2000;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
const percentile = (values: number[], p: number): number => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
};

// What the renderer uploads: decoded images are objects with pixels.
const uploads: number[][] = [];
const gl = __solid.gl as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;
const texImage2D = gl.texImage2D!;
gl.texImage2D = function (...args: unknown[]): unknown {
  const source = args[args.length - 1] as
    | { width: number; height: number; data?: unknown }
    | null
    | undefined;
  if (args.length === 6 && source != null && source.data !== undefined) {
    uploads.push([source.width, source.height]);
  }
  return texImage2D.apply(this, args);
};

let loaded = 0;
let failed = 0;
const [offset, setOffset] = createSignal(0);
let renderer: {
  capabilities?: { images?: { decodeToSize?: boolean } };
  memoryInfo?: () => Record<string, number>;
};
startDesktop(() => {
  const created = createRenderer();
  renderer = created.renderer as typeof renderer;
  return created.render(() => (
    <view y={-offset()} width={1280} height={WALL}>
      {Array.from({ length: COUNT }, (_, i) => (
        <view
          x={GAP + (i % COLUMNS) * (W + GAP)}
          y={Math.floor(i / COLUMNS) * (H + GAP)}
          width={W}
          height={H}
          color={0x202020ff}
          src={`${server}/poster/${i}.jpg`}
          onEvent={{
            loaded: () => void loaded++,
            failed: () => void failed++,
          }}
        />
      ))}
    </view>
  ));
});

/** Scrolls from `from` to `to` at SPEED; resolves with the frame starts. */
function scroll(from: number, to: number): Promise<number[]> {
  return new Promise((resolve) => {
    const starts: number[] = [];
    let began: number | undefined;
    const frame = (time: number): void => {
      began ??= time;
      starts.push(time);
      const travelled = ((time - began) / 1000) * SPEED;
      const distance = Math.abs(to - from);
      const at = Math.min(travelled, distance);
      setOffset(from + Math.sign(to - from) * at);
      if (at < distance) requestAnimationFrame(frame);
      else resolve(starts);
    };
    requestAnimationFrame(frame);
  });
}

const proc = (file: string): Promise<string> =>
  new Promise((resolve, reject) =>
    __solid.readText(`/proc/${file}`, (error, text) =>
      error === null ? resolve(text!) : reject(error),
    ),
  );
/** A number of /proc/self/status. */
const status = async (name: string): Promise<number> =>
  Number(
    new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(await proc('self/status'))![1],
  );
/**
 * The CPU time the JavaScript thread, the process's first, has had, in ms:
 * unlike an interval it does not grow because other processes want the CPU.
 */
async function scriptCpuMs(): Promise<number> {
  const pid = await status('Pid');
  return Number((await proc(`self/task/${pid}/schedstat`)).split(' ')[0]) / 1e6;
}

async function run(): Promise<void> {
  // The first screen loads, then the wall goes by and comes back.
  await sleep(1500);
  const passes: number[][] = [];
  const cpuBefore = await scriptCpuMs();
  const until = performance.now() + Number(seconds) * 1000;
  do {
    passes.push(await scroll(0, WALL - VIEW), await scroll(WALL - VIEW, 0));
  } while (performance.now() < until);
  const cpuMs = (await scriptCpuMs()) - cpuBefore;
  // The first screen again, from the HTTP cache.
  await sleep(2000);
  const intervals = passes.flatMap((starts) =>
    starts.slice(1).map((time, i) => time - starts[i]!),
  );
  const periodMs = __solid.stats().periodMs ?? 1000 / 60;
  const largest = uploads.reduce(
    (most, size) => (size[0]! * size[1]! > most[0]! * most[1]! ? size : most),
    [0, 0],
  );
  const result = {
    posters: COUNT,
    loaded,
    failed,
    decodeToSize: renderer.capabilities?.images?.decodeToSize === true,
    uploads: { count: uploads.length, largest },
    memoryInfo: renderer.memoryInfo?.(),
    frames: intervals.length + 2,
    periodMs,
    intervalMs: {
      p50: percentile(intervals, 0.5),
      p95: percentile(intervals, 0.95),
      max: Math.max(...intervals),
    },
    over1_5: intervals.filter((gap) => gap > periodMs * 1.5).length,
    scriptCpuMsPerFrame: cpuMs / (intervals.length + 2),
    peakMb: (await status('VmHWM')) / 1024,
    rssMb: (await status('VmRSS')) / 1024,
  };
  console.log('POSTERS ' + JSON.stringify(result));
  __solid.exit(0);
}

run().catch((error) => {
  console.error(error);
  __solid.exit(1);
});
