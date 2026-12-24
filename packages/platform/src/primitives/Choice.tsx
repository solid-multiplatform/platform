import { For, type JSX } from 'solid-js';
import type { NodeStyles } from '../core/intrinsicTypes.js';
import { focusRing, useThemeAccessor, type Theme } from '../sdk/theme.jsx';
import {
  handleNavigation,
  navigableForwardFocus,
} from './utils/handleNavigation.js';
import { controlWidth } from './utils/controlWidth.js';

const onUp = handleNavigation('up');
const onDown = handleNavigation('down');

const valueOf = <T,>(value: T | (() => T)): T =>
  typeof value === 'function' ? (value as () => T)() : value;

// A row is clear at rest; focus rings it (only while focus is visible), and
// hover and press dim it.
const rowStyle = (theme: Theme): NodeStyles => ({
  ...focusRing(theme),
  color: 0x00000000,
});

// The box or the dot: a little larger than the label's type.
const markSize = (theme: Theme) => Math.round(theme.typography.body * 1.25);

export interface CheckboxProps {
  x?: number;
  y?: number;
  /**
   * Hit area width, including the label. When omitted, a menu's width,
   * never wider than the safe room less its gutters.
   */
  width?: number;
  /** Hit area height. The UI family's control height when omitted. */
  height?: number;
  label: string;
  checked: boolean | (() => boolean);
  onChange?(checked: boolean): void;
  disabled?: boolean;
}

/**
 * Scene-drawn checkbox. The whole row is one focus target, matching a native
 * checkbox label: Enter (through `onEnter`) or a tap focuses and toggles it.
 */
export function Checkbox(props: CheckboxProps): JSX.Element {
  const theme = useThemeAccessor();
  const checked = () => valueOf(props.checked);
  const width = () => props.width ?? controlWidth(theme());
  const height = () => props.height ?? theme().metrics.controlHeight;
  const box = () => markSize(theme());
  // The check mark's strokes, drawn for a 26-unit box and scaled to this one.
  const k = () => box() / 26;
  const stroke = () => Math.max(2, Math.round(2 * k()));
  // Enter is the row's, handled or not: a tap presses it, and it must not
  // reach a container's own Enter.
  const activate = () => {
    if (!props.disabled) props.onChange?.(!checked());
    return true;
  };

  return (
    <view
      x={props.x ?? 0}
      y={props.y ?? 0}
      width={width()}
      height={height()}
      style={/* @once */ rowStyle(theme())}
      borderRadius={theme().radius.small}
      role="checkbox"
      ariaLabel={props.label}
      ariaChecked={checked()}
      ariaDisabled={props.disabled}
      onEnter={activate}
      cursorStyle={props.disabled ? 'not-allowed' : 'pointer'}
    >
      <view
        x={theme().spacing(2)}
        y={(height() - box()) / 2}
        width={box()}
        height={box()}
        // An empty box is a well, not a raised chip: it has to read as empty
        // on a card and on a dialog panel alike.
        color={
          checked()
            ? theme().colors.primary
            : props.disabled
              ? theme().colors.surface
              : theme().colors.border
        }
        borderRadius={theme().radius.small}
      >
        {/* Drawn, not a glyph: the MSDF faces an app registers often have no
            checkmark, and a missing glyph is an empty box. */}
        <view
          width={9 * k()}
          height={stroke()}
          x={5 * k()}
          y={14 * k()}
          rotation={0.8}
          color={checked() ? theme().colors.onPrimary : 0x00000000}
        />
        <view
          width={5 * k()}
          height={stroke()}
          x={12 * k()}
          y={17 * k()}
          rotation={-0.8}
          color={checked() ? theme().colors.onPrimary : 0x00000000}
        />
      </view>
      <text
        x={theme().spacing(5) + box()}
        y={(height() - theme().typography.body) / 2}
        width={width() - box() - theme().spacing(7)}
        contain="width"
        maxLines={1}
        fontSize={theme().typography.body}
        color={props.disabled ? theme().colors.textMuted : theme().colors.text}
      >
        {props.label}
      </text>
    </view>
  );
}

export interface RadioProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  label: string;
  selected: boolean | (() => boolean);
  onSelect?(): void;
  disabled?: boolean;
}

/** Scene-drawn radio row, sized and activated like `Checkbox`. */
export function Radio(props: RadioProps): JSX.Element {
  const theme = useThemeAccessor();
  const selected = () => valueOf(props.selected);
  const width = () => props.width ?? controlWidth(theme());
  const height = () => props.height ?? theme().metrics.controlHeight;
  const size = () => markSize(theme());
  // The dot inside a chosen radio.
  const dot = () => size() - 2 * Math.round(size() * 0.27);
  const activate = () => {
    if (!props.disabled) props.onSelect?.();
    return true;
  };

  return (
    <view
      x={props.x ?? 0}
      y={props.y ?? 0}
      width={width()}
      height={height()}
      style={/* @once */ rowStyle(theme())}
      borderRadius={size() / 2}
      role="radio"
      ariaLabel={props.label}
      ariaChecked={selected()}
      ariaDisabled={props.disabled}
      onEnter={activate}
      cursorStyle={props.disabled ? 'not-allowed' : 'pointer'}
    >
      <view
        x={theme().spacing(2)}
        y={(height() - size()) / 2}
        width={size()}
        height={size()}
        color={
          selected()
            ? theme().colors.primary
            : props.disabled
              ? theme().colors.surface
              : theme().colors.border
        }
        borderRadius={size() / 2}
      >
        {selected() ? (
          <view
            x={(size() - dot()) / 2}
            y={(size() - dot()) / 2}
            width={dot()}
            height={dot()}
            color={theme().colors.onPrimary}
            borderRadius={dot() / 2}
          />
        ) : null}
      </view>
      <text
        x={theme().spacing(5) + size()}
        y={(height() - theme().typography.body) / 2}
        width={width() - size() - theme().spacing(7)}
        contain="width"
        maxLines={1}
        fontSize={theme().typography.body}
        color={props.disabled ? theme().colors.textMuted : theme().colors.text}
      >
        {props.label}
      </text>
    </view>
  );
}

export interface RadioGroupOption<T> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface RadioGroupProps<T> {
  x?: number;
  y?: number;
  width?: number;
  value: T | (() => T);
  options: readonly RadioGroupOption<T>[];
  onChange?(value: T): void;
  /** Row height. The UI family's control height when omitted. */
  rowHeight?: number;
  /** Extra space between rows. The theme's `spacing(1)` when omitted. */
  gap?: number;
}

/**
 * Vertical radio group. The selected value is controlled by the app, so a
 * group can be persisted or validated like any other form field.
 */
export function RadioGroup<T>(props: RadioGroupProps<T>): JSX.Element {
  const theme = useThemeAccessor();
  const rowHeight = () => props.rowHeight ?? theme().metrics.controlHeight;
  const gap = () => props.gap ?? theme().spacing(1);
  const width = () => props.width ?? controlWidth(theme());
  const count = () => props.options.length;
  return (
    // Sized by its rows, so that it is a row of a `Column` like any other,
    // and a focus container: focus enters on the chosen radio, Up and Down
    // move between the radios and leave the group at its ends.
    <view
      x={props.x ?? 0}
      y={props.y ?? 0}
      width={width()}
      height={Math.max(0, count() * (rowHeight() + gap()) - gap())}
      role="group"
      selected={Math.max(
        0,
        props.options.findIndex(
          (option) => option.value === valueOf(props.value),
        ),
      )}
      forwardFocus={navigableForwardFocus}
      onUp={onUp}
      onDown={onDown}
    >
      <For each={props.options}>
        {(option, index) => (
          <Radio
            x={0}
            y={index() * (rowHeight() + gap())}
            width={width()}
            height={rowHeight()}
            label={option.label}
            disabled={option.disabled}
            selected={() => valueOf(props.value) === option.value}
            onSelect={() => props.onChange?.(option.value)}
          />
        )}
      </For>
    </view>
  );
}
