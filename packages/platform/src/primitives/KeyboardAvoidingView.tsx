import type { SceneAnimationController } from '@solid-multiplatform/renderer/contracts';
import { createEffect, createSignal, untrack, type JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import type { NodeStyles } from '../core/intrinsicTypes.js';
import { layoutRect } from '../core/utils.js';
import { InsetScope, allEdges, useInsets, type Edge } from '../sdk/insets.js';
import { keyboard, keyboardAnimation, windowSize } from '../sdk/viewport.js';

export type KeyboardAvoidingBehavior = 'padding' | 'height' | 'position';

export interface KeyboardAvoidingViewProps {
  /**
   * How to make room for the part of the view the keyboard covers, as React
   * Native does:
   * - `padding` (default) keeps the frame and lays the children out in a box
   *   that ends at the keyboard;
   * - `height` shrinks the frame to end at the keyboard;
   * - `position` moves the children up, with the keyboard, without resizing.
   */
  behavior?: KeyboardAvoidingBehavior;
  enabled?: boolean;
  /** Extra space between the view's content and the keyboard, in the view's units. */
  keyboardVerticalOffset?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  style?: NodeStyles;
  ref?: (node: ElementNode) => void;
  children?: JSX.Element;
}

/**
 * Makes room for the software keyboard where it covers this view: by its
 * overlap with the keyboard, not the keyboard's whole height, so a view that
 * ends above the keyboard does not change. It reads `keyboard()`, which the
 * host publishes on Android, iOS and the web, once per keyboard change.
 *
 * Inside a container that already keeps its content clear of the keyboard
 * (a `Screen`, by default) it does nothing. The children are laid out in an
 * inner box, so `display: "flex"` in `style` applies to the frame, not to
 * them: put a `Row`/`Column` inside.
 *
 * `position` moves in one renderer animation with the keyboard's timing.
 * `height` and `padding` change the layout, which is not animated: they
 * resize once, as the keyboard starts to show or hide.
 */
export function KeyboardAvoidingView(
  props: KeyboardAvoidingViewProps,
): JSX.Element {
  const environment = useInsets();
  const behavior = () => props.behavior ?? 'padding';
  const enabled = () => props.enabled !== false;
  const width = () => props.width ?? windowSize().width;
  const height = () => props.height ?? windowSize().height;
  let frame: ElementNode | undefined;
  let content: ElementNode | undefined;
  let run: SceneAnimationController | undefined;
  /** What `height` and `padding` take off the content box. */
  const [resized, setResized] = createSignal(0);
  /** How far `position` has moved the content up. */
  let moved = 0;
  createEffect(() => {
    const covered = keyboard().height;
    if (covered === 0 && moved === 0 && untrack(resized) === 0) return;
    const active = enabled() && !environment.keyboardHandled();
    const mode = behavior();
    const extra = props.keyboardVerticalOffset ?? 0;
    const full = height();
    const top = windowSize().height - covered;
    untrack(() => {
      let overlap = 0;
      if (active && covered > 0 && frame !== undefined) {
        // The frame's bottom at its full height, in window units: the
        // frame itself never moves.
        const rect = layoutRect(frame);
        const scale = frame.width > 0 ? rect.width / frame.width : 1;
        const bottom = rect.y + full * scale;
        overlap = Math.max(0, (bottom - top) / scale + extra);
      }
      overlap = Math.min(overlap, full);
      setResized(mode === 'position' ? 0 : overlap);
      const shift = mode === 'position' ? overlap : 0;
      if (shift === moved || content === undefined) return;
      moved = shift;
      const settings = keyboardAnimation();
      const y = 0 - shift;
      if (settings !== undefined) {
        run = content.animate({ y }, settings).start();
      } else {
        run?.stop();
        run = undefined;
        content.setImmediate('y', y);
      }
    });
  });
  const outerHeight = () =>
    behavior() === 'height' ? height() - resized() : height();
  return (
    <view
      ref={(node: ElementNode) => {
        frame = node;
        props.ref?.(node);
      }}
      x={props.x ?? 0}
      y={props.y ?? 0}
      width={width()}
      height={outerHeight()}
      style={props.style}
    >
      <view ref={content} width={width()} height={height() - resized()}>
        <InsetScope keyboard={enabled()}>{props.children}</InsetScope>
      </view>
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
