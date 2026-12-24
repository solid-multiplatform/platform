/**
 * Desktop windows: a navigation pane at the leading edge, compact (icons)
 * below the expanded width class and open (icons and labels) at it, as
 * WinUI's NavigationView does in LeftCompact and Left mode; a macOS sidebar
 * sits in the same place. No desktop platform puts a tab bar at the bottom.
 *
 * In a borderless window (`desktop.titleBar` custom or hidden) the scene
 * draws the framework's title bar beside the screen; it publishes its
 * height as an inset, so `Screen` keeps the content below it.
 */
import { Show, useContext, type JSX } from 'solid-js';
import {
  HostScope,
  Row,
  useBreakpoint,
} from '@solid-multiplatform/platform/app';
import { Portal, TitleBar } from '@solid-multiplatform/platform/primitives';
import { NavRail, type NavRailMetrics } from './NavRail';
import { RouteOutlet } from './RouteOutlet';

export const backAtRoot = 'exit';

/**
 * WinUI NavigationView: compact pane 48 epx, open pane 320 epx, 40 epx
 * items, 20 epx glyphs.
 */
const pane: NavRailMetrics = {
  collapsed: 48,
  expanded: 320,
  item: 40,
  icon: 20,
  collapsedLayout: 'icon',
};

export function Chrome(): JSX.Element {
  const width = useBreakpoint;
  const chrome = useContext(HostScope)?.chrome;
  return (
    <>
      <Row id="frame" gap={0} flexBoundary="fixed" flexCrossBoundary="fixed">
        <NavRail metrics={pane} expanded={width() === 'expanded'} />
        <RouteOutlet />
      </Row>
      <Show when={chrome !== undefined && chrome.mode !== 'native'}>
        <Portal>
          <TitleBar title="Showreel" />
        </Portal>
      </Show>
    </>
  );
}
