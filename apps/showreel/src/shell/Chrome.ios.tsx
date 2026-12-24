/**
 * iOS: the tab bar at the bottom in every orientation, as UITabBar does on
 * iPhone (HIG, Tab bars). An iPad sidebar waits for `useUiFamily()`
 * (primitives-u03).
 */
import type { JSX } from 'solid-js';
import { Column } from '@solid-multiplatform/platform/app';
import { RouteOutlet } from './RouteOutlet';
import { TabBar, type TabBarMetrics } from './TabBar';
import { aboveBottomBar } from './nav';

export const backAtRoot = 'exit';
export const safeAreaEdges = () => aboveBottomBar;

/** HIG tab bar: 49 pt tall (above the home indicator), 25 pt glyphs. */
const bar: TabBarMetrics = { height: 49, icon: 25 };

export function Chrome(): JSX.Element {
  return (
    <Column id="frame" gap={0} flexBoundary="fixed">
      <RouteOutlet />
      <TabBar metrics={bar} />
    </Column>
  );
}
