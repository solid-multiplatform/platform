import type { JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import { focusRing, useThemeAccessor } from '../sdk/theme.jsx';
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
  // The alert is drawn at the window's origin: its sizes are in window units.
  const theme = useThemeAccessor('window');
  // The dialog takes the app's surfaces: a fixed palette made every app's
  // alerts look like someone else's. Focus is a ring around the action, as
  // the theme has no lighter shade of a colour to fill it with. Each style
  // has the border it goes back to when focus leaves.
  const cancelStyle = (): NodeStyles => ({
    ...focusRing(theme()),
    color: theme().colors.surfaceRaised,
    border: { width: 1, color: theme().colors.border },
  });
  // The ring is drawn on the panel, outside the action: it takes the text
  // colour, which every theme sets against its surfaces (`onPrimary` is set
  // against the action, and can be the panel's own colour).
  const confirmStyle = (): NodeStyles =>
    focusRing(theme(), theme().colors.text);
  // A compact card (Apple's is 270 points on a phone), as wide as the UI
  // family's dialog: the same content is a larger box across the room. The
  // text decides the height, within the safe room (the viewport less the
  // safe area and the keyboard), where the card is centred.
  const room = () => overlayRoom();
  const pad = () => theme().spacing(6);
  const gap = () => theme().spacing(3);
  const width = () =>
    Math.max(
      0,
      Math.min(
        theme().metrics.dialogWidth,
        room().width - 2 * theme().metrics.gutter,
      ),
    );
  const actionHeight = () => theme().metrics.controlHeight;
  const actionWidth = () => (width() - 2 * pad() - gap()) / 2;
  const titleSize = () => theme().typography.title;
  const bodySize = () => theme().typography.body;
  const lineHeight = () => Math.round(bodySize() * 1.35);
  const titleLineHeight = () => Math.round(titleSize() * 1.35);
  // Lines a text wraps to across the card at a size, estimated from its
  // length (text is not measured here).
  const linesOf = (text: string, size: number) => {
    if (text === '') return 0;
    const perLine = Math.max(
      12,
      Math.floor((width() - 2 * pad()) / (size * 0.52)),
    );
    let lines = 0;
    for (const line of text.split('\n'))
      lines += Math.max(1, Math.ceil(line.length / perLine));
    return lines;
  };
  // A title that wraps pushes the message down.
  const titleHeight = () =>
    Math.max(1, linesOf(props.title, titleSize())) * titleLineHeight();
  const messageTop = () => pad() + titleHeight() + gap();
  const messageLines = () => linesOf(props.message ?? '', bodySize());
  const height = () => {
    const message = messageLines();
    const text =
      pad() + titleHeight() + (message ? gap() + message * lineHeight() : 0);
    return Math.min(
      room().height - 2 * theme().spacing(4),
      text + 2 * gap() + actionHeight() + pad(),
    );
  };
  const actionsTop = () => height() - pad() - actionHeight();
  // A message longer than the card can hold is cut at the last line that
  // fits above the actions, rather than drawn under them.
  const messageMaxLines = () =>
    Math.max(
      1,
      Math.floor((actionsTop() - 2 * gap() - messageTop()) / lineHeight()),
    );
  let actions: ElementNode | undefined;
  // Each action takes its Enter: it does not go on to what is behind the
  // dialog.
  const confirm = () => {
    props.onConfirm?.();
    props.onRequestClose?.();
    return true;
  };
  const cancel = () => {
    props.onCancel?.();
    props.onRequestClose?.();
    return true;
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
          x={pad()}
          y={pad()}
          width={width() - 2 * pad()}
          contain="width"
          fontSize={titleSize()}
          color={theme().colors.text}
        >
          {props.title}
        </text>
        {props.message ? (
          <text
            x={pad()}
            y={messageTop()}
            width={width() - 2 * pad()}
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
          x={pad()}
          y={actionsTop()}
          width={width() - 2 * pad()}
          height={actionHeight()}
          gap={gap()}
          selected={1}
          scroll="none"
        >
          <view
            width={actionWidth()}
            height={actionHeight()}
            style={/* @once */ cancelStyle()}
            role="button"
            ariaLabel={props.cancelLabel ?? 'Cancel'}
            onEnter={cancel}
          >
            <text
              x={theme().spacing(4)}
              y={(actionHeight() - bodySize()) / 2}
              width={actionWidth() - 2 * theme().spacing(4)}
              contain="width"
              maxLines={1}
              fontSize={bodySize()}
              color={theme().colors.text}
            >
              {props.cancelLabel ?? 'Cancel'}
            </text>
          </view>
          <view
            width={actionWidth()}
            height={actionHeight()}
            color={
              props.destructive ? theme().colors.danger : theme().colors.primary
            }
            style={/* @once */ confirmStyle()}
            role="button"
            ariaLabel={props.confirmLabel ?? 'OK'}
            onEnter={confirm}
          >
            <text
              x={theme().spacing(4)}
              y={(actionHeight() - bodySize()) / 2}
              width={actionWidth() - 2 * theme().spacing(4)}
              contain="width"
              maxLines={1}
              fontSize={bodySize()}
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
