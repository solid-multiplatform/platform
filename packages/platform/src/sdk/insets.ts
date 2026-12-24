/**
 * Which insets are still to be applied at a point of the tree. A container
 * that keeps its content clear of an edge (`Screen`, `SafeArea`) consumes it
 * for its subtree, so a nested container does not apply it again: Compose's
 * `consumeWindowInsets`, Flutter's `MediaQuery.removePadding`.
 */
import {
  createComponent,
  createContext,
  createMemo,
  useContext,
  type Accessor,
  type JSX,
} from 'solid-js';
import type { Rect } from './input.js';
import { insets, keyboard, windowSize, type Insets } from './viewport.js';

export type Edge = 'top' | 'right' | 'bottom' | 'left';

/** Every edge, the default of the containers that consume them. */
export const allEdges: readonly Edge[] = Object.freeze([
  'top',
  'right',
  'bottom',
  'left',
]);

export interface InsetEnvironment {
  /** The safe-area insets no ancestor has applied, per edge, in the caller's units. */
  safeArea: Accessor<Insets>;
  /** True when an ancestor keeps its content clear of the keyboard. */
  keyboardHandled: Accessor<boolean>;
}

const windowEnvironment: InsetEnvironment = {
  safeArea: () => insets('safeArea'),
  keyboardHandled: () => false,
};

const InsetContext = createContext<InsetEnvironment>(windowEnvironment);

/**
 * The insets left to apply here: the window's when no container above has
 * applied any.
 */
export function useInsets(): InsetEnvironment {
  return useContext(InsetContext);
}

const sameInsets = (a: Insets, b: Insets) =>
  a.top === b.top &&
  a.right === b.right &&
  a.bottom === b.bottom &&
  a.left === b.left;

export interface InsetScopeProps {
  /** The edges this subtree's container has applied. */
  consume?: readonly Edge[];
  /** True when this container keeps its content clear of the keyboard. */
  keyboard?: boolean;
  /** Window units per local unit inside (a `Screen`'s design scale). Default 1. */
  scale?: number;
  children?: JSX.Element;
}

/**
 * Tells the subtree which insets its container has applied. Use it in a
 * container of your own that pads its content by `useInsets().safeArea()`.
 */
export function InsetScope(props: InsetScopeProps): JSX.Element {
  const parent = useInsets();
  const safeArea = createMemo(
    () => {
      const area = parent.safeArea();
      const consumed = props.consume ?? [];
      const scale = props.scale ?? 1;
      const edge = (name: Edge) =>
        consumed.includes(name) ? 0 : area[name] / scale;
      return {
        top: edge('top'),
        right: edge('right'),
        bottom: edge('bottom'),
        left: edge('left'),
      };
    },
    undefined,
    { equals: sameInsets },
  );
  const keyboardHandled = () =>
    props.keyboard === true || parent.keyboardHandled();
  return createComponent(InsetContext.Provider, {
    value: { safeArea, keyboardHandled },
    get children() {
      return props.children;
    },
  });
}

/**
 * Starts the subtree again from the window's insets. Content drawn at the
 * window's origin wherever it is declared (a `Portal`) uses it: context
 * follows the owner, not the drawing.
 */
export function WindowInsets(props: { children?: JSX.Element }): JSX.Element {
  return createComponent(InsetContext.Provider, {
    value: windowEnvironment,
    get children() {
      return props.children;
    },
  });
}

/**
 * The box a window-level surface (a dialog, a sheet) may draw in, in scene
 * units: the window less the safe area on `edges` (default all four), and
 * less the keyboard at the bottom when `keyboard` is true. The bottom is the
 * larger of the two, never their sum.
 */
export function contentRect(
  options: { edges?: readonly Edge[]; keyboard?: boolean } = {},
): Rect {
  const { width, height } = windowSize();
  const safe = insets('safeArea');
  const edges = options.edges ?? allEdges;
  const side = (edge: Edge) => (edges.includes(edge) ? safe[edge] : 0);
  const bottom =
    options.keyboard === true
      ? Math.max(side('bottom'), keyboard().height)
      : side('bottom');
  return {
    x: side('left'),
    y: side('top'),
    width: Math.max(0, width - side('left') - side('right')),
    height: Math.max(0, height - side('top') - bottom),
  };
}
