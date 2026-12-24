import type { JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import { useTheme } from '../sdk/theme.jsx';
import { supports } from '../sdk/capabilities.js';
import type { NodeStyles } from '../core/intrinsicTypes.js';
import { Modal } from './Modal.jsx';
import { Row } from './Row.jsx';
import { overlayRoom } from './utils/overlayRoom.js';

export interface AlertProps {
  visible: boolean | (() => boolean);
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /**
   * The confirm action destroys something: Apple draws a destructive alert
   * action in the danger colour, and it still sits trailing.
   */
  destructive?: boolean;
  onConfirm?(): void;
  onCancel?(): void;
  onRequestClose?(): void;
  initialFocus?: ElementNode | (() => ElementNode | undefined);
  children?: JSX.Element;
}

/**
 * Confirmation dialog in the shape of React Native's `Alert` and Flutter's
 * `AlertDialog`: a title, a message, and at most a cancel and confirm action.
 * It uses the shared `Modal` focus trap, safe area and Back/Escape handling.
 */
export function Alert(props: AlertProps): JSX.Element {
  const theme = () => useTheme();
  // The dialog takes the app's surfaces: a fixed palette made every app's
  // alerts look like someone else's. Focus is a ring around the action, as
  // the theme has no lighter shade of a colour to fill it with. A style is
  // read once, when the alert opens; each has the border it goes back to
  // when focus leaves.
  const cancelStyle = (): NodeStyles => ({
    color: theme().colors.surfaceRaised,
    border: { width: 1, color: theme().colors.border },
    $focus: { border: { width: 2, color: theme().colors.focus } },
  });
  // The ring is drawn on the panel, outside the action: it takes the text
  // colour, which every theme sets against its surfaces (`onPrimary` is set
  // against the action, and can be the panel's own colour).
  const confirmStyle = (): NodeStyles => ({
    border: { width: 0, color: theme().colors.text },
    $focus: { border: { width: 2, color: theme().colors.text } },
  });
  // Apple's alert is a compact card (270 pt on a phone), not a wide dialog:
  // the text decides the height, within the safe room (the viewport less the
  // safe area and the keyboard), where the card is centred.
  // A ten-foot alert is not a phone card: the same content, a larger box.
  const tv = () => supports('remote');
  const room = () => overlayRoom();
  const width = () =>
    tv() ? Math.min(760, room().width - 160) : Math.min(360, room().width - 48);
  const actionHeight = () => (tv() ? 72 : 52);
  const titleSize = () =>
    tv() ? 40 : Math.min(24, theme().typography.label + 6);
  const bodySize = () =>
    tv() ? 28 : Math.min(19, theme().typography.label + 1);
  const lineHeight = () => Math.round(bodySize() * 1.35);
  const messageTop = () => 24 + titleSize() + 14;
  const messageLines = () => {
    const message = props.message ?? '';
    if (message === '') return 0;
    const perLine = Math.max(
      12,
      Math.floor((width() - 48) / (bodySize() * 0.52)),
    );
    let lines = 0;
    for (const line of message.split('\n'))
      lines += Math.max(1, Math.ceil(line.length / perLine));
    return lines;
  };
  const height = () => {
    const text = 28 + titleSize() + 10 + messageLines() * lineHeight();
    const actions = actionHeight() + 24;
    return Math.min(
      room().height - 32,
      Math.max(tv() ? 240 : 150, text + actions + 44),
    );
  };
  // A message longer than the card can hold is cut at the last line that
  // fits above the actions, rather than drawn under them.
  const messageMaxLines = () =>
    Math.max(
      1,
      Math.floor(
        (height() - messageTop() - actionHeight() - 24 - 12) / lineHeight(),
      ),
    );
  let actions: ElementNode | undefined;
  const confirm = () => {
    props.onConfirm?.();
    props.onRequestClose?.();
  };
  const cancel = () => {
    props.onCancel?.();
    props.onRequestClose?.();
  };
  return (
    <Modal
      visible={props.visible}
      onRequestClose={cancel}
      label={props.title}
      role="alertdialog"
      dismissOnBackdrop={false}
      useSafeArea={false}
      initialFocus={props.initialFocus ?? (() => actions)}
    >
      <view
        x={room().x + (room().width - width()) / 2}
        y={room().y + (room().height - height()) / 2}
        width={width()}
        height={height()}
        clipping
        color={theme().colors.surfaceRaised}
        borderRadius={theme().radius.medium}
        onMouseClick={() => true}
      >
        <text
          x={24}
          y={24}
          width={width() - 48}
          contain="width"
          fontSize={titleSize()}
          color={theme().colors.text}
        >
          {props.title}
        </text>
        {props.message ? (
          <text
            x={24}
            y={messageTop()}
            width={width() - 48}
            height={
              Math.min(messageLines(), messageMaxLines()) * lineHeight() + 4
            }
            maxLines={messageMaxLines()}
            contain="width"
            fontSize={bodySize()}
            color={theme().colors.textMuted}
          >
            {props.message}
          </text>
        ) : null}
        {props.children}
        {/* The two actions are a Row: Left and Right move between them and
            Enter activates. Focus opens on the confirm action. */}
        <Row
          ref={(node) => {
            actions = node;
          }}
          x={24}
          y={height() - actionHeight() - 24}
          width={width() - 48}
          height={actionHeight()}
          gap={12}
          selected={1}
          scroll="none"
        >
          <view
            width={(width() - 60) / 2}
            height={actionHeight()}
            style={/* @once */ cancelStyle()}
            role="button"
            ariaLabel={props.cancelLabel ?? 'Cancel'}
            onEnter={cancel}
            onMouseClick={cancel}
          >
            <text
              x={16}
              y={tv() ? 20 : 14}
              width={(width() - 60) / 2 - 32}
              contain="width"
              fontSize={tv() ? 26 : 18}
              color={theme().colors.text}
            >
              {props.cancelLabel ?? 'Cancel'}
            </text>
          </view>
          <view
            width={(width() - 60) / 2}
            height={actionHeight()}
            color={
              props.destructive ? theme().colors.danger : theme().colors.primary
            }
            style={/* @once */ confirmStyle()}
            role="button"
            ariaLabel={props.confirmLabel ?? 'OK'}
            onEnter={confirm}
            onMouseClick={confirm}
          >
            <text
              x={16}
              y={tv() ? 20 : 14}
              width={(width() - 60) / 2 - 32}
              contain="width"
              fontSize={tv() ? 26 : 18}
              color={theme().colors.onPrimary}
            >
              {props.confirmLabel ?? 'OK'}
            </text>
          </view>
        </Row>
      </view>
    </Modal>
  );
}
