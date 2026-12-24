/**
 * A bottom navigation bar: the destinations share the width equally, icon
 * over label. Its height and icon size are the platform's, passed by the
 * Chrome variant that uses it with their source.
 */
import { For, type JSX } from 'solid-js';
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
  return (
    <Row
      id="nav"
      ref={select}
      role="navigation"
      ariaLabel="Navigation"
      height={props.metrics.height}
      gap={0}
      flexBoundary="fixed"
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
