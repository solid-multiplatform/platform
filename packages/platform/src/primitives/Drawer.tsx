import type { JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import type { ForwardFocusHandler } from '../core/focusKeyTypes.js';
import { isElementNode } from '../core/utils.js';
import { dir } from '../sdk/i18n.js';
import { focusRing, useTheme } from '../sdk/theme.jsx';
import { viewport } from '../sdk/viewport.js';
import { Modal } from './Modal.jsx';
import { activeElement } from '../core/activeElement.js';
import { CloseIcon } from './icons.jsx';

// Focus on the drawer goes to the first of the app's children that takes it
// (the panel's second child holds them); with none that view keeps it.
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

export interface DrawerProps {
  visible: boolean | (() => boolean);
  onRequestClose?(): void;
  /** Accessible name, also the default heading. */
  label: string;
  title?: string;
  /**
   * Which edge the panel slides from: `start` is the leading edge of the
   * locale's writing direction (the left in English, the right in Arabic).
   * Defaults to `start`.
   */
  side?: 'start' | 'end';
  /** Panel width in logical units. Defaults to 360, capped to the window. */
  width?: number;
  initialFocus?: ElementNode | (() => ElementNode | undefined);
  children?: JSX.Element;
}

/**
 * Edge drawer built on the shared `Modal`: dimmed barrier, Back/Escape close,
 * focus trap and safe-area padding. Its side follows the writing direction
 * (`dir()` from the i18n module).
 */
export function Drawer(props: DrawerProps): JSX.Element {
  const theme = () => useTheme();
  const width = () => Math.min(props.width ?? 360, viewport().width);
  // `end` in a left-to-right locale, `start` in a right-to-left one.
  const onRight = () => (props.side === 'end') !== (dir() === 'rtl');
  const x = () => (onRight() ? viewport().width - width() : 0);
  const safe = () => viewport().insets.safeArea;
  const left = () => Math.max(0, safe().left - x());
  const right = () =>
    Math.max(0, x() + width() - (viewport().width - safe().right));
  let content: ElementNode | undefined;
  let close: ElementNode | undefined;

  // The panel's rows are the app's content and, last, the close button: a
  // Down the content does not take reaches Close, and Up from Close goes
  // back into the content at its top.
  const panelDown = function (): boolean {
    if (activeElement() === close) return false;
    close?.setFocus();
    return true;
  };
  const panelUp = function (): boolean {
    if (activeElement() !== close) return false;
    const first = content?.children[0];
    if (isElementNode(first)) first.selected = 0;
    content?.setFocus();
    return true;
  };

  return (
    <Modal
      visible={props.visible}
      onRequestClose={() => props.onRequestClose?.()}
      label={props.label}
      transparent
      useSafeArea={false}
      initialFocus={props.initialFocus}
    >
      <view
        x={x()}
        y={0}
        width={width()}
        height={viewport().height}
        color={theme().colors.surface}
        // Rounded on the side that faces the content, like the other dialogs.
        borderRadius={
          onRight()
            ? [theme().radius.medium, 0, 0, theme().radius.medium]
            : [0, theme().radius.medium, theme().radius.medium, 0]
        }
        role="none"
        // The panel is a navigable container: its rows are the app's content
        // and, last, the close button, so arrows from the content reach it.
        forwardFocus={1}
        onUp={panelUp}
        onDown={panelDown}
        onMouseClick={() => true}
        onEnter={() => true}
      >
        <text
          skipFocus
          x={24 + left()}
          y={24 + safe().top}
          width={Math.max(0, width() - left() - right() - 96)}
          contain="width"
          fontSize={theme().typography.title}
          color={theme().colors.text}
        >
          {props.title ?? props.label}
        </text>
        <view
          ref={(node) => {
            content = node as ElementNode;
          }}
          x={24 + left()}
          y={88 + safe().top}
          width={Math.max(0, width() - left() - right() - 48)}
          height={Math.max(
            0,
            viewport().height -
              safe().top -
              Math.max(safe().bottom, viewport().insets.ime.bottom) -
              112,
          )}
          forwardFocus={focusContent}
        >
          {props.children}
        </view>
        <view
          ref={(node) => {
            close = node as ElementNode;
          }}
          x={width() - right() - 64}
          y={20 + safe().top}
          width={44}
          height={44}
          display="flex"
          justifyContent="center"
          alignItems="center"
          // Read once, when the drawer opens.
          style={
            /* @once */ {
              ...focusRing(theme()),
              color: theme().colors.surfaceRaised,
            }
          }
          borderRadius={theme().radius.small}
          role="button"
          ariaLabel="Close"
          onEnter={() => {
            props.onRequestClose?.();
            return true;
          }}
          cursorStyle="pointer"
        >
          <CloseIcon size={24} color={theme().colors.text} />
        </view>
      </view>
    </Modal>
  );
}
