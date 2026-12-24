import { splitProps, type JSX } from 'solid-js';
import type { NodeProps } from '@solid-multiplatform/platform';
import type { NodeStyles, TextStyles } from '../core/intrinsicTypes.js';
import { useThemeAccessor, type Theme } from '../sdk/theme.jsx';

export interface ButtonProps extends Omit<NodeProps, 'children'> {
  /** Remote or keyboard Enter, a pointer click and a tap all call it. */
  onPress?: () => void;
  /** Shown dimmed, skipped by focus and not activated. */
  disabled?: boolean;
  /** The label. */
  children?: string | number | (string | number)[];
}

// The resting, hover, focus and pressed fills, and the label's colours, in
// one style each: a state goes back to the style's value when it ends.
const buttonStyle = (theme: Theme): NodeStyles => ({
  color: theme.colors.surfaceRaised,
  $hover: { color: theme.colors.border },
  $focus: { color: theme.colors.focus },
  $pressed: { color: theme.colors.primary },
});
const labelStyle = (theme: Theme): TextStyles => ({
  color: theme.colors.text,
  $focus: { color: theme.colors.onPrimary },
  $pressed: { color: theme.colors.onPrimary },
});

/**
 * A button drawn in the scene: as wide as its label and the theme's padding,
 * the theme's control height, with the theme's focus, hover and pressed
 * colours (read when the button is created). Assistive technology reads it
 * as a button named by its label.
 */
export function Button(props: ButtonProps): JSX.Element {
  const theme = useThemeAccessor();
  const [local, rest] = splitProps(props, ['onPress', 'disabled', 'children']);
  // A style is set once (Config.lockStyles), so the colours in these keep the
  // theme the button was created with; its sizes follow the theme. Built
  // here, not in JSX: beside a spread an `@once` prop is still tracked.
  const style = buttonStyle(theme());
  const label = labelStyle(theme());
  return (
    <view
      display="flex"
      alignItems="center"
      // The width follows the label. The height is the family's control
      // height: a row does not add cross-axis padding to a height it
      // derives from its children.
      height={theme().metrics.controlHeight}
      padding={[0, theme().spacing(6)]}
      alpha={local.disabled ? 0.4 : 1}
      skipFocus={local.disabled}
      ariaDisabled={local.disabled}
      cursorStyle={local.disabled ? 'not-allowed' : 'pointer'}
      forwardStates
      style={style}
      {...rest}
      // The button takes its Enter (a tap presses it too): it does not go on
      // to a container's own Enter.
      onEnter={() => {
        if (!local.disabled) local.onPress?.();
        return true;
      }}
    >
      <text fontSize={theme().typography.body} style={label}>
        {local.children as string}
      </text>
    </view>
  );
}
