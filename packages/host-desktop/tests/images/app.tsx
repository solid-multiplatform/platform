// What the renderer and the runtime's decoder do together: an image is
// decoded, and uploaded, at the size it is drawn at, again when it grows,
// and a broken one fails its node with the contract's reason while the app
// goes on. run.mjs puts the fixtures next to the bundle.
import { createSignal } from 'solid-js';
import { createRenderer } from '@solid-multiplatform/platform';
import type { RendererMain } from '@solid-multiplatform/renderer';
import type { SceneImageError } from '@solid-multiplatform/renderer/contracts';
import { startDesktop } from '@solid-multiplatform/host-desktop';

const failures: string[] = [];
function equal(name: string, actual: unknown, expected: unknown): void {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) failures.push(`${name}: ${a} is not ${b}`);
}
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: () => boolean, ms = 10000): Promise<void> {
  for (let waited = 0; !what() && waited < ms; waited += 20) await sleep(20);
}

// What the renderer uploads: decoded images are objects with pixels.
const uploads: string[] = [];
const gl = __solid.gl as unknown as WebGLRenderingContext &
  Record<'texImage2D', (...args: unknown[]) => void>;
const texImage2D = gl.texImage2D as (...args: unknown[]) => void;
gl.texImage2D = function (...args: unknown[]): void {
  const image = args[args.length - 1] as Partial<SolidDecodedImage> | null;
  if (args.length === 6 && image?.data !== undefined) {
    uploads.push(`${image.width} x ${image.height}`);
  }
  texImage2D.apply(this, args);
};

const events: Record<string, unknown[]> = {};
const heard = (name: string, what: unknown): void =>
  void (events[name] ??= []).push(what);
const [size, setSize] = createSignal(100);
const Picture = (props: {
  name: string;
  file: string;
  x: number;
  size: number;
}) => (
  <view
    x={props.x}
    width={props.size}
    height={props.size}
    src={`fixtures/${props.file}`}
    onEvent={{
      loaded: (_, event) => heard(props.name, event!.dimensions),
      failed: (_, event) => {
        const { reason, status } = event!.error as SceneImageError;
        heard(props.name, [reason, status ?? null]);
      },
    }}
  />
);

let renderer: RendererMain;
startDesktop(() => {
  const created = createRenderer();
  renderer = created.renderer as RendererMain;
  return created.render(() => (
    <view width={1280} height={720}>
      {/* 3000 x 2000: red, green above blue, white. */}
      <Picture name="large" file="quadrants.png" x={0} size={size()} />
      {/* Stored 16 x 8 and tagged with an EXIF orientation of 6. */}
      <Picture name="turned" file="orientation-6.jpg" x={500} size={2} />
      <Picture name="gif" file="two-frames.gif" x={520} size={4} />
      <Picture name="empty" file="empty.gif" x={540} size={4} />
      <Picture name="broken" file="broken.png" x={560} size={4} />
      <Picture name="missing" file="missing.png" x={580} size={4} />
    </view>
  ));
});

/** The pixels at `points` from the top left, once the scene is still. */
const pixels = (points: [number, number][]): Promise<string[]> =>
  new Promise((resolve) => {
    const read = (): void => {
      renderer.off('idle', read);
      resolve(
        points.map(([x, y]) => {
          const rgba = new Uint8Array(4);
          gl.readPixels(x, 719 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
          return rgba.join();
        }),
      );
    };
    renderer.on('idle', read);
    renderer.stage.requestRender();
  });
const [RED, GREEN] = ['255,0,0,255', '0,255,0,255'];
const [BLUE, WHITE] = ['0,0,255,255', '255,255,255,255'];
/** A point in each quadrant of a box of side `s` at the origin. */
const corners = (s: number): [number, number][] => [
  [s * 0.1, s * 0.1],
  [s * 0.9, s * 0.1],
  [s * 0.1, s * 0.9],
  [s * 0.9, s * 0.9],
];

async function run(): Promise<void> {
  await until(() => Object.keys(events).length === 6);
  // `loaded` says the source's size, not the texture's.
  equal('large', events.large, [{ w: 3000, h: 2000 }]);
  equal('turned', events.turned, [{ w: 16, h: 8 }]);
  equal('gif', events.gif, [{ w: 4, h: 4 }]);
  equal('empty', events.empty, [['decode', null]]);
  equal('broken', events.broken, [['decode', null]]);
  equal('missing', events.missing, [['http', 404]]);
  // A 100 x 100 box covered from 3000 x 2000 needs 0.05 of it, and gets the
  // next power of 1.25; the turned one is resized in a second step. Until
  // the renderer asks for that, each is uploaded at its own size, once.
  const boxed = renderer.capabilities.images?.decodeToSize === true;
  equal(
    'uploads',
    uploads.sort(),
    boxed
      ? ['165 x 110', '4 x 2', '4 x 4']
      : ['16 x 8', '3000 x 2000', '4 x 4'],
  );
  equal('drawn', await pixels(corners(100)), [RED, GREEN, BLUE, WHITE]);
  uploads.length = 0;
  setSize(400);
  if (boxed) await until(() => uploads.length > 0);
  equal('uploads once grown', uploads, boxed ? ['629 x 419'] : []);
  equal('growing is no second load', events.large!.length, 1);
  equal('drawn grown', await pixels(corners(400)), [RED, GREEN, BLUE, WHITE]);
}

run()
  .catch((error: Error) => failures.push(String(error.stack)))
  .then(() => {
    for (const failure of failures) console.log('FAILED', failure);
    const sized = renderer.capabilities.images?.decodeToSize === true;
    console.log(
      failures.length > 0
        ? `images: ${failures.length} failed`
        : `images: ok, each decoded at ${sized ? 'the size it is drawn at' : 'its own size (the renderer does not ask for less yet)'}`,
    );
    __solid.exit(failures.length === 0 ? 0 : 1);
  });
