import { createMemo, splitProps, useContext, type JSX } from 'solid-js';
import { AppScope, type DesignSize } from '../app/context.js';
import type { ElementNode } from '../core/elementNode.js';
import { supports } from '../sdk/capabilities.js';
import { InsetScope, allEdges, type Edge } from '../sdk/insets.js';
import { avoidKeyboard, dismissKeyboard } from '../sdk/keyboard.js';
import { useTheme } from '../sdk/theme.jsx';
import { layoutMargin } from '../sdk/responsive.js';
import { DesignUnits } from '../sdk/themeScope.js';
import { insets, keyboard, windowSize } from '../sdk/viewport.js';
import { Column } from './Column.jsx';
import {
  ScreenTransition,
  type ScreenTransitionProps,
} from './ScreenTransition.jsx';
import type { ColumnProps } from './types.js';

export interface ScreenProps extends Omit<ColumnProps, 'padding' | 'scale'> {
  /**
   * The coordinate space the children are laid out in, scaled to the
   * viewport. Defaults to the project's `app.designSize` on TV targets;
   * without one the children use the viewport's own units.
   */
  designSize?: DesignSize;
  /**
   * What happens when the viewport's aspect ratio differs from the design's.
   * `extend` (the default) fills the viewport: the design space grows along
   * the spare axis, so lay out with flex. `contain` keeps the design size
   * exactly and centres it, leaving bars in the theme's background colour.
   */
  fit?: 'extend' | 'contain';
  /**
   * Space between the safe area and the content on every edge, in design
   * units. Default: the platform's horizontal margin (`layoutMargin()`) on
   * the left and right, and none at the top and bottom.
   */
  padding?: number;
  /**
   * The safe-area edges the screen keeps its content clear of. Default: all
   * four. The others are left to the children, which read them with
   * `useInsets()` (a tab bar that draws under the home indicator and pads
   * only its labels).
   */
  safeAreaEdges?: readonly Edge[];
  /**
   * Keep the focused element above the software keyboard: the screen moves
   * up with the keyboard, just enough to show it (Android's `adjustPan`),
   * and its layout stays as it is. Default true. Its children see the
   * keyboard as handled, so a `KeyboardAvoidingView` inside does nothing.
   */
  avoidKeyboard?: boolean;
  /**
   * While the software keyboard is up, a tap on the screen's empty space
   * dismisses it (React Native's `keyboardShouldPersistTaps="never"`). A tap
   * on a control still reaches the control. Default: on hosts with touch.
   */
  dismissKeyboardOnTap?: boolean;
  /** Animate this screen when the route mounts or leaves. */
  motion?: ScreenTransitionProps['motion'];
}

/**
 * The root of a screen: fills the viewport with the theme's background, keeps
 * its children inside the safe area and the focused one above the software
 * keyboard, lays them out as a column and moves focus between them. The
 * column is inset rather than padded, so a `Spacer` shares exactly the space
 * inside the safe area. The geometry is computed when the window or its
 * insets change, never per frame, and the keyboard does not change it: the
 * column moves up with the keyboard in one renderer animation. The children
 * see the edges it applies as consumed (`useInsets()`), so a `SafeArea`
 * inside does not apply them again.
 */
export function Screen(props: ScreenProps): JSX.Element {
  // The screen scales its content by the design size wherever it is drawn,
  // a portal included: the theme read inside it is in design units.
  return (
    <DesignUnits>
      <ScreenFrame {...props} />
    </DesignUnits>
  );
}

function ScreenFrame(props: ScreenProps): JSX.Element {
  const scope = useContext(AppScope);
  const theme = () => useTheme();
  const [local, rest] = splitProps(props, [
    'designSize',
    'motion',
    'fit',
    'padding',
    'gap',
    'safeAreaEdges',
    'avoidKeyboard',
    'dismissKeyboardOnTap',
    'onMouseClick',
    'children',
  ]);
  const edges = () => local.safeAreaEdges ?? allEdges;
  const avoid = () => local.avoidKeyboard !== false;
  // Moved by keyboard avoidance only: the frame memo owns the column's box.
  let layer: ElementNode | undefined;
  avoidKeyboard({ layer: () => layer, enabled: avoid });
  type Click = ElementNode['onMouseClick'];
  const appClick = () => local.onMouseClick as Click;
  const tapOutside: Click = function (point, node) {
    dismissKeyboard();
    appClick()?.call(this, point, node);
  };
  // Set only while the keyboard is up, so hit-testing is unchanged otherwise.
  // The screen's root takes a tap anywhere no control takes it (the column's
  // empty space, the margins, the safe area); it is never moved, so it never
  // reads as content pushed off screen. A column with the app's own click
  // takes the taps on its empty space and dismisses too.
  const dismissing = () =>
    keyboard().height > 0 && (local.dismissKeyboardOnTap ?? supports('touch'));
  const dismissOnTap = (): Click =>
    dismissing() ? () => dismissKeyboard() : undefined;
  const onMouseClick = (): Click =>
    appClick() !== undefined && dismissing() ? tapOutside : appClick();
  const frame = createMemo(() => {
    const v = windowSize();
    const area = insets('safeArea');
    const safe = (edge: Edge) => (edges().includes(edge) ? area[edge] : 0);
    const design = local.designSize ?? scope?.designSize;
    const scale = design
      ? Math.min(v.width / design.width, v.height / design.height)
      : 1;
    const contain = design !== undefined && local.fit === 'contain';
    const width = contain ? design.width : v.width / scale;
    const height = contain ? design.height : v.height / scale;
    // The bars `contain` leaves already keep content away from the edges.
    const barX = (v.width - width * scale) / 2;
    const barY = (v.height - height * scale) / 2;
    // An explicit padding is every edge's. The default is the platform's
    // horizontal margin, on screen whatever the design scale, and nothing
    // at the top and bottom, as UIKit's and Material's margins.
    const padding = local.padding as number | undefined;
    const padX = padding ?? layoutMargin() / scale;
    const padY = padding ?? 0;
    const inset = (edge: number, bar: number, pad: number) =>
      Math.max(0, edge - bar) / scale + pad;
    const left = inset(safe('left'), barX, padX);
    const top = inset(safe('top'), barY, padY);
    // Insets wider than the window leave an empty box, never a negative one.
    const w = Math.max(0, width - left - inset(safe('right'), barX, padX));
    const h = Math.max(0, height - top - inset(safe('bottom'), barY, padY));
    return {
      scale,
      width: w,
      height: h,
      // A node scales about its centre: put the column's centre where the
      // centre of the padded design box lands on screen.
      x: barX + (left + w / 2) * scale - w / 2,
      y: barY + (top + h / 2) * scale - h / 2,
    };
  });
  return (
    <ScreenTransition
      motion={local.motion ?? false}
      width={windowSize().width}
      height={windowSize().height}
      color={theme().colors.background}
      onMouseClick={dismissOnTap()}
    >
      <view ref={layer} width={windowSize().width} height={windowSize().height}>
        <Column
          scroll="none"
          alignItems="flexStart"
          autofocus
          {...rest}
          onMouseClick={onMouseClick()}
          x={frame().x}
          y={frame().y}
          width={frame().width}
          height={frame().height}
          scale={frame().scale}
          gap={(local.gap as number | undefined) ?? theme().spacing(6)}
          flexBoundary="fixed"
        >
          <InsetScope
            consume={edges()}
            keyboard={avoid()}
            scale={frame().scale}
          >
            {local.children as JSX.Element}
          </InsetScope>
        </Column>
      </view>
    </ScreenTransition>
  );
}
