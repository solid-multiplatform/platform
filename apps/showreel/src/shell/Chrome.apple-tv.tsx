/**
 * tvOS: the tab bar along the top (HIG, Tab bars: tvOS). Moving focus along
 * it shows each tab's content; Menu (Back) from the content returns focus to
 * the tab bar, and Menu on the tab bar leaves to the Home screen, as the
 * system does, without asking.
 */
import type { JSX } from 'solid-js';
import { Column } from '@solid-multiplatform/platform/app';
import type { ElementNode } from '@solid-multiplatform/platform';
import { RouteOutlet } from './RouteOutlet';
import { TopTabBar, type TopTabBarMetrics } from './TopTabBar';
import { useRouter } from './router';

export const backAtRoot = 'exit';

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
    <Column id="frame" ref={frame} gap={0} flexBoundary="fixed">
      <TopTabBar metrics={bar} />
      <RouteOutlet onBack={contentBack} />
    </Column>
  );
}
