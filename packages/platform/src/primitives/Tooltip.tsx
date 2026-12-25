import {
  createSignal,
  onCleanup,
  Show,
  type Accessor,
  type JSX,
} from 'solid-js';
import type { Rect } from '../sdk/input.js';
import { useThemeAccessor } from '../sdk/theme.jsx';
import { Portal } from './portal.jsx';
import { OVERLAY_GAP, overlayRoom } from './utils/overlayRoom.js';

/** Handlers a control spreads to show a tooltip the way Apple describes. */
export interface TooltipTrigger {
  onPointerEnter(): void;
  onPointerLeave(): void;
  onFocus(): void;
  onBlur(): void;
  onKeyPress(event: { key: string }): boolean;
}

/**
 * Hover/focus behaviour for a tooltip: shown after `delay` ms of hover,
 * immediately on keyboard focus, hidden when the pointer or focus leaves, and
 * dismissed with Escape. There is no auto-hide timer: while the tooltip is
 * visible the scene schedules nothing.
 *
 * ```tsx
 * const tip = createTooltip();
 * <view {...tip.trigger} />
 * <Tooltip visible={tip.visible} anchor={...} label="..." />
 * ```
 */
export function createTooltip(options: { delay?: number } = {}): {
  visible: Accessor<boolean>;
  trigger: TooltipTrigger;
} {
  const delay = options.delay ?? 500;
  const [visible, setVisible] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const show = () => {
    if (visible() || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      setVisible(true);
    }, delay);
  };
  const showNow = () => {
    clear();
    setVisible(true);
  };
  const hide = () => {
    clear();
    setVisible(false);
  };
  onCleanup(clear);
  return {
    visible,
    trigger: {
      onPointerEnter: show,
      onPointerLeave: hide,
      onFocus: showNow,
      onBlur: hide,
      onKeyPress(event) {
        if (event.key !== 'Escape' || !visible()) return false;
        hide();
        return true;
      },
    },
  };
}

export interface TooltipProps {
  visible: boolean | (() => boolean);
  label: string;
  /** Bounds of the control the tooltip describes. */
  anchor: Rect | (() => Rect);
  placement?: 'top' | 'bottom';
  /** The widest the tooltip grows. A menu's width when omitted. */
  width?: number;
  children?: JSX.Element;
}

/**
 * Non-modal hint. It never takes focus and never blocks the scene; a tooltip
 * is shown from the control's own focus/hover handlers. This matches Flutter
 * `Tooltip` and the HTML title/aria-describedby pattern.
 *
 * `skipFocus` keeps the whole overlay out of focus traversal and out of the
 * pointer's hit test: a click over a tooltip reaches what is behind it, so
 * the hint cannot become the focused element or swallow a click.
 */
export function Tooltip(props: TooltipProps): JSX.Element {
  // The tooltip is drawn at the window's origin: its sizes are in window
  // units.
  const theme = useThemeAccessor('window');
  const visible = () =>
    typeof props.visible === 'function' ? props.visible() : props.visible;
  // Placed in the safe room (the viewport less the safe area and the
  // keyboard): on the preferred side of the anchor, on the other side when
  // that one is too small and the other has more, then kept inside.
  const rect = () => {
    const a =
      typeof props.anchor === 'function' ? props.anchor() : props.anchor;
    const room = overlayRoom();
    const width = Math.min(
      props.width ?? theme().metrics.menuWidth,
      room.width,
    );
    const height = Math.min(
      theme().typography.label + 2 * theme().spacing(2),
      room.height,
    );
    const gap = OVERLAY_GAP;
    const bottom = room.y + room.height;
    const above = a.y - gap - room.y;
    const below = bottom - (a.y + a.height + gap);
    let top = (props.placement ?? 'top') === 'top';
    if (top && above < height && below > above) top = false;
    else if (!top && below < height && above > below) top = true;
    const y = top ? a.y - height - gap : a.y + a.height + gap;
    return {
      x: Math.max(room.x, Math.min(a.x, room.x + room.width - width)),
      y: Math.max(room.y, Math.min(y, bottom - height)),
      width,
      height,
    };
  };
  return (
    <Show when={visible()}>
      <Portal>
        {/* Drawn in the theme's text and background colours swapped, as
            Material's plain tooltip is: it stands out from any surface. */}
        <view
          {...rect()}
          skipFocus
          color={theme().colors.text}
          role="tooltip"
          ariaLabel={props.label}
        >
          <text
            x={theme().spacing(3)}
            y={theme().spacing(2)}
            fontSize={theme().typography.label}
            color={theme().colors.background}
          >
            {props.label}
          </text>
          {props.children}
        </view>
      </Portal>
    </Show>
  );
}
