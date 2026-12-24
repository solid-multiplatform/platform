import { Show, createEffect, onCleanup, type JSX } from 'solid-js';
import { focusRing, useTheme } from '../sdk/theme.jsx';
import { viewport } from '../sdk/viewport.js';
import { Portal } from './portal.jsx';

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
  const theme = () => useTheme();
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

  const rect = () => {
    const v = viewport();
    const safeWidth =
      v.width - v.insets.safeArea.left - v.insets.safeArea.right;
    const width = Math.max(0, Math.min(560, safeWidth - 48));
    const height = 72;
    const bottom =
      v.height -
      Math.max(v.insets.safeArea.bottom, v.insets.ime.bottom) -
      height -
      24;
    return {
      x: v.insets.safeArea.left + (safeWidth - width) / 2,
      y:
        (props.position ?? 'bottom') === 'top'
          ? v.insets.safeArea.top + 24
          : Math.max(v.insets.safeArea.top + 24, bottom),
      width,
      height,
    };
  };
  // The action sits at the trailing end, as wide as its label (estimated
  // from its length) and never more than a third of the banner.
  const actionHeight = 48;
  const actionWidth = () =>
    props.actionLabel
      ? Math.min(
          Math.floor(rect().width / 3),
          Math.ceil(props.actionLabel.length * 18 * 0.6) + 32,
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
            x={20}
            y={20}
            width={rect().width - 40 - (actionWidth() ? actionWidth() + 8 : 0)}
            fontSize={22}
            color={theme().colors.text}
          >
            {props.message}
          </text>
          {props.actionLabel ? (
            <view
              x={rect().width - 12 - actionWidth()}
              y={(rect().height - actionHeight) / 2}
              width={actionWidth()}
              height={actionHeight}
              borderRadius={theme().radius.small}
              // Read once, when the toast is shown.
              style={
                /* @once */ {
                  ...focusRing(theme()),
                  color: 0x00000000,
                }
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
                y={(actionHeight - 18) / 2}
                width={actionWidth()}
                contain="width"
                textAlign="center"
                fontSize={18}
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
