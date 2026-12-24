/**
 * A vertical navigation rail at the leading edge: collapsed (icons, with or
 * without labels under them) or expanded (icon beside label). Its widths,
 * item height and icon size are the platform's, passed by the Chrome variant
 * that uses it with their source.
 */
import { For, type JSX } from 'solid-js';
import { Column, useTheme } from '@solid-multiplatform/platform/app';
import { NavItem, tabs, useActiveSelection, type NavItemLayout } from './nav';

export interface NavRailMetrics {
  /** The rail's width when collapsed and when expanded. */
  collapsed: number;
  expanded: number;
  /** A destination's height. */
  item: number;
  /** The icon's size. */
  icon: number;
  /** How a destination is drawn while the rail is collapsed. */
  collapsedLayout: Extract<NavItemLayout, 'stacked' | 'icon'>;
}

export function NavRail(props: {
  metrics: NavRailMetrics;
  expanded: boolean;
  /** Back while the rail has focus, before the screen history sees it. */
  onBack?: () => boolean;
  /** Focus entered (true) or left (false) the rail. */
  onFocusChanged?: (has: boolean) => void;
}): JSX.Element {
  const theme = () => useTheme();
  const select = useActiveSelection();
  const width = () =>
    props.expanded ? props.metrics.expanded : props.metrics.collapsed;
  const inset = () => theme().spacing(2);
  return (
    <Column
      id="nav"
      ref={select}
      role="navigation"
      ariaLabel="Navigation"
      width={width()}
      gap={0}
      padding={[theme().spacing(4), inset()]}
      flexBoundary="fixed"
      color={theme().colors.surface}
      onBack={props.onBack}
      onFocusChanged={props.onFocusChanged}
    >
      <For each={tabs}>
        {(tab) => (
          <NavItem
            tab={tab}
            layout={props.expanded ? 'inline' : props.metrics.collapsedLayout}
            icon={props.metrics.icon}
            width={width() - 2 * inset()}
            height={props.metrics.item}
          />
        )}
      </For>
    </Column>
  );
}
