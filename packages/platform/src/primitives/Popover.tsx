import type { JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import type { ForwardFocusHandler } from '../core/focusKeyTypes.js';
import { isElementNode } from '../core/utils.js';
import type { Rect } from '../sdk/input.js';
import type { SemanticsRole } from '../sdk/semantics.js';
import { useThemeAccessor } from '../sdk/theme.jsx';
import { Modal } from './Modal.jsx';
import { OVERLAY_GAP, overlayRoom } from './utils/overlayRoom.js';

// Focus on the panel goes to the first of its children that takes it; with
// none the panel keeps it.
const focusContent: ForwardFocusHandler = function () {
  const children = this.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (isElementNode(child) && !child.skipFocus) {
      child.setFocus();
      return true;
    }
  }
  return false;
};

export type PopoverPlacement = 'bottom' | 'top' | 'left' | 'right';

export interface PopoverProps {
  visible: boolean | (() => boolean);
  /** Bounds of the control the popover is anchored to, in scene units. */
  anchor: Rect | (() => Rect);
  placement?: PopoverPlacement;
  label: string;
  /** What the panel is to assistive technology: `menu` for a menu. */
  role?: SemanticsRole;
  /** The panel's width. A menu's width when omitted. */
  width?: number;
  /** The panel's height. Five rows when omitted. */
  height?: number;
  /** Element to focus when the popover opens; defaults to the dialog. */
  initialFocus?: ElementNode | (() => ElementNode | undefined);
  onRequestClose?(): void;
  children?: JSX.Element;
}

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max));

/**
 * Anchored overlay following the Flutter `MenuAnchor` / Radix Popover pattern:
 * positioned next to its trigger, flipped when it would leave the safe room,
 * dismissible by tapping the barrier or pressing Back/Escape.
 *
 * The panel is placed in window coordinates inside {@link overlayRoom} (the
 * viewport less the safe area and the keyboard). It is never larger than the
 * room, and it clips what it holds to its own box.
 */
export function Popover(props: PopoverProps): JSX.Element {
  // The panel is drawn at the window's origin: its sizes are in window units.
  const theme = useThemeAccessor('window');
  const anchor = () =>
    typeof props.anchor === 'function' ? props.anchor() : props.anchor;
  const gap = OVERLAY_GAP;
  const rect = () => {
    const a = anchor();
    const room = overlayRoom();
    const width = Math.min(props.width ?? theme().metrics.menuWidth, room.width);
    const height = Math.min(
      props.height ?? 5 * theme().metrics.rowHeight,
      room.height,
    );
    const right = room.x + room.width;
    const bottom = room.y + room.height;
    // Flip to the opposite side when the preferred one is too small for the
    // panel and the opposite one has more room.
    let placement = props.placement ?? 'bottom';
    const below = bottom - (a.y + a.height + gap);
    const above = a.y - gap - room.y;
    const after = right - (a.x + a.width + gap);
    const before = a.x - gap - room.x;
    if (placement === 'bottom' && below < height && above > below)
      placement = 'top';
    else if (placement === 'top' && above < height && below > above)
      placement = 'bottom';
    else if (placement === 'right' && after < width && before > after)
      placement = 'left';
    else if (placement === 'left' && before < width && after > before)
      placement = 'right';
    let x = a.x;
    let y = a.y + a.height + gap;
    if (placement === 'top') y = a.y - height - gap;
    else if (placement === 'left') {
      x = a.x - width - gap;
      y = a.y;
    } else if (placement === 'right') {
      x = a.x + a.width + gap;
      y = a.y;
    }
    return {
      x: clamp(x, room.x, right - width),
      y: clamp(y, room.y, bottom - height),
      width,
      height,
    };
  };
  return (
    <Modal
      visible={props.visible}
      onRequestClose={props.onRequestClose}
      label={props.label}
      transparent
      useSafeArea={false}
      initialFocus={props.initialFocus}
    >
      <view
        {...rect()}
        clipping
        color={theme().colors.surfaceRaised}
        borderRadius={theme().radius.medium}
        role={props.role ?? 'none'}
        ariaLabel={props.role ? props.label : undefined}
        forwardFocus={focusContent}
        onMouseClick={() => true}
        onEnter={() => true}
      >
        {props.children}
      </view>
    </Modal>
  );
}
