import type { JSX } from 'solid-js';
import type { NodeStyles } from '../core/intrinsicTypes.js';
import {
  InsetScope,
  allEdges,
  useInsets,
  type Edge,
} from '../sdk/insets.js';
import { keyboard, windowSize } from '../sdk/viewport.js';

export type KeyboardAvoidingBehavior = 'padding' | 'height' | 'position';

export interface KeyboardAvoidingViewProps {
  /**
   * How to make room for the keyboard, matching React Native:
   * - `padding` reserves the space at the bottom (default);
   * - `height` shrinks the container;
   * - `position` moves the container up without resizing it.
   */
  behavior?: KeyboardAvoidingBehavior;
  enabled?: boolean;
  /** Extra space between the container and the keyboard. */
  keyboardVerticalOffset?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  style?: NodeStyles;
  ref?: (node: import('../core/elementNode.js').ElementNode) => void;
  children?: JSX.Element;
}

/**
 * Makes its children avoid the software keyboard. The inset is the same value
 * the host reports through `keyboard()`, so it works on Android
 * (`WindowInsets.Type.ime()`), iOS (`UIKeyboardWillChangeFrame`) and web
 * (VirtualKeyboard, `visualViewport`) without per-platform code in the screen.
 */
export function KeyboardAvoidingView(
  props: KeyboardAvoidingViewProps,
): JSX.Element {
  const behavior = () => props.behavior ?? 'padding';
  const inset = () =>
    props.enabled === false
      ? 0
      : Math.max(
          0,
          keyboard().height - (props.keyboardVerticalOffset ?? 0),
        );
  const width = () => props.width ?? windowSize().width;
  const height = () =>
    Math.max(0, (props.height ?? windowSize().height) - inset());
  return (
    <view
      ref={props.ref}
      x={props.x ?? 0}
      y={behavior() === 'position' ? -inset() : (props.y ?? 0)}
      width={width()}
      height={behavior() === 'position' ? (props.height ?? windowSize().height) : height()}
      style={props.style}
    >
      {props.children}
    </view>
  );
}

export type SafeAreaEdge = Edge;

export interface SafeAreaProps {
  /**
   * Edges to inset. Defaults to all four. An edge a container above has
   * already applied (a `Screen`, another `SafeArea`) is not applied again.
   */
  edges?: readonly SafeAreaEdge[];
  /**
   * Both modes keep the children clear of the insets.
   * - `padding` (default): the box keeps its frame, so its colour fills behind
   *   the bars; the children sit in an inner box the size of the safe area.
   *   Because they are laid out in that inner box, `display: "flex"` in
   *   `style` applies to the outer box, not to the children: put a
   *   `Row`/`Column` inside, or use `mode="margin"`.
   * - `margin`: the box itself moves inside the insets and shrinks to fit.
   */
  mode?: 'padding' | 'margin';
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  style?: NodeStyles;
  ref?: (node: import('../core/elementNode.js').ElementNode) => void;
  children?: JSX.Element;
}

/**
 * Insets its children by the safe area that is left to apply here: the
 * host's, less the edges a container above has applied. This is the one API
 * an app needs for status bars, notches, camera housings, the Dynamic Island
 * and TV overscan; it follows Apple's `safeAreaInsets` guidance and
 * Android's system-bar/display-cutout insets rather than device-specific
 * checks. Its children see the edges it applies as consumed.
 */
export function SafeArea(props: SafeAreaProps): JSX.Element {
  const environment = useInsets();
  const edges = () => props.edges ?? allEdges;
  const side = (edge: SafeAreaEdge) =>
    edges().includes(edge) ? environment.safeArea()[edge] : 0;
  const margin = () => props.mode === 'margin';
  const width = () => props.width ?? windowSize().width;
  const height = () => props.height ?? windowSize().height;
  const content = () => (
    <InsetScope consume={edges()}>{props.children}</InsetScope>
  );
  const innerWidth = () => Math.max(0, width() - side('left') - side('right'));
  const innerHeight = () =>
    Math.max(0, height() - side('top') - side('bottom'));
  return (
    <view
      ref={props.ref}
      x={(props.x ?? 0) + (margin() ? side('left') : 0)}
      y={(props.y ?? 0) + (margin() ? side('top') : 0)}
      width={margin() ? innerWidth() : width()}
      height={margin() ? innerHeight() : height()}
      style={props.style}
    >
      {margin() ? (
        content()
      ) : (
        <view
          x={side('left')}
          y={side('top')}
          width={innerWidth()}
          height={innerHeight()}
        >
          {content()}
        </view>
      )}
    </view>
  );
}
