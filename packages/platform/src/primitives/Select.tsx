import { createMemo, createSignal, type JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import { sceneRect } from '../core/utils.js';
import { focusRing, useThemeAccessor } from '../sdk/theme.jsx';
import { Menu } from './Menu.jsx';
import { controlWidth } from './utils/controlWidth.js';

const valueOf = <T,>(value: T | (() => T)): T =>
  typeof value === 'function' ? (value as () => T)() : value;

export interface SelectOption<T> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface SelectProps<T> {
  x?: number;
  y?: number;
  /**
   * The trigger's width. When omitted, a menu's width, never wider than the
   * safe room less its gutters.
   */
  width?: number;
  /** The trigger's height. The UI family's control height when omitted. */
  height?: number;
  value: T | (() => T);
  options: readonly SelectOption<T>[];
  onChange?(value: T): void;
  /** Accessible name for the trigger and menu. */
  label?: string;
  placeholder?: string;
}

/**
 * Dropdown select built from `Menu`/`Popover`: the trigger shows the current
 * label, Enter or a tap opens the anchored list, and choosing an option
 * closes it and returns focus to the trigger.
 * This is the Flutter `DropdownButton` / HTML `<select>` shape.
 */
export function Select<T>(props: SelectProps<T>): JSX.Element {
  const theme = useThemeAccessor();
  const [open, setOpen] = createSignal(false);
  const width = () => props.width ?? controlWidth(theme());
  const height = () => props.height ?? theme().metrics.controlHeight;
  const fontSize = () => theme().typography.body;
  const inset = () => theme().spacing(4);
  // The arrow is two bars, not a glyph: no font has to carry it. Each bar
  // is a little over half the type size and turns about its centre; the
  // right one ends `inset` from the trigger's edge.
  const bar = () => Math.round(fontSize() * 0.6);
  const thickness = () => Math.max(2, Math.round(fontSize() / 8));
  const reach = () => bar() * Math.SQRT1_2 * 0.5;
  const rightBar = () => width() - inset() - reach();
  const leftBar = () => rightBar() - bar() * 0.6;
  const selected = () =>
    props.options.find((option) =>
      Object.is(option.value, valueOf(props.value)),
    );
  let trigger: ElementNode | undefined;
  // Where the trigger is drawn, whatever it is nested in and however its
  // ancestors are scaled: read once, when the menu opens. `Popover` keeps
  // the menu inside the safe room.
  const anchor = createMemo(() =>
    open() && trigger !== undefined
      ? sceneRect(trigger)
      : { x: props.x ?? 0, y: props.y ?? 0, width: width(), height: height() },
  );
  const selectedIndex = () => {
    const value = valueOf(props.value);
    return Math.max(
      0,
      props.options.findIndex((option) => Object.is(option.value, value)),
    );
  };

  return (
    <>
      <view
        ref={(node) => {
          trigger = node as ElementNode;
        }}
        x={props.x ?? 0}
        y={props.y ?? 0}
        width={width()}
        height={height()}
        color={theme().colors.surfaceRaised}
        borderRadius={theme().radius.small}
        style={/* @once */ focusRing(theme())}
        ariaLabel={props.label}
        ariaValueText={props.label ? selected()?.label : undefined}
        ariaExpanded={open()}
        onEnter={() => setOpen((value) => !value)}
        cursorStyle="pointer"
      >
        <text
          x={inset()}
          y={(height() - fontSize()) / 2}
          width={Math.max(
            0,
            leftBar() - reach() - theme().spacing(2) - inset(),
          )}
          contain="width"
          maxLines={1}
          fontSize={fontSize()}
          color={selected() ? theme().colors.text : theme().colors.textMuted}
        >
          {selected()?.label ?? props.placeholder ?? 'Select'}
        </text>
        <view
          skipFocus
          x={leftBar() - bar() / 2}
          y={(height() - thickness()) / 2}
          width={bar()}
          height={thickness()}
          rotation={Math.PI / 4}
          color={theme().colors.textMuted}
        />
        <view
          skipFocus
          x={rightBar() - bar() / 2}
          y={(height() - thickness()) / 2}
          width={bar()}
          height={thickness()}
          rotation={-Math.PI / 4}
          color={theme().colors.textMuted}
        />
      </view>
      <Menu
        visible={open}
        anchor={anchor}
        selected={selectedIndex()}
        label={props.label ?? 'Select'}
        items={props.options.map((option, index) => ({
          label: option.label,
          disabled: option.disabled,
          checked: index === selectedIndex(),
          onSelect: () => {
            props.onChange?.(option.value);
            setOpen(false);
          },
        }))}
        onRequestClose={() => setOpen(false)}
      />
    </>
  );
}
