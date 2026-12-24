import { Show, createEffect, onCleanup, type JSX } from 'solid-js';
import { focusRing, useThemeAccessor } from '../sdk/theme.jsx';
import { Portal } from './portal.jsx';
import { overlayRoom } from './utils/overlayRoom.js';

export interface ToastProps {
  visible: boolean | (() => boolean);
  message: string;
  /** Milliseconds before `onDismiss` runs. 0 keeps it until the app hides it. */
  duration?: number;
  onDismiss?(): void;
  actionLabel?: string;
  onAction?(): void;
  /** `bottom` (default) or `top`. */
  position?: 'bottom' | 'top';
  children?: JSX.Element;
}

/**
 * Transient status message. Follows the React Native `ToastAndroid` and
 * Flutter `SnackBar` pattern: one message, optional action, automatic dismiss.
 * It is anchored inside the safe area and above the keyboard.
 *
 * The message is not a focus stop. The action is a button of its own: Enter
 * or a tap runs it and ends the toast (`onAction`, then `onDismiss`), as the
 * action of Android's `Snackbar` and Flutter's `SnackBar` does. The dismiss
 * countdown stops while the action is focused or under the pointer, then
 * runs out the time that was left.
 */
export function Toast(props: ToastProps): JSX.Element {
  // The toast is drawn at the window's origin: its sizes are in window units.
  const theme = useThemeAccessor('window');
  const visible = () =>
    typeof props.visible === 'function' ? props.visible() : props.visible;

  // The countdown exists only while the toast is shown and nothing holds it.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let remaining = 0;
  let startedAt = 0;
  let focused = false;
  let hovered = false;
  const stop = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const run = () => {
    if (timer !== undefined || remaining <= 0 || focused || hovered) return;
    startedAt = Date.now();
    timer = setTimeout(() => {
      timer = undefined;
      remaining = 0;
      props.onDismiss?.();
    }, remaining);
  };
  const hold = () => {
    if (timer === undefined) return;
    stop();
    // A countdown that is due but has not run yet (a busy frame) still ends
    // when the hold does.
    remaining = Math.max(1, remaining - (Date.now() - startedAt));
  };
  // A tap focuses the action before it runs, and focus holds the countdown:
  // the action ends the toast itself, or a phone would keep it up for good.
  const act = () => {
    stop();
    remaining = 0;
    props.onAction?.();
    props.onDismiss?.();
    return true;
  };

  createEffect(() => {
    stop();
    const shown = visible();
    // A hidden toast's action is gone: nothing holds the next one.
    if (!shown) focused = hovered = false;
    const duration = props.duration ?? 3000;
    remaining = shown && duration > 0 ? duration : 0;
    run();
  });
  onCleanup(stop);

  // A banner of one control's height and margins, at most two menus wide,
  // in the safe room (the viewport less the safe area and the keyboard).
  const margin = () => theme().spacing(6);
  const rect = () => {
    const room = overlayRoom();
    const width = Math.max(
      0,
      Math.min(2 * theme().metrics.menuWidth, room.width - 2 * margin()),
    );
    const height = theme().metrics.controlHeight + 2 * theme().spacing(3);
    const bottom = room.y + room.height - height - margin();
    return {
      x: room.x + (room.width - width) / 2,
      y:
        (props.position ?? 'bottom') === 'top'
          ? room.y + margin()
          : Math.max(room.y + margin(), bottom),
      width,
      height,
    };
  };
  const fontSize = () => theme().typography.body;
  // The action sits at the trailing end, as wide as its label (estimated
  // from its length) and never more than a third of the banner.
  const actionHeight = () => theme().metrics.controlHeight;
  const actionWidth = () =>
    props.actionLabel
      ? Math.min(
          Math.floor(rect().width / 3),
          Math.ceil(props.actionLabel.length * fontSize() * 0.6) +
            2 * theme().spacing(4),
        )
      : 0;

  return (
    <Show when={visible()}>
      <Portal>
        <view
          {...rect()}
          color={theme().colors.surfaceRaised}
          role="status"
          ariaLive="polite"
          ariaLabel={props.message}
          // A tap on the message is not one on what lies under the banner.
          onMouseClick={() => true}
        >
          <text
            x={theme().spacing(5)}
            y={(rect().height - fontSize()) / 2}
            width={
              rect().width -
              2 * theme().spacing(5) -
              (actionWidth() ? actionWidth() + theme().spacing(2) : 0)
            }
            fontSize={fontSize()}
            color={theme().colors.text}
          >
            {props.message}
          </text>
          {props.actionLabel ? (
            <view
              x={rect().width - theme().spacing(3) - actionWidth()}
              y={(rect().height - actionHeight()) / 2}
              width={actionWidth()}
              height={actionHeight()}
              borderRadius={theme().radius.small}
              style={
                /* @once */ { ...focusRing(theme()), color: 0x00000000 }
              }
              role="button"
              ariaLabel={props.actionLabel}
              onEnter={act}
              onFocus={() => {
                focused = true;
                hold();
              }}
              onBlur={() => {
                focused = false;
                run();
              }}
              onPointerEnter={() => {
                hovered = true;
                hold();
              }}
              onPointerLeave={() => {
                hovered = false;
                run();
              }}
              cursorStyle="pointer"
            >
              <text
                x={0}
                y={(actionHeight() - fontSize()) / 2}
                width={actionWidth()}
                contain="width"
                maxLines={1}
                textAlign="center"
                fontSize={fontSize()}
                color={theme().colors.primary}
              >
                {props.actionLabel}
              </text>
            </view>
          ) : null}
          {props.children}
        </view>
      </Portal>
    </Show>
  );
}
