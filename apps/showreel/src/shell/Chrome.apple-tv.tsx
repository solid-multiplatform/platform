/**
 * tvOS: the tab bar along the top (HIG, Tab bars: tvOS). Moving focus along
 * it shows each tab's content; Menu (Back) from the content returns focus to
 * the tab bar, and Menu on the tab bar leaves to the Home screen, as the
 * system does, without asking.
 *
 * The bar's place is fixed by the system: its top edge is 46 pt from the top
 * of the screen, inside the 60 pt top inset the host publishes for overscan
 * (HIG, Layout: tvOS). So the Screen keeps the content clear of the other
 * three edges only; the content starts below the bar, which is below the
 * inset.
 */
import type { JSX } from 'solid-js';
import type { ElementNode } from '@solid-multiplatform/platform';
import { Frame } from './Frame';
import { RouteOutlet } from './RouteOutlet';
import { TopTabBar, type TopTabBarMetrics } from './TopTabBar';
import { useRouter } from './router';
import { belowTopBar } from './nav';

export const backAtRoot = 'exit';
export const safeAreaEdges = () => belowTopBar;

/** HIG tvOS tab bar: 68 pt tall, its top 46 pt from the top of the screen. */
const bar: TopTabBarMetrics = { height: 68, top: 46 };

export function Chrome(): JSX.Element {
  const router = useRouter();
  let frame: ElementNode | undefined;
  const contentBack = () => {
    if (router.depth() > 0) return false;
    frame?.children[0]?.setFocus();
    return true;
  };
  return (
    <Frame direction="column" ref={(node) => (frame = node)}>
      <TopTabBar metrics={bar} />
      <RouteOutlet onBack={contentBack} />
    </Frame>
  );
}
