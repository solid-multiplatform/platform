/**
 * tvOS's tab bar: text tabs centred along the top of the screen. Moving
 * focus along it shows that tab's content, as the system tab bar does, and
 * Menu (Back) from the content returns focus to it (Chrome.apple-tv.tsx).
 */
import { For, type JSX } from 'solid-js';
import { Row } from '@solid-multiplatform/platform/app';
import { NavItem, tabs, useActiveSelection, useNav } from './nav';

export interface TopTabBarMetrics {
  /** The bar's height and its distance from the top of the screen. */
  height: number;
  top: number;
}

export function TopTabBar(props: {
  metrics: TopTabBarMetrics;
  onBack?: () => boolean;
}): JSX.Element {
  const select = useActiveSelection();
  const nav = useNav();
  return (
    <Row
      id="nav"
      ref={select}
      role="navigation"
      ariaLabel="Navigation"
      height={props.metrics.height}
      marginTop={props.metrics.top}
      gap={0}
      justifyContent="center"
      flexBoundary="fixed"
      onSelectedChanged={(at) => {
        const tab = tabs[at];
        if (tab !== undefined && tab.id !== nav.active()) nav.select(tab.id);
      }}
      onBack={props.onBack}
    >
      <For each={tabs}>
        {(tab) => (
          <NavItem
            tab={tab}
            layout="label"
            icon={0}
            height={props.metrics.height}
          />
        )}
      </For>
    </Row>
  );
}
