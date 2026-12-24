import type { JSX } from 'solid-js';
import { focusRing, useThemeAccessor } from '../sdk/theme.jsx';
import { viewport } from '../sdk/viewport.js';

export type ListStateStatus = 'loading' | 'empty' | 'error';

export interface ListStateProps {
  status: ListStateStatus | (() => ListStateStatus);
  title?: string;
  message?: string;
  actionLabel?: string;
  onAction?(): void;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  children?: JSX.Element;
}

const defaults: Record<ListStateStatus, { title: string; message: string }> = {
  loading: {
    title: 'Loading',
    message: 'Fetching the latest items.',
  },
  empty: {
    title: 'Nothing here yet',
    message: 'Items you add will show up here.',
  },
  error: {
    title: 'Something went wrong',
    message: 'Check your connection and try again.',
  },
};

/**
 * Standard loading/empty/error view for lists and async screens, matching the
 * Flutter `AsyncSnapshot` / React Query status branches. The scene stays idle:
 * the loading state is a label, not a frame loop.
 */
export function ListState(props: ListStateProps): JSX.Element {
  const status = () =>
    typeof props.status === 'function' ? props.status() : props.status;
  const theme = useThemeAccessor();
  const width = () => props.width ?? viewport().width;
  const height = () => props.height ?? viewport().height;
  const x = () => props.x ?? 0;
  const y = () => props.y ?? 0;
  const copy = () => defaults[status()];
  const title = () => props.title ?? copy().title;
  const message = () => props.message ?? copy().message;
  const titleSize = () => theme().typography.title;
  const bodySize = () => theme().typography.body;
  // The title, the message and the action are one block, centred.
  const actionHeight = () => theme().metrics.controlHeight;
  const actionWidth = () => Math.min(width(), theme().metrics.menuWidth);
  const messageTop = () => Math.round(titleSize() * 1.3) + theme().spacing(3);
  const messageEnd = () => messageTop() + Math.round(bodySize() * 1.3);
  const actionTop = () => messageEnd() + theme().spacing(6);
  const top = () =>
    (height() -
      (props.actionLabel ? actionTop() + actionHeight() : messageEnd())) /
    2;

  return (
    <view x={x()} y={y()} width={width()} height={height()}>
      <text
        x={0}
        y={top()}
        width={width()}
        textAlign="center"
        contain="width"
        fontSize={titleSize()}
        color={theme().colors.text}
      >
        {title()}
      </text>
      <text
        x={width() * 0.1}
        y={top() + messageTop()}
        width={width() * 0.8}
        textAlign="center"
        contain="width"
        fontSize={bodySize()}
        color={theme().colors.textMuted}
      >
        {message()}
      </text>
      {props.actionLabel ? (
        <view
          x={(width() - actionWidth()) / 2}
          y={top() + actionTop()}
          width={actionWidth()}
          height={actionHeight()}
          color={theme().colors.primary}
          // The action is filled with the accent, which can be the focus
          // colour: its ring takes the text colour, drawn against the screen.
          style={/* @once */ focusRing(theme(), theme().colors.text)}
          role="button"
          ariaLabel={props.actionLabel}
          onEnter={() => {
            props.onAction?.();
            return true;
          }}
          cursorStyle="pointer"
        >
          <text
            x={0}
            y={(actionHeight() - bodySize()) / 2}
            width={actionWidth()}
            textAlign="center"
            contain="width"
            maxLines={1}
            fontSize={bodySize()}
            color={theme().colors.onPrimary}
          >
            {props.actionLabel}
          </text>
        </view>
      ) : null}
      {props.children}
    </view>
  );
}
