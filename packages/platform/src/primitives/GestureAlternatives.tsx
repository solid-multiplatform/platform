import { For, type JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import type { GestureAlternative } from '../sdk/gestures.js';
import { focusRing, useThemeAccessor } from '../sdk/theme.jsx';
import { Column } from './Column.jsx';
import { Row } from './Row.jsx';
import { controlWidth } from './utils/controlWidth.js';

export interface GestureAlternativesProps {
  actions: readonly GestureAlternative[];
  x?: number;
  y?: number;
  /** Row direction. Defaults to vertical. Read once. */
  direction?: 'row' | 'column';
  /**
   * Button width. Defaults to a menu's width (never wider than the safe
   * room less its gutters) in a column and half of it in a row.
   */
  width?: number;
  /** Button height. The UI family's control height when omitted. */
  height?: number;
  gap?: number;
  ref?: (node: ElementNode) => void;
}

/**
 * Visible buttons for every gesture action. Pair with `createGestureAlternatives`
 * so pinch, rotate, swipe and drag actions all have a focusable, labelled
 * equivalent — the WCAG 2.5.1 pointer-gesture alternative. The buttons are a
 * `Row` or `Column`: the arrows move between them, and Enter or a tap runs
 * one.
 */
export function GestureAlternatives(
  props: GestureAlternativesProps,
): JSX.Element {
  const theme = useThemeAccessor();
  const row = props.direction === 'row';
  const width = () =>
    props.width ??
    (row ? Math.round(controlWidth(theme()) / 2) : controlWidth(theme()));
  const height = () => props.height ?? theme().metrics.controlHeight;
  const gap = () => props.gap ?? theme().spacing(2);
  const disabled = (action: GestureAlternative) =>
    typeof action.disabled === 'function'
      ? action.disabled()
      : !!action.disabled;

  const buttons = () => (
    <For each={props.actions}>
      {(action) => {
        const run = () => {
          if (!disabled(action)) action.run();
          return true;
        };
        return (
          <view
            width={width()}
            height={height()}
            color={
              disabled(action)
                ? theme().colors.border
                : theme().colors.surfaceRaised
            }
            style={/* @once */ focusRing(theme())}
            borderRadius={theme().radius.small}
            role="button"
            ariaLabel={action.label}
            ariaDisabled={disabled(action)}
            onEnter={run}
            cursorStyle={disabled(action) ? 'not-allowed' : 'pointer'}
          >
            <text
              x={theme().spacing(3)}
              y={(height() - theme().typography.body) / 2}
              width={width() - 2 * theme().spacing(3)}
              contain="width"
              maxLines={1}
              fontSize={theme().typography.body}
              color={
                disabled(action)
                  ? theme().colors.textMuted
                  : theme().colors.text
              }
            >
              {action.label}
            </text>
          </view>
        );
      }}
    </For>
  );

  return row ? (
    <Row ref={props.ref} x={props.x} y={props.y} gap={gap()} scroll="none">
      {buttons()}
    </Row>
  ) : (
    <Column
      ref={props.ref}
      x={props.x}
      y={props.y}
      width={width()}
      gap={gap()}
      scroll="none"
    >
      {buttons()}
    </Column>
  );
}
