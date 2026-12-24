/**
 * TV (Roku, Android TV, Tizen, webOS, Vizio, PS4): a rail of icons at the
 * leading edge, as Google TV and Roku channels have. While the rail holds
 * focus a label panel beside it slides in by `x` and fades in by `alpha`
 * over a scrim: it is a sibling laid over the content, not a wider rail, so
 * the content never reflows and only props Roku animates on its render
 * thread move. Back from the content returns focus to the rail; Back on the
 * rail goes Home, and at Home asks to exit.
 *
 * Title-safe margins are the framework's (the overscan floor `Screen`
 * applies), not this file's.
 */
import { For, createSignal, type JSX } from 'solid-js';
import { Column, useTheme } from '@solid-multiplatform/platform/app';
import type { ElementNode } from '@solid-multiplatform/platform';
import { Frame } from './Frame';
import { NavRail, type NavRailMetrics } from './NavRail';
import { RouteOutlet } from './RouteOutlet';
import { useRouter } from './router';
import { navId, tabs, useNav } from './nav';

export const backAtRoot = 'confirm-exit';

/**
 * The collapsed rail is 96 units of the 1920 stage (48 dp on Android TV's
 * 960 dp-wide screen); destinations are 72 units with 40-unit icons. The
 * label panel is wide enough for the longest label at the theme's label
 * size.
 */
const rail: NavRailMetrics = {
  collapsed: 96,
  expanded: 96,
  item: 72,
  icon: 40,
  collapsedLayout: 'icon',
};
const panel = 280;

export function Chrome(): JSX.Element {
  const router = useRouter();
  const nav = useNav();
  const theme = () => useTheme();
  const [open, setOpen] = createSignal(false);
  let frame: ElementNode | undefined;

  // Back from the content: a pushed screen pops (the screen history takes
  // it); at a tab's root, focus returns to the rail.
  const contentBack = () => {
    if (router.depth() > 0) return false;
    frame?.children[0]?.setFocus();
    return true;
  };
  // Back on the rail: Home (its destination takes focus, as the rail's
  // highlight must name the screen shown), then the screen history's root
  // policy.
  const railBack = () => {
    if (nav.active() === 'home' && router.depth() === 0) return false;
    router.tab('home', true);
    frame?.searchChildrenById(navId('home'))?.setFocus();
    return true;
  };

  return (
    <Frame direction="row" ref={(node) => (frame = node)}>
      <NavRail
        metrics={rail}
        expanded={false}
        onBack={railBack}
        onFocusChanged={setOpen}
      />
      <RouteOutlet onBack={contentBack} />
      <view
        id="nav.scrim"
        flexItem={false}
        skipFocus
        x={rail.collapsed}
        color={theme().colors.overlay}
        alpha={open() ? 1 : 0}
        transition={{ alpha: true }}
      />
      <Column
        id="nav.labels"
        flexItem={false}
        skipFocus
        width={panel}
        x={open() ? rail.collapsed : rail.collapsed - theme().spacing(6)}
        alpha={open() ? 1 : 0}
        transition={{ x: true, alpha: true }}
        gap={0}
        padding={[theme().spacing(4), 0]}
        color={theme().colors.surface}
        flexBoundary="fixed"
      >
        <For each={tabs}>
          {(tab) => (
            <view display="flex" alignItems="center" height={rail.item}>
              <text
                skipFocus
                fontSize={theme().typography.label}
                fontWeight={nav.active() === tab.id ? 700 : 400}
                color={
                  nav.active() === tab.id
                    ? theme().colors.text
                    : theme().colors.textMuted
                }
              >
                {tab.label}
              </text>
            </view>
          )}
        </For>
      </Column>
    </Frame>
  );
}
