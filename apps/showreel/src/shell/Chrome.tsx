/**
 * The shared chrome (web, Android): Material 3 adaptive navigation. A
 * compact window has the navigation bar at the bottom, a medium one the
 * collapsed rail, an expanded one the rail with labels
 * (m3.material.io/components/navigation-bar, /navigation-rail).
 */
import { Match, Switch, type JSX } from 'solid-js';
import { useBreakpoint } from '@solid-multiplatform/platform/app';
import { Frame } from './Frame';
import { NavRail, type NavRailMetrics } from './NavRail';
import { RouteOutlet } from './RouteOutlet';
import { TabBar, type TabBarMetrics } from './TabBar';
import { aboveBottomBar } from './nav';

export const backAtRoot = 'exit';
export const safeAreaEdges = () =>
  useBreakpoint() === 'compact' ? aboveBottomBar : undefined;

/** Material 3 navigation bar: 80 dp tall, 24 dp icons. */
const bar: TabBarMetrics = { height: 80, icon: 24 };

/**
 * Material 3 navigation rail: 80 dp wide with labels under 24 dp icons,
 * 56 dp destinations; expanded, 240 dp with labels beside the icons.
 */
const rail: NavRailMetrics = {
  collapsed: 80,
  expanded: 240,
  item: 56,
  icon: 24,
  collapsedLayout: 'stacked',
};

export function Chrome(): JSX.Element {
  const width = useBreakpoint;
  return (
    <Switch>
      <Match when={width() === 'compact'}>
        <Frame direction="column">
          <RouteOutlet />
          <TabBar metrics={bar} />
        </Frame>
      </Match>
      <Match when={width() !== 'compact'}>
        <Frame direction="row">
          <NavRail metrics={rail} expanded={width() === 'expanded'} />
          <RouteOutlet />
        </Frame>
      </Match>
    </Switch>
  );
}
