/**
 * Sona: a small music library used to show every primitive in a real flow.
 * One source, three shells. The UI family — phone, TV, desktop — decides the
 * navigation, the sizes and the interaction; the screens themselves are the
 * same.
 */
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
  useContext,
  type JSX,
} from 'solid-js';
import type { ElementNode } from '@solid-multiplatform/platform';
import {
  defineTheme,
  HostScope,
  ScreenTransition,
  SharedElementFlight,
  ThemeProvider,
  useViewport,
  type SharedElementBounds,
} from '@solid-multiplatform/platform/app';
import { motionDefaults } from '@solid-multiplatform/platform/motion';
import { Column, Row } from '@solid-multiplatform/platform/primitives';
import { zeroInsets } from '@solid-multiplatform/platform/viewport';
import { Cover } from './components/Cover';
import { Glyph, type GlyphName } from './components/Glyph';
import { C, R, S, T } from './theme';
import { uiFamily } from './family';
import { Library } from './screens/Library';
import { AlbumScreen } from './screens/Album';
import type { Album } from './data';
import { Create } from './screens/Create';
import { Performance } from './screens/Performance';
import { Settings as SettingsScreen } from './screens/Settings';
import { Watch } from './screens/Watch';

export const galleryTheme = defineTheme({
  colors: {
    background: C.background,
    surface: C.surface,
    surfaceRaised: C.raised,
    text: C.text,
    textMuted: C.muted,
    primary: C.accent,
    onPrimary: C.onAccent,
    border: C.line,
    focus: C.accent,
    selection: C.accentSoft,
    success: C.muted,
    warning: C.dim,
    danger: C.accent,
  },
  typography: {
    body: T.body,
    label: T.label,
    title: T.title,
    headline: T.headline,
  },
  radius: { small: R.small, medium: R.medium, large: R.large },
});

export type Route =
  | 'library'
  | 'watch'
  | 'create'
  | 'performance'
  | 'settings'
  | 'album';

interface AlbumFlight {
  album: Album;
  from: SharedElementBounds;
  to?: SharedElementBounds;
  returning: boolean;
}

function coverBounds(
  node: ElementNode | undefined,
): SharedElementBounds | undefined {
  if (!node?.rendered || node.destroyed || !(node.width > 0 && node.height > 0))
    return;
  return {
    x: node.absX ?? 0,
    y: node.absY ?? 0,
    width: node.width,
    height: node.height,
  };
}

const NAV: { route: Route; label: string; glyph: GlyphName }[] = [
  { route: 'library', label: 'Library', glyph: 'library' },
  { route: 'watch', label: 'Watch', glyph: 'play' },
  { route: 'create', label: 'Create', glyph: 'plus' },
  { route: 'performance', label: 'Performance', glyph: 'activity' },
  { route: 'settings', label: 'Settings', glyph: 'filter' },
];

export function App(): JSX.Element {
  const viewport = useViewport;
  // The host's one Back dispatcher, carried by the scope: the app needs no
  // props, so the same component is the CLI's `app.tsx` on native targets.
  const back = useContext(HostScope)?.back;
  const family = () => uiFamily();
  const [route, setRoute] = createSignal<Route>('library');
  const [album, setAlbum] = createSignal<Album>();
  const [flight, setFlight] = createSignal<AlbumFlight>();
  const pending = createMemo(() =>
    flight()?.to === undefined ? flight() : undefined,
  );
  const moving = createMemo(() => {
    const current = flight();
    return current?.to === undefined
      ? undefined
      : { ...current, to: current.to };
  });
  let origin: ElementNode | undefined;
  let detailCover: ElementNode | undefined;

  function openAlbum(next: Album, source: ElementNode | undefined) {
    const from = viewport().reducedMotion ? undefined : coverBounds(source);
    origin = source;
    detailCover = undefined;
    batch(() => {
      setFlight(
        from === undefined
          ? undefined
          : { album: next, from, returning: false },
      );
      setAlbum(next);
      setRoute('album');
    });
  }

  function landCover(node: ElementNode) {
    detailCover = node;
    const waiting = pending();
    if (waiting === undefined) return;
    queueMicrotask(() => {
      if (pending() !== waiting || detailCover !== node) return;
      const to = coverBounds(node);
      setFlight(to === undefined ? undefined : { ...waiting, to });
    });
  }

  function leaveAlbum() {
    const previous = album();
    const source = origin;
    const from =
      flight() === undefined && !viewport().reducedMotion
        ? coverBounds(detailCover)
        : undefined;
    const to = coverBounds(source);
    batch(() => {
      setFlight(
        previous && from && to
          ? { album: previous, from, to, returning: true }
          : undefined,
      );
      setRoute('library');
      setAlbum(undefined);
    });
    queueMicrotask(() => {
      if (route() === 'library' && origin === source)
        source?.parent?.setFocus();
    });
  }

  function navigate(next: Route) {
    if (next === route()) return;
    if (next === 'library' && route() === 'album') {
      leaveAlbum();
      return;
    }
    origin = detailCover = undefined;
    batch(() => {
      setFlight(undefined);
      setAlbum(undefined);
      setRoute(next);
    });
  }
  // Back leaves a detail screen first; on the shell's root the host owns it.
  createEffect(() => {
    if (route() === 'library' || back === undefined) return;
    onCleanup(
      back.push(() => {
        navigate('library');
        return true;
      }),
    );
  });

  // The sidebar is a phone's tab bar, a TV's focus rail, or a desktop's
  // sidebar — the same three destinations, sized for the room.
  const sidebar = () => 248;
  const hasSidebar = () => family() === 'desktop';
  const tv = () => family() === 'tv';
  const insets = () =>
    family() === 'mobile' ? viewport().insets.safeArea : zeroInsets;
  const footerX = () => (hasSidebar() ? sidebar() : 0);
  const contentX = () => footerX() + insets().left;
  const contentWidth = () => viewport().width - contentX() - insets().right;
  const tabHeight = () => 76 + insets().bottom;
  const playerBottom = () => (family() === 'mobile' ? tabHeight() : 0);
  const bottomReserved = () => playerBottom() + (family() === 'tv' ? 0 : 62);
  const contentHeight = () =>
    viewport().height - insets().top - bottomReserved();

  const tabWidth = () => contentWidth() / NAV.length;
  const navRow = (item: (typeof NAV)[number], tabIndex?: () => number) => {
    const side = tabIndex === undefined;
    const active = () => route() === item.route;
    const height = side ? (tv() ? 64 : 44) : 56;
    return (
      <view
        x={tabIndex === undefined ? 0 : tabIndex() * tabWidth()}
        width={side ? sidebar() - S(4) : tabWidth()}
        height={height}
        borderRadius={side ? R.small : R.medium}
        color={active() && side ? C.raised : 0x00000000}
        display="flex"
        flexDirection={side ? 'row' : 'column'}
        flexBoundary="fixed"
        alignItems="center"
        justifyContent={side ? 'flexStart' : 'center'}
        updateLayoutOn={side ? undefined : tabWidth()}
        gap={side ? S(3) : S(1)}
        role="button"
        ariaLabel={item.label}
        onEnter={() => {
          navigate(item.route);
        }}
        onMouseClick={() => {
          navigate(item.route);
        }}
        cursorStyle="pointer"
        style={{ $focus: { color: C.accentSoft } }}
      >
        <Glyph
          name={item.glyph}
          size={side ? (tv() ? 26 : 18) : 21}
          color={active() ? C.accent : C.muted}
        />
        <text
          fontSize={side ? (tv() ? 22 : T.label) : 10}
          color={active() ? C.text : C.muted}
          letterSpacing={side ? 0 : 0.3}
        >
          {item.label}
        </text>
      </view>
    );
  };

  const topNav = () => (
    <Row gap={S(2)} scroll="none" width={viewport().width} padding={[0, S(5)]}>
      <For each={NAV}>
        {(item) => (
          <view
            width={220}
            height={72}
            borderRadius={R.medium}
            color={route() === item.route ? C.raised : 0x00000000}
            display="flex"
            flexDirection="row"
            alignItems="center"
            gap={S(3)}
            role="button"
            ariaLabel={item.label}
            autofocus={item.route === 'library' && tv()}
            onEnter={() => {
              navigate(item.route);
            }}
            onMouseClick={() => {
              navigate(item.route);
            }}
            cursorStyle="pointer"
            style={{ $focus: { color: C.accentSoft } }}
          >
            <Glyph
              name={item.glyph}
              size={24}
              color={route() === item.route ? C.accent : C.muted}
            />
            <text
              fontSize={22}
              color={route() === item.route ? C.text : C.muted}
            >
              {item.label}
            </text>
          </view>
        )}
      </For>
    </Row>
  );

  return (
    <ThemeProvider theme={galleryTheme}>
      <view
        width={viewport().width}
        height={viewport().height}
        color={C.background}
      >
        <Show when={hasSidebar()}>
          <view
            x={0}
            y={0}
            width={sidebar()}
            height={viewport().height}
            color={C.surface}
          >
            <text
              x={S(6)}
              y={S(10)}
              fontSize={family() === 'tv' ? T.title : T.headline}
              color={C.text}
            >
              Sona
            </text>
            <text
              x={S(6)}
              y={S(10) + (family() === 'tv' ? 34 : 24)}
              fontSize={family() === 'tv' ? T.body : T.caption}
              color={C.dim}
            >
              a design gallery
            </text>
            <Column
              x={S(2)}
              y={S(22)}
              width={sidebar() - S(4)}
              scroll="none"
              gap={S(1)}
            >
              <For each={NAV}>{(item) => navRow(item)}</For>
            </Column>
            <text
              x={S(6)}
              y={viewport().height - S(8)}
              fontSize={family() === 'tv' ? T.body : T.caption}
              color={C.dim}
            >
              One accent · three shells
            </text>
          </view>
        </Show>

        <view
          x={contentX()}
          y={insets().top}
          width={contentWidth()}
          height={contentHeight()}
        >
          <Show when={route() === 'library' || route() === 'album'}>
            <view
              width={contentWidth()}
              height={contentHeight()}
              hidden={route() === 'album'}
              skipFocus={route() === 'album'}
            >
              <Library
                family={family()}
                width={contentWidth()}
                height={contentHeight()}
                onOpenCreate={() => navigate('create')}
                onOpenAlbum={openAlbum}
                hiddenCover={flight()?.returning ? origin : undefined}
                topNav={tv() ? topNav() : undefined}
              />
            </view>
          </Show>
          <Show when={route() === 'watch'}>
            <Watch
              family={family()}
              topNav={tv() ? topNav() : undefined}
              width={contentWidth()}
              height={contentHeight()}
            />
          </Show>
          <Show when={route() === 'create'}>
            <ScreenTransition motion={motionDefaults()}>
              <Create
                family={family()}
                width={contentWidth()}
                height={contentHeight()}
                onDone={() => navigate('library')}
              />
            </ScreenTransition>
          </Show>
          <Show when={album()} keyed>
            {(selected) => (
              <ScreenTransition
                motion={
                  flight()?.returning === false
                    ? { type: 'fade' }
                    : motionDefaults()
                }
              >
                <AlbumScreen
                  album={selected}
                  family={family()}
                  x={contentX()}
                  width={contentWidth()}
                  height={contentHeight()}
                  hideCover={flight()?.returning === false}
                  onCoverLayout={landCover}
                  onBack={leaveAlbum}
                />
              </ScreenTransition>
            )}
          </Show>
          <Show when={route() === 'settings'}>
            <ScreenTransition motion={motionDefaults()}>
              <SettingsScreen
                family={family()}
                topNav={tv() ? topNav() : undefined}
                x={contentX()}
                width={contentWidth()}
                height={contentHeight()}
              />
            </ScreenTransition>
          </Show>
          <Show when={route() === 'performance'}>
            <ScreenTransition motion={motionDefaults()}>
              <Performance
                family={family()}
                topNav={tv() ? topNav() : undefined}
                width={contentWidth()}
                height={contentHeight()}
              />
            </ScreenTransition>
          </Show>
        </view>

        <Show when={pending()} keyed>
          {(current) => (
            <Cover
              album={current.album}
              size={current.from.width}
              x={current.from.x}
              y={current.from.y}
              zIndex={600}
            />
          )}
        </Show>
        <Show when={moving()} keyed>
          {(current) => (
            <SharedElementFlight
              from={current.from}
              to={current.to}
              zIndex={600}
              onDone={() => {
                if (flight()?.to === current.to) setFlight(undefined);
              }}
            >
              <Cover
                album={current.album}
                size={current.from.width}
                radius={
                  ((current.returning || !tv() ? R.medium : R.large) *
                    current.from.width) /
                  current.to.width
                }
              />
            </SharedElementFlight>
          )}
        </Show>

        <Show when={family() !== 'tv'}>
          {/* The player stays with the shell: the same track whatever screen. */}
          <view
            x={footerX()}
            y={viewport().height - playerBottom() - 62}
            width={viewport().width - footerX()}
            height={62}
            color={C.surface}
          >
            <view
              x={0}
              y={0}
              width={viewport().width - footerX()}
              height={1}
              color={C.lineSoft}
            />
            <view
              x={insets().left + 16}
              y={10}
              width={40}
              height={40}
              borderRadius={R.small}
              clipping
            >
              <view
                width={40}
                height={40}
                linearGradient={{
                  colors: [0x2b3a67ff, 0x0d1220ff],
                  angle: 135,
                  stops: [0, 1],
                }}
              />
            </view>
            <text
              x={insets().left + 68}
              y={14}
              fontSize={T.caption}
              color={C.text}
            >
              Carriage Return
            </text>
            <text x={insets().left + 68} y={32} fontSize={10} color={C.muted}>
              Mira Vale
            </text>
            <view
              x={insets().left + contentWidth() - 52}
              y={14}
              width={34}
              height={34}
              borderRadius={17}
              border={{ width: 1, color: C.line }}
              display="flex"
              alignItems="center"
              justifyContent="center"
              onEnter={() => undefined}
              onMouseClick={() => undefined}
              cursorStyle="pointer"
            >
              <Glyph name="play" size={12} color={C.text} />
            </view>
            <view
              x={insets().left + 16}
              y={56}
              width={contentWidth() - 32}
              height={2}
              borderRadius={1}
              color={C.lineSoft}
            />
            <view
              x={insets().left + 16}
              y={56}
              width={(contentWidth() - 32) * 0.32}
              height={2}
              borderRadius={1}
              color={C.accent}
            />
          </view>
        </Show>

        <Show when={family() === 'mobile'}>
          <view
            x={0}
            y={viewport().height - tabHeight()}
            width={viewport().width}
            height={tabHeight()}
            color={C.surface}
          >
            <view
              x={0}
              y={0}
              width={viewport().width}
              height={1}
              color={C.lineSoft}
            />
            <view x={insets().left} y={6} width={contentWidth()} height={56}>
              <For each={NAV}>{(item, index) => navRow(item, index)}</For>
            </view>
          </view>
        </Show>
      </view>
    </ThemeProvider>
  );
}
