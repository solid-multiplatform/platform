/**
 * The Diagnostics lab (design 10): what this build runs on, read live, and
 * proof that its media reached the target: one poster at each width the
 * build staged, loaded through the framework's `Image` from the media base
 * the CLI passed, each labelled `loaded` or `failed` from the node's own
 * events. The posters come first and the facts follow. An image is requested
 * only near the screen, so on a phone the later posters load when their card
 * takes focus and the route scrolls to it.
 *
 * Ids: `diagnostics.reload`, `diagnostics.art.<width>` (the status text a
 * driver reads: `loading`, `loaded` or `failed`), `diagnostics.art.<width>.image`,
 * and `diagnostics.<fact>` for each fact.
 */
import { For, Show, createSignal, onCleanup, type JSX } from 'solid-js';
import {
  Config,
  getRenderer,
  useCapabilities,
} from '@solid-multiplatform/platform';
import {
  Button,
  Image,
  Text,
  useBreakpoint,
  useDesignSize,
  useTheme,
  useViewport,
} from '@solid-multiplatform/platform/app';
import { installedServices } from '@solid-multiplatform/platform/services';
import type { SceneCapabilities } from '@solid-multiplatform/renderer/contracts';
import { ART_KINDS, artPath, artSpec, pickWidth } from '../data/art';
import { useArt } from '../data/useArt';
import { APP_VERSION } from '../automation/state';
import { RouteScroller, useGutter } from '../shell/RouteScroller';

/** The poster every width is shown with. */
const POSTER = 'poster-04';

type Status = 'loading' | 'loaded' | 'failed';

const round = (n: number) => Math.round(n * 100) / 100;

export default function Diagnostics(): JSX.Element {
  const theme = () => useTheme();
  const gutter = useGutter();
  const art = useArt();
  const design = useDesignSize();
  // Each press of "Load again" mounts the posters afresh.
  const [generation, setGeneration] = createSignal(0);
  const line = (id: string, text: () => string) => (
    <Text id={'diagnostics.' + id} contain="width" marginRight={gutter()}>
      {text()}
    </Text>
  );
  const heading = (id: string, text: string) => (
    <Text
      id={'diagnostics.' + id}
      size="title"
      fontWeight={700}
      contain="width"
      marginRight={gutter()}
    >
      {text}
    </Text>
  );
  const view = () => useViewport();
  const capabilities = () =>
    (getRenderer() as { capabilities?: SceneCapabilities } | undefined)
      ?.capabilities;
  const list = (items: readonly string[] | undefined) =>
    items === undefined || items.length === 0 ? 'none' : items.join(', ');
  const services = installedServices();
  return (
    <RouteScroller id="screen:lab">
      <Text id="lab:diagnostics" size="headline" fontWeight={700}>
        Diagnostics
      </Text>
      <Text
        id="diagnostics.summary"
        muted
        contain="width"
        marginRight={gutter()}
      >
        What this build runs on, and whether its media reached it.
      </Text>
      <Button
        id="diagnostics.reload"
        onPress={() => setGeneration(generation() + 1)}
      >
        Load again
      </Button>

      {heading('media', 'Media')}
      {line('media.base', () => 'Served from ' + art.base)}
      {line(
        'media.density',
        () =>
          round(art.density()) +
          ' device pixels per unit: a ' +
          posterWidth() +
          '-unit poster loads the ' +
          pickWidth(ART_KINDS.poster.widths, posterWidth(), art.density()) +
          ' px file',
      )}
      <Show when={generation() + 1} keyed>
        <For each={ART_KINDS.poster.widths}>
          {(width) => <Poster width={width} base={art.base} />}
        </For>
      </Show>

      {heading('build', 'This build')}
      {line('version', () => 'Showreel ' + APP_VERSION)}
      {line('target', () => 'Target ' + useCapabilities().target)}
      {line('inputs', () => 'Inputs ' + list(useCapabilities().inputs))}
      {line('breakpoint', () => 'Width class ' + useBreakpoint())}
      {line(
        'viewport',
        () =>
          'Viewport ' +
          round(view().width) +
          ' x ' +
          round(view().height) +
          ' units at ' +
          round(view().scale) +
          'x',
      )}
      {line(
        'framebuffer',
        () =>
          'Framebuffer ' +
          view().framebufferWidth +
          ' x ' +
          view().framebufferHeight +
          ' px',
      )}
      {line('design', () =>
        design === undefined
          ? 'Design space: the viewport'
          : 'Design space ' + design.width + ' x ' + design.height,
      )}
      {line('safe-area', () => {
        const s = view().safeArea;
        return (
          'Safe area top ' +
          round(s.top) +
          ', right ' +
          round(s.right) +
          ', bottom ' +
          round(s.bottom) +
          ', left ' +
          round(s.left)
        );
      })}
      {line(
        'motion',
        () => 'Reduced motion ' + (view().reducedMotion ? 'on' : 'off'),
      )}

      {heading('renderer', 'Renderer')}
      {line('effects', () => 'Effects ' + list(capabilities()?.effects))}
      {line(
        'compositor',
        () =>
          'Animated off the JavaScript thread ' +
          list(capabilities()?.compositorProps as string[] | undefined),
      )}
      {line(
        'images',
        () =>
          'Image contract ' +
          (capabilities()?.images === undefined ? 'not declared' : 'declared'),
      )}

      {heading('fonts', 'Fonts')}
      {line(
        'font.family',
        () =>
          'Default family ' + String(Config.fontSettings.fontFamily ?? 'none'),
      )}
      <Text id="diagnostics.font.400" contain="width" marginRight={gutter()}>
        Regular: Pack my box with five dozen liquor jugs. 0123456789
      </Text>
      <Text
        id="diagnostics.font.700"
        fontWeight={700}
        contain="width"
        marginRight={gutter()}
      >
        Bold: Pack my box with five dozen liquor jugs. 0123456789
      </Text>

      {heading('services', 'Services (' + services.length + ')')}
      {line('services.list', () => list(services))}
    </RouteScroller>
  );

  /** A poster's display width in design units: a few type steps wide. */
  function posterWidth(): number {
    return theme().spacing(30);
  }
}

/**
 * One poster at one staged width, shown at a fixed display size so the
 * widths compare: its own file (not the width this screen would pick), and
 * the status its node reported.
 */
function Poster(props: { width: number; base: string }): JSX.Element {
  const theme = () => useTheme();
  const spec = artSpec(POSTER)!;
  const [status, setStatus] = createSignal<Status>('loading');
  const [size, setSize] = createSignal<string>();
  let live = true;
  onCleanup(() => (live = false));
  const id = 'diagnostics.art.' + props.width;
  // The card takes focus (on a remote, the route scrolls to it); its states
  // reach the frame around the poster, which shows the focus.
  return (
    <view
      id={id + '.card'}
      display="flex"
      flexDirection="column"
      gap={theme().spacing(2)}
      forwardStates
    >
      <Text id={id + '.width'} muted>
        {props.width + ' px wide'}
      </Text>
      <view
        padding={theme().spacing(1)}
        style={{
          color: theme().colors.surfaceRaised,
          $focus: { color: theme().colors.focus },
        }}
      >
        <Image
          id={id + '.image'}
          src={props.base + '/' + artPath(spec, props.width)}
          width={theme().spacing(30)}
          height={theme().spacing(45)}
          onEvent={{
            loaded: (_node, data) => {
              if (!live) return;
              const dimensions = (
                data as { dimensions?: { w: number; h: number } } | undefined
              )?.dimensions;
              if (dimensions !== undefined)
                setSize(dimensions.w + ' x ' + dimensions.h + ' px');
              setStatus('loaded');
            },
            failed: () => {
              if (live) setStatus('failed');
            },
          }}
        />
      </view>
      <Text id={id} fontWeight={700}>
        {status()}
      </Text>
      <Show when={size()}>
        {(text) => (
          <Text id={id + '.size'} muted>
            {text()}
          </Text>
        )}
      </Show>
    </view>
  );
}
