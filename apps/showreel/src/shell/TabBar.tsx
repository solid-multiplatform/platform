/**
 * A bottom navigation bar: the destinations share the width equally, icon
 * over label. Its height and icon size are the platform's, passed by the
 * Chrome variant that uses it with their source. The bar applies the bottom
 * safe-area inset the shell leaves to it (`aboveBottomBar`): its surface
 * reaches the screen's edge under the home indicator or gesture bar, and its
 * destinations stay above, as UITabBar and Material's navigation bar do.
 */
import { For, type JSX } from 'solid-js';
import { keyboard, useInsets } from '@solid-multiplatform/platform';
import { Row, useTheme } from '@solid-multiplatform/platform/app';
import { NavItem, tabs, useActiveSelection } from './nav';

export interface TabBarMetrics {
  /** The bar's height. */
  height: number;
  /** The icon's size. */
  icon: number;
}

export function TabBar(props: { metrics: TabBarMetrics }): JSX.Element {
  const theme = () => useTheme();
  const select = useActiveSelection();
  const insets = useInsets();
  // An open keyboard already covers the home indicator: the Screen keeps
  // the bar above the keyboard, so the bar adds no inset of its own then.
  const below = () => Math.max(0, insets.safeArea().bottom - keyboard().height);
  return (
    <Row
      id="nav"
      ref={select}
      role="navigation"
      ariaLabel="Navigation"
      height={props.metrics.height + below()}
      gap={0}
      flexBoundary="fixed"
      flexCrossBoundary="fixed"
      color={theme().colors.surface}
    >
      <For each={tabs}>
        {(tab) => (
          <NavItem
            tab={tab}
            layout="stacked"
            icon={props.metrics.icon}
            height={props.metrics.height}
            flexGrow={1}
          />
        )}
      </For>
    </Row>
  );
}
