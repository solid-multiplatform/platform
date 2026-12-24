import { createMemo, For, type JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import type { NodeStyles } from '../core/intrinsicTypes.js';
import { useThemeAccessor } from '../sdk/theme.jsx';
import type { Rect } from '../sdk/input.js';
import { Column } from './Column.jsx';
import { Popover, type PopoverPlacement } from './Popover.jsx';
import { OVERLAY_GAP, overlayRoom } from './utils/overlayRoom.js';
import { supportsTouchScroll } from './utils/touchScroll.js';

/** The most rows a menu shows before its list scrolls. */
const MAX_ROWS = 8;

export interface MenuItem {
  label: string;
  onSelect?(): void;
  disabled?: boolean;
  /** Drawn in the destructive colour; a context menu puts these last. */
  destructive?: boolean;
  /** The current choice of a select: marked with an accent bar. */
  checked?: boolean;
}

export interface MenuProps {
  visible: boolean | (() => boolean);
  anchor: Rect | (() => Rect);
  items: MenuItem[];
  label?: string;
  placement?: PopoverPlacement;
  /**
   * Index of the item focus opens on: the current choice of a select. The
   * first item that is not disabled when omitted or disabled itself.
   */
  selected?: number;
  onRequestClose?(): void;
  children?: JSX.Element;
}

/**
 * List of actions anchored to a control. This is the Flutter `PopupMenuButton`
 * / Radix DropdownMenu shape: Up and Down move between the rows, each row
 * activates on Enter, click or touch, and selecting an item closes the menu.
 * A disabled row is passed over.
 */
export function Menu(props: MenuProps): JSX.Element {
  // The menu is drawn at the window's origin: its sizes are in window units.
  const theme = useThemeAccessor('window');
  // Rows are quiet until they are reached: the focused row takes the app's
  // selection tint, the way every other list in the framework does, instead
  // of a solid accent block under the label.
  const itemStyle = (): NodeStyles => ({
    color: 0x00000000,
    $focus: { color: theme().colors.selection },
  });
  const disabledStyle: NodeStyles = { color: 0x00000000 };
  // Rows, type and width are the UI family's: a ten-foot menu is larger
  // than a pointer menu, and both grow with the OS text size.
  const rowHeight = () => theme().metrics.rowHeight;
  const fontSize = () => theme().typography.body;
  // The label's inset from the row's edges; the checked row's bar sits in
  // the leading one.
  const inset = () => Math.round(rowHeight() * 0.3);
  const bar = () => Math.max(2, Math.round(rowHeight() / 18));
  // Space above and below the list inside the panel.
  const pad = () => theme().spacing(2);
  // The panel and its rows are one width, never wider than the room the
  // popover is kept in.
  const width = createMemo(() =>
    Math.max(
      0,
      Math.min(
        theme().metrics.menuWidth,
        overlayRoom().width - 2 * OVERLAY_GAP,
      ),
    ),
  );
  // The panel never grows past eight rows or the room's height: the rows
  // past it are clipped and the list scrolls inside the panel (focus keeps
  // the selected row visible).
  const rows = createMemo(() =>
    Math.max(
      1,
      Math.min(
        props.items.length,
        Math.floor(
          (Math.min(
            MAX_ROWS * rowHeight() + 2 * pad(),
            overlayRoom().height - 2 * OVERLAY_GAP,
          ) -
            2 * pad()) /
            rowHeight(),
        ),
      ),
    ),
  );
  // How the list moves inside its window. A pointer or touch host drags it
  // and reveals the focused row in the window (the scroll engine measures
  // the window, the clipping view). A host that moves by focus alone (a
  // TV, the PS4) keeps the focused row on the screen's centre line, clamped
  // at both ends of the list, as Android TV's Leanback lists do. That line
  // is the screen's, not the window's: it holds because a scrolling TV
  // menu's window is eight 72-unit rows (576), which always contains the
  // centre row of a 720- or 1080-unit screen. The position does not depend
  // on which rows the renderer reports as on screen, nor on stepping one
  // row at a time from the top: a select opens on its current value.
  const scroll = supportsTouchScroll() ? 'touch' : 'center';
  let list: ElementNode | undefined;
  return (
    <Popover
      visible={props.visible}
      anchor={props.anchor}
      placement={props.placement}
      label={props.label ?? 'Menu'}
      role="menu"
      width={width()}
      height={rows() * rowHeight() + 2 * pad()}
      initialFocus={() => list}
      onRequestClose={props.onRequestClose}
    >
      {/* The list's window: as many rows as the panel shows. The list in it
          is as long as its items and scrolls; the window clips it. */}
      <view
        x={0}
        y={pad()}
        width={width()}
        height={rows() * rowHeight()}
        clipping
        forwardFocus={0}
      >
        <Column
          ref={(node) => {
            list = node;
          }}
          x={0}
          y={0}
          width={width()}
          gap={0}
          scroll={scroll}
          selected={props.selected ?? 0}
          role="none"
        >
          <For each={props.items}>
            {(item) => {
              const select = () => {
                if (item.disabled) return true;
                item.onSelect?.();
                props.onRequestClose?.();
                return true;
              };
              return (
                <view
                  width={width()}
                  height={rowHeight()}
                  style={
                    /* @once */ item.disabled ? disabledStyle : itemStyle()
                  }
                  skipFocus={item.disabled}
                  role="menuitem"
                  ariaLabel={item.label}
                  ariaDisabled={item.disabled}
                  onEnter={select}
                >
                  {/* Always present: a conditional child leaves an empty text
                      placeholder in the scene, and the bar costs nothing. */}
                  <view
                    skipFocus
                    x={Math.round((inset() - bar()) / 2)}
                    y={Math.round((rowHeight() * 3) / 8)}
                    width={bar()}
                    height={Math.round(rowHeight() / 4)}
                    borderRadius={bar() / 2}
                    color={theme().colors.primary}
                    alpha={item.checked ? 1 : 0}
                  />
                  <text
                    x={inset()}
                    y={Math.round((rowHeight() - fontSize()) / 2)}
                    width={width() - 2 * inset()}
                    contain="width"
                    maxLines={1}
                    fontSize={fontSize()}
                    color={
                      item.disabled
                        ? theme().colors.textMuted
                        : item.destructive
                          ? theme().colors.danger
                          : theme().colors.text
                    }
                  >
                    {item.label}
                  </text>
                </view>
              );
            }}
          </For>
        </Column>
      </view>
      {props.children}
    </Popover>
  );
}
