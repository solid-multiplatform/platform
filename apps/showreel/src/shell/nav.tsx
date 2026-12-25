/**
 * What every navigation chrome shares: the destinations, which one is
 * active, and the one way to switch. The chrome components (TabBar, NavRail,
 * TopTabBar) draw them; the Chrome variants place them (design 4.3).
 */
import { createEffect, createSignal, type Component, type JSX } from 'solid-js';
import type { Edge, ElementNode } from '@solid-multiplatform/platform';
import { IconImage } from '@solid-multiplatform/platform/primitives';
import { useTheme } from '@solid-multiplatform/platform/app';
import {
  focusPath,
  isFocusVisible,
} from '@solid-multiplatform/platform/focusManager';
import { tabs, type TabDef, type TabId } from '../routes';
import { useRouter } from './router';

export { tabs, type TabDef, type TabId };

/**
 * One platform family's navigation: the frame (navigation chrome and the
 * route outlet) and what Back does at the root.
 */
export interface ChromeVariant {
  Chrome: Component;
  /** `confirm-exit` where a remote's Back would otherwise leave at once. */
  backAtRoot: 'exit' | 'confirm-exit';
  /**
   * The safe-area edges the shell's Screen keeps clear, when not all four:
   * a bottom bar applies the bottom inset itself, so its surface reaches
   * the edge of the screen under the home indicator or gesture bar; tvOS's
   * tab bar sits where the system puts it, inside the top inset.
   */
  safeAreaEdges?: () => readonly Edge[] | undefined;
}

/** The Screen's edges for a chrome with a bar at the bottom. */
export const aboveBottomBar: readonly Edge[] = ['top', 'left', 'right'];

/** The Screen's edges for a chrome with a bar at a fixed place at the top. */
export const belowTopBar: readonly Edge[] = ['left', 'right', 'bottom'];

/** The stable id of a destination in the chrome. */
export const navId = (tab: TabId): string => 'nav.' + tab;

/** Whether focus is in the navigation chrome (the node with id `nav`). */
export const focusInChrome = (): boolean =>
  focusPath().some((node) => node.id === 'nav');

/**
 * A destination's icon, tinted for the item's state: the theme's text colour
 * on a plain item, the colour drawn on the focus fill when it has focus.
 */
export function NavIcon(props: {
  tab: TabDef;
  size: number;
  active: boolean;
  focused: boolean;
}): JSX.Element {
  const theme = () => useTheme();
  return (
    <IconImage
      name={props.tab.icon}
      size={props.size}
      color={
        props.focused
          ? theme().colors.onPrimary
          : props.active
            ? theme().colors.text
            : theme().colors.textMuted
      }
    />
  );
}

/**
 * Keeps a navigation container's selection on the active destination, so
 * focus entering it lands there. Set on the node rather than as a prop: a
 * Row or Column given `selected` when it is created scrolls to it.
 */
export function useActiveSelection(): (node: ElementNode) => void {
  const nav = useNav();
  return (node) => {
    createEffect(() => {
      const at = tabs.findIndex((tab) => tab.id === nav.active());
      if (at >= 0) node.selected = at;
    });
  };
}

/**
 * The active destination and the one way to switch. Choosing the active
 * destination again returns to its root, as a tab bar does.
 */
export function useNav(): {
  active: () => TabId | undefined;
  select(tab: TabId): void;
} {
  const router = useRouter();
  return {
    active: () => router.activeTab(),
    select(tab) {
      if (router.activeTab() !== tab) router.tab(tab);
      else if (
        router.depth() > 0 ||
        router.current().def.pattern !== tabRoot(tab)
      )
        router.tab(tab, true);
    },
  };
}

const tabRoot = (tab: TabId): string =>
  tabs.find((def) => def.id === tab)?.path ?? '/';

/**
 * How a destination is drawn: icon over label (a navigation bar, a Material
 * rail), icon beside label (an expanded rail), icon alone (a compact pane)
 * or label alone (a tvOS tab).
 */
export type NavItemLayout = 'stacked' | 'inline' | 'icon' | 'label';

export interface NavItemProps {
  tab: TabDef;
  layout: NavItemLayout;
  /** The icon's size, from the variant's cited metrics. */
  icon: number;
  height: number;
  width?: number;
  flexGrow?: number;
}

/**
 * One destination. Enter, a click and a tap select it. The focus fill is
 * drawn only while the host's policy draws focus (always on a TV; after a
 * key elsewhere), so a touch or pointer host shows the active indicator and
 * nothing else.
 */
export function NavItem(props: NavItemProps): JSX.Element {
  const nav = useNav();
  const theme = () => useTheme();
  const [focused, setFocused] = createSignal(false);
  const active = () => nav.active() === props.tab.id;
  const lit = () => focused() && isFocusVisible();
  const stacked = () => props.layout === 'stacked';
  return (
    <view
      id={navId(props.tab.id)}
      role="tab"
      ariaLabel={props.tab.label}
      ariaSelected={active()}
      display="flex"
      flexDirection={stacked() ? 'column' : 'row'}
      alignItems="center"
      // Items with a width centre their content; a tvOS tab is as wide as
      // its label.
      justifyContent={
        props.layout === 'inline' || props.layout === 'label'
          ? 'flexStart'
          : 'center'
      }
      gap={stacked() ? theme().spacing(1) : theme().spacing(3)}
      padding={
        stacked() || props.layout === 'icon' ? 0 : [0, theme().spacing(4)]
      }
      width={props.width}
      height={props.height}
      flexGrow={props.flexGrow}
      borderRadius={theme().radius.large}
      color={
        lit()
          ? theme().colors.focus
          : active()
            ? theme().colors.surfaceRaised
            : 0x00000000
      }
      cursorStyle="pointer"
      onFocusChanged={setFocused}
      onEnter={() => {
        nav.select(props.tab.id);
        return true;
      }}
    >
      {props.layout !== 'label' ? (
        <NavIcon
          tab={props.tab}
          size={props.icon}
          active={active()}
          focused={lit()}
        />
      ) : null}
      {props.layout !== 'icon' ? (
        <text
          skipFocus
          fontSize={theme().typography.label}
          fontWeight={active() ? 700 : 400}
          color={
            lit()
              ? theme().colors.onPrimary
              : active()
                ? theme().colors.text
                : theme().colors.textMuted
          }
        >
          {props.tab.label}
        </text>
      ) : null}
    </view>
  );
}
