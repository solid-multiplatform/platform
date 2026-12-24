import { createMemo, For, type JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import type { NodeStyles } from '../core/intrinsicTypes.js';
import { useTheme } from '../sdk/theme.jsx';
import type { Rect } from '../sdk/input.js';
import { Column } from './Column.jsx';
import { Popover, type PopoverPlacement } from './Popover.jsx';
import { OVERLAY_GAP, overlayRoom } from './utils/overlayRoom.js';
import { supportsTouchScroll } from './utils/touchScroll.js';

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
  const theme = () => useTheme();
  // Rows are quiet until they are reached: the focused row takes the app's
  // selection tint, the way every other list in the framework does, instead
  // of a solid accent block under the label. A style is read once, when the
  // menu opens.
  const itemStyle = (): NodeStyles => ({
    color: 0x00000000,
    $focus: { color: theme().colors.selection },
  });
  const disabledStyle: NodeStyles = { color: 0x00000000 };
  // A ten-foot menu is larger than a pointer menu; the box, rows and type
  // scale together so the same items stay readable across the room. Every
  // host that moves by focus rather than direct manipulation is ten-foot,
  // the PS4's pointer-only console as much as a remote's TV.
  const tv = !supportsTouchScroll();
  const rowHeight = tv ? 72 : 56;
  const fontSize = tv ? 30 : 22;
  const maxPanel = tv ? 640 : 480;
  // The panel and its rows are one width, never wider than the room the
  // popover is kept in. Both follow the viewport, and change only when it
  // does.
  const width = createMemo(() =>
    Math.max(
      0,
      Math.min(tv ? 420 : 280, overlayRoom().width - 2 * OVERLAY_GAP),
    ),
  );
  // The panel never grows past its cap or the room's height: the rows past
  // it are clipped and the list scrolls inside the panel (focus keeps the
  // selected row visible).
  const rows = createMemo(() =>
    Math.max(
      1,
      Math.min(
        props.items.length,
        Math.floor(
          (Math.min(maxPanel, overlayRoom().height - 2 * OVERLAY_GAP) - 16) /
            rowHeight,
        ),
      ),
    ),
  );
  // How the list moves inside its window. A pointer or touch host drags it
  // and reveals the focused row in the window (the scroll engine measures
  // the window, the clipping view). A TV keeps the focused row on the
  // screen's centre line, clamped at both ends of the list, as Android TV's
  // Leanback lists do. That line is the screen's, not the window's: it holds
  // because a scrolling TV menu's window is eight 72-unit rows (576), which
  // always contains the centre row of a 720- or 1080-unit screen. The
  // position does not depend on which rows the renderer reports as on
  // screen, nor on stepping one row at a time from the top: a select opens
  // on its current value.
  const scroll = tv ? 'center' : 'touch';
  let list: ElementNode | undefined;
  return (
    <Popover
      visible={props.visible}
      anchor={props.anchor}
      placement={props.placement}
      label={props.label ?? 'Menu'}
      role="menu"
      width={width()}
      height={rows() * rowHeight + 16}
      initialFocus={() => list}
      onRequestClose={props.onRequestClose}
    >
      {/* The list's window: as many rows as the panel shows. The list in it
          is as long as its items and scrolls; the window clips it. */}
      <view
        x={0}
        y={8}
        width={width()}
        height={rows() * rowHeight}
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
                if (item.disabled) return;
                item.onSelect?.();
                props.onRequestClose?.();
              };
              return (
                <view
                  width={width()}
                  height={rowHeight}
                  style={
                    /* @once */ item.disabled ? disabledStyle : itemStyle()
                  }
                  skipFocus={item.disabled}
                  role="menuitem"
                  ariaLabel={item.label}
                  ariaDisabled={item.disabled}
                  onEnter={select}
                  onMouseClick={select}
                >
                  {/* Always present: a conditional child leaves an empty text
                      placeholder in the scene, and the bar costs nothing. */}
                  <view
                    skipFocus
                    x={7}
                    y={rowHeight / 2 - 9}
                    width={4}
                    height={18}
                    borderRadius={2}
                    color={theme().colors.primary}
                    alpha={item.checked ? 1 : 0}
                  />
                  <text
                    x={22}
                    y={tv ? 22 : 16}
                    width={width() - 40}
                    contain="width"
                    fontSize={fontSize}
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
