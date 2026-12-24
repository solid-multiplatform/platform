import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  untrack,
  type JSX,
} from 'solid-js';
import { activeElement } from '../core/activeElement.js';
import type { ElementNode } from '../core/elementNode.js';
import type { ForwardFocusHandler } from '../core/focusKeyTypes.js';
import type { NodeStyles } from '../core/intrinsicTypes.js';
import type { Rect } from '../sdk/input.js';
import { formatDate } from '../sdk/i18n.js';
import { focusRing, useThemeAccessor, type Theme } from '../sdk/theme.jsx';
import { Modal } from './Modal.jsx';
import {
  handleNavigation,
  navigableForwardFocus,
} from './utils/handleNavigation.js';
import { overlayRoom } from './utils/overlayRoom.js';

// The panel and its rows are the containers `Row` and `Column` are, without
// their flex layout: the calendar keeps its own positions.
const onUp = handleNavigation('up');
const onDown = handleNavigation('down');
const onLeft = handleNavigation('left');
const onRight = handleNavigation('right');

/** A button of the picker: a focus ring while focus is visible on it. */
function PickerButton(props: {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  /** Read by assistive technology when the label is a symbol. */
  ariaLabel?: string;
  primary?: boolean;
  fontSize: number;
  onPress(): void;
}): JSX.Element {
  // Drawn in the picker's portal: the theme is in window units there.
  const theme = useThemeAccessor();
  // The ring of the filled action takes the text colour, which every theme
  // sets against its surfaces (the focus colour can be the fill's own).
  const style = (): NodeStyles =>
    focusRing(theme(), props.primary ? theme().colors.text : undefined);
  return (
    <view
      x={props.x}
      y={props.y}
      width={props.width}
      height={props.height}
      color={
        props.primary ? theme().colors.primary : theme().colors.surfaceRaised
      }
      borderRadius={theme().radius.small}
      style={/* @once */ style()}
      role="button"
      ariaLabel={props.ariaLabel ?? props.label}
      // The button takes its Enter: it does not go on to the panel's.
      onEnter={() => {
        props.onPress();
        return true;
      }}
      cursorStyle="pointer"
    >
      <text
        x={0}
        y={(props.height - props.fontSize) / 2}
        width={props.width}
        contain="width"
        maxLines={1}
        textAlign="center"
        fontSize={props.fontSize}
        color={props.primary ? theme().colors.onPrimary : theme().colors.text}
      >
        {props.label}
      </text>
    </view>
  );
}

const valueOf = (
  value:
    | Date
    | number
    | string
    | (() => Date | number | string | undefined)
    | undefined,
): Date => {
  const resolved = typeof value === 'function' ? value() : value;
  if (resolved === undefined) return new Date();
  return resolved instanceof Date ? new Date(resolved) : new Date(resolved);
};

const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());

// The host may have no `Intl` (the desktop runtime embeds Hermes without it):
// `formatDate` then throws for both the locale and its own fallback. The
// labels are what a picker cannot open without, so each has an English one
// the exception falls back to — the dialog must render and take keys.
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
// Narrow weekday initials, Sunday first, as formatDate({ weekday: 'narrow' }).
const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

const formatOr = (
  date: Date,
  options: Intl.DateTimeFormatOptions,
  fallback: string,
): string => {
  try {
    return formatDate(date, options);
  } catch {
    return fallback;
  }
};

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

// ---------------------------------------------------------------------------
// Geometry. Text is not measured here: a character is taken as EM of its
// size (on the wide side for digits and Latin text), and a line as LINE.
// ---------------------------------------------------------------------------

const EM = 0.6;
const LINE = 1.3;
const lineOf = (size: number) => Math.round(size * LINE);
const widthOf = (chars: number, size: number) => Math.ceil(chars * EM * size);
/** The largest size, up to `size`, at which `chars` characters fit `width`. */
const fitSize = (size: number, chars: number, width: number) =>
  Math.max(1, Math.min(size, Math.floor(width / (Math.max(1, chars) * EM))));
/** Lines `text` wraps to across `width` at `size`. */
const linesOf = (text: string, size: number, width: number) => {
  let lines = 0;
  for (const line of text.split('\n'))
    lines += Math.max(1, Math.ceil(widthOf(line.length, size) / width));
  return lines;
};

/** A month never shows more than six weeks: the grid keeps room for six. */
const WEEKS = 6;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where everything in the picker goes, in window units. */
interface PickerLayout {
  /** The panel in window coordinates; its height is what the room shows. */
  panel: Box;
  /** The content's height. Past the panel's, the panel clips and scrolls. */
  content: number;
  /** The title, month row, time and actions stand beside the calendar. */
  beside: boolean;
  title: Box;
  titleSize: number;
  /** The month row: the previous-month button, the month, the next. */
  header: Box;
  button: number;
  /** The month's label, between the buttons. */
  monthX: number;
  monthWidth: number;
  monthSize: number;
  weekdays: Box;
  weekdaySize: number;
  /** Six weeks high. Its days start at the column of the month's first. */
  grid: Box;
  cellWidth: number;
  cellHeight: number;
  daySize: number;
  /** Height 0 without a time. */
  time: Box;
  /** "Time"'s width; 0 when the row has no room for it. */
  timeLabel: number;
  /** Where the hour and the minute start; each has its stepper after it. */
  hourX: number;
  minuteX: number;
  timeValue: number;
  stepper: number;
  timeSize: number;
  actions: Box;
  cancelX: number;
  cancel: number;
  doneX: number;
  done: number;
  actionSize: number;
}

/**
 * Lays the picker out in `room` with the theme's type and sizes: nothing is
 * scaled to fit. Day cells divide the panel's width and are never narrower or
 * shorter than the family's touch target; the panel is as wide as the
 * family's dialog, or the room when seven touch targets need it. Where the
 * stack is taller than the room (a phone on its side, a TV at 720), the
 * title, month row, time and actions move beside the calendar, as the
 * system pickers do in compact height. What still does not fit is clipped by
 * the panel and scrolls to keyboard focus.
 */
function layoutPicker(
  t: Theme,
  room: Rect,
  withTime: boolean,
  title: string,
  monthChars: number,
): PickerLayout {
  const { minTarget, controlHeight: control, gutter } = t.metrics;
  const gap = t.spacing(2);
  const inset = t.spacing(1);
  const pad = Math.round(control / 3);
  const body = t.typography.body;
  // A day cell holds two digits of body type and is a touch target.
  const cellMin = Math.max(minTarget, widthOf(2, body) + 2 * inset);
  // The family's dialog width, or what seven such cells take.
  const widest = Math.max(t.metrics.dialogWidth, 7 * cellMin + 2 * pad);
  const wide = Math.max(0, room.width - 2 * gutter);

  const cells = (gridWidth: number) => {
    const cellWidth = Math.floor(gridWidth / 7);
    // Two digits fit their cell; past a large text size, the cell bounds
    // the type rather than the type the cell.
    const daySize = Math.min(
      body,
      Math.max(1, Math.floor((cellWidth - 2 * inset) / (2 * EM))),
    );
    const weekdaySize = fitSize(t.typography.label, 1, cellWidth);
    return {
      cellWidth,
      cellHeight: Math.max(minTarget, lineOf(daySize) + 2 * gap),
      daySize,
      weekdaySize,
      weekdayHeight: lineOf(weekdaySize),
    };
  };
  const monthRow = (width: number) => {
    const monthWidth = Math.max(0, width - 2 * control - 2 * gap);
    return {
      monthX: control + gap,
      monthWidth,
      monthSize: fitSize(body, monthChars, monthWidth),
    };
  };
  const titleHeight = (width: number) =>
    linesOf(title, t.typography.title, width) * lineOf(t.typography.title);

  // The time row: "Time", then the hour and its stepper and the minute and
  // its stepper at the row's end. A narrow row drops the label, then takes
  // the steppers down to the touch target, then the type.
  const timeValue = (size: number) => widthOf(2, size) + 2 * inset;
  const timeGroup = (size: number, stepper: number) =>
    2 * (timeValue(size) + stepper) + gap;
  const timeRow = (width: number) => {
    let size = body;
    let stepper = control;
    if (timeGroup(size, stepper) > width)
      stepper = Math.max(minTarget, lineOf(size));
    if (timeGroup(size, stepper) > width)
      size = Math.max(
        1,
        Math.floor((width - gap - 2 * stepper - 4 * inset) / (4 * EM)),
      );
    const hourX = Math.max(0, width - timeGroup(size, stepper));
    const label = hourX - gap;
    return {
      timeLabel: label >= widthOf(4, size) ? label : 0,
      hourX,
      minuteX: hourX + timeValue(size) + stepper + gap,
      timeValue: timeValue(size),
      stepper,
      timeSize: size,
    };
  };

  // Cancel and Done at the row's end, each at least two controls wide; a
  // row too narrow for both shares itself between them.
  const actionWidth = (chars: number) =>
    Math.max(2 * control, widthOf(chars, body) + 2 * t.spacing(4));
  const actionRow = (width: number) => {
    let cancel = actionWidth(6);
    let done = actionWidth(4);
    let actionSize = body;
    if (cancel + gap + done > width) {
      cancel = done = Math.max(0, Math.floor((width - gap) / 2));
      actionSize = fitSize(body, 6, cancel - 2 * t.spacing(2));
    }
    return {
      cancelX: width - done - gap - cancel,
      cancel,
      doneX: width - done,
      done,
      actionSize,
    };
  };

  // One column: title, month row, weekdays, six weeks, time, actions.
  const stacked = () => {
    let width = Math.min(wide, widest);
    let padX = pad;
    if (width - 2 * pad < 7 * cellMin) {
      // Seven touch targets do not fit between the gutters: the panel takes
      // what they need of the room, and its sides give way first.
      width = Math.min(room.width, 7 * cellMin + 2 * pad);
      padX = Math.max(0, Math.min(pad, Math.floor((width - 7 * cellMin) / 2)));
    }
    const inner = width - 2 * padX;
    const c = cells(inner);
    const gridX = padX + Math.floor((inner - 7 * c.cellWidth) / 2);
    let y = pad;
    const titleBox = { x: padX, y, width: inner, height: titleHeight(inner) };
    y += titleBox.height + gap;
    const header = { x: padX, y, width: inner, height: control };
    y += control + gap;
    const weekdays = {
      x: gridX,
      y,
      width: 7 * c.cellWidth,
      height: c.weekdayHeight,
    };
    y += c.weekdayHeight + inset;
    const grid = {
      x: gridX,
      y,
      width: 7 * c.cellWidth,
      height: WEEKS * c.cellHeight,
    };
    y += grid.height;
    let time = { x: padX, y, width: inner, height: 0 };
    if (withTime) {
      y += gap;
      time = { x: padX, y, width: inner, height: control };
      y += control;
    }
    y += gap;
    const actions = { x: padX, y, width: inner, height: control };
    y += control + pad;
    return {
      width,
      content: y,
      beside: false,
      title: titleBox,
      header,
      ...monthRow(inner),
      weekdays,
      grid,
      time,
      ...c,
      ...timeRow(inner),
      actions,
      ...actionRow(inner),
    };
  };

  // Two columns: the weekdays and the weeks, and beside them the title, the
  // month row, the time and the actions. The month row leaves the calendar
  // so that six weeks of touch-size days fit a phone on its side. The side
  // column is as wide as its rows need at the family's type; the calendar
  // is as wide as in one column, if the room has it.
  const beside = () => {
    const side = Math.max(
      2 * control + 2 * gap + widthOf(monthChars, body),
      withTime ? widthOf(4, body) + gap + timeGroup(body, control) : 0,
      actionWidth(6) + gap + actionWidth(4),
    );
    const column = Math.min(widest - 2 * pad, wide - 3 * pad - side);
    if (column < 7 * cellMin) return undefined;
    const c = cells(column);
    const gridWidth = 7 * c.cellWidth;
    const weekdays = {
      x: pad,
      y: gap,
      width: gridWidth,
      height: c.weekdayHeight,
    };
    const grid = {
      x: pad,
      y: gap + c.weekdayHeight + inset,
      width: gridWidth,
      height: WEEKS * c.cellHeight,
    };
    const calendar = grid.y + grid.height + gap;
    const x = pad + gridWidth + pad;
    let y = gap;
    const titleBox = { x, y, width: side, height: titleHeight(side) };
    y += titleBox.height + gap;
    const header = { x, y, width: side, height: control };
    y += control + gap;
    let time = { x, y, width: side, height: 0 };
    if (withTime) {
      time = { x, y, width: side, height: control };
      y += control + gap;
    }
    // The actions close the side column, level with the calendar's end.
    const actions = {
      x,
      y: Math.max(y, calendar - gap - control),
      width: side,
      height: control,
    };
    return {
      width: x + side + pad,
      content: actions.y + control + gap,
      beside: true,
      title: titleBox,
      header,
      ...monthRow(side),
      weekdays,
      grid,
      time,
      ...c,
      ...timeRow(side),
      actions,
      ...actionRow(side),
    };
  };

  let chosen = stacked();
  // One column, if it leaves a margin above and below it (three quarters of
  // the gutter: 60 on a TV, its title-safe edge); else two, if they are
  // shorter.
  if (chosen.content > room.height - 2 * Math.round((gutter * 3) / 4)) {
    const side = beside();
    if (side !== undefined && side.content < chosen.content) chosen = side;
  }
  const height = Math.min(chosen.content, room.height);
  return {
    ...chosen,
    panel: {
      x: room.x + Math.floor((room.width - chosen.width) / 2),
      y: room.y + Math.floor((room.height - height) / 2),
      width: chosen.width,
      height,
    },
    titleSize: t.typography.title,
    button: control,
  };
}

export interface DatePickerProps {
  visible: boolean | (() => boolean);
  value?:
    | Date
    | number
    | string
    | (() => Date | number | string | undefined)
    | undefined;
  onChange?(date: Date): void;
  onRequestClose?(): void;
  /** Include hour/minute steppers. Defaults to false. */
  withTime?: boolean;
  /** Earliest selectable day. */
  min?: Date;
  /** Latest selectable day. */
  max?: Date;
  title?: string;
  /** Close after pressing Done. Defaults to true. */
  closeOnSelect?: boolean;
}

/**
 * Calendar date/time dialog. Follows the Flutter `DatePickerDialog` /
 * HTML `<input type="date">` pattern: month navigation, the month's weeks,
 * an optional time row, and Cancel/Done actions. The panel uses the shared
 * `Modal` focus trap, barrier and Back/Escape handling, and is laid out
 * from the safe room with the UI family's type and touch targets, never by
 * scaling (see `layoutPicker`).
 */
export function DatePicker(props: DatePickerProps): JSX.Element {
  // The picker is drawn at the window's origin: its sizes are in window units.
  const theme = useThemeAccessor('window');
  const visible = () =>
    typeof props.visible === 'function' ? props.visible() : props.visible;
  const [working, setWorking] = createSignal(new Date());
  const [month, setMonth] = createSignal(new Date());

  createEffect(() => {
    if (!visible()) return;
    const initial = valueOf(props.value);
    setWorking(initial);
    setMonth(new Date(initial.getFullYear(), initial.getMonth(), 1));
  });

  const title = () => props.title ?? 'Select date';
  const daysInMonth = () =>
    new Date(month().getFullYear(), month().getMonth() + 1, 0).getDate();
  const firstWeekday = () => month().getDay();
  const days = createMemo(() =>
    Array.from({ length: daysInMonth() }, (_, index) => index + 1),
  );
  const weekdayLabels = () =>
    Array.from({ length: 7 }, (_, index) =>
      formatOr(
        new Date(2024, 0, 7 + index),
        { weekday: 'narrow' },
        WEEKDAYS[index]!,
      ),
    );
  const monthLabel = () =>
    formatOr(
      month(),
      { month: 'long', year: 'numeric' },
      `${MONTHS[month().getMonth()]} ${month().getFullYear()}`,
    );

  // The month's type is sized for the longest label ("September 2026"), so
  // that it does not change from month to month.
  const monthChars = createMemo(() => Math.max(14, monthLabel().length));
  const layout = createMemo(() =>
    layoutPicker(
      theme(),
      overlayRoom(),
      props.withTime === true,
      title(),
      monthChars(),
    ),
  );

  const disabled = (date: Date) => {
    if (props.min && startOfDay(date) < startOfDay(props.min)) return true;
    if (props.max && startOfDay(date) > startOfDay(props.max)) return true;
    return false;
  };

  const chooseDay = (day: number) => {
    const next = new Date(
      month().getFullYear(),
      month().getMonth(),
      day,
      working().getHours(),
      working().getMinutes(),
    );
    if (disabled(next)) return;
    setWorking(next);
  };

  const shiftMonth = (delta: number) => {
    setMonth(
      (current) =>
        new Date(current.getFullYear(), current.getMonth() + delta, 1),
    );
  };

  const shiftTime = (minutes: number) => {
    const next = new Date(working());
    next.setMinutes(next.getMinutes() + minutes);
    setWorking(next);
  };

  const done = () => {
    props.onChange?.(new Date(working()));
    if (props.closeOnSelect !== false) props.onRequestClose?.();
  };

  let body: ElementNode | undefined;
  let header: ElementNode | undefined;
  let grid: ElementNode | undefined;
  let timeRow: ElementNode | undefined;
  let actions: ElementNode | undefined;

  /** The body's row that holds focus. */
  const focusedRow = (): ElementNode | undefined => {
    let node = activeElement();
    while (node !== undefined && node.parent !== body) node = node.parent;
    return node;
  };

  /**
   * Beside the calendar, the month row, the time and the actions are one
   * column: Up and Down move along it, to what is drawn above or below, and
   * Left goes back to the days. In one column the body's rows are in reading
   * order and its own Up and Down move between them.
   */
  const sideStep = (delta: number): boolean => {
    if (!layout().beside) return false;
    const column = [header, props.withTime ? timeRow : undefined, actions];
    const at = focusedRow();
    const index = at === undefined ? -1 : column.indexOf(at);
    if (index < 0) return false;
    for (let i = index + delta; i >= 0 && i < column.length; i += delta) {
      const row = column[i];
      if (row === undefined) continue;
      row.setFocus();
      return true;
    }
    return false;
  };

  // The grid's children are the days of the month in order: day 1 is first.
  const focusDay = (day: number) =>
    (grid?.children[day - 1] as ElementNode | undefined)?.setFocus();

  // Focus enters the grid on the chosen day, or on the 1st of another month.
  const enterGrid: ForwardFocusHandler = () => {
    const chosen = working();
    const shown = month();
    const day =
      chosen.getFullYear() === shown.getFullYear() &&
      chosen.getMonth() === shown.getMonth()
        ? chosen.getDate()
        : 1;
    if (grid?.children[day - 1] === undefined) return false;
    focusDay(day);
    return true;
  };

  /**
   * The day the next arrow step starts from. Focus is normally on a day; if
   * it is on the grid itself — the day children were not inserted yet when
   * the dialog took focus — start from the chosen day instead of losing every
   * direction (`children.indexOf(grid)` is -1).
   */
  const currentDay = (): number => {
    const active = activeElement();
    if (grid !== undefined && active !== grid) {
      const index = grid.children.indexOf(active as ElementNode);
      if (index >= 0) return index + 1;
    }
    const chosen = working();
    const shown = month();
    return chosen.getFullYear() === shown.getFullYear() &&
      chosen.getMonth() === shown.getMonth()
      ? chosen.getDate()
      : 1;
  };

  /**
   * Left and Right move by a day and cross into the next month; Up and Down
   * move by a week and, past the first or last week, leave the grid for the
   * row above or below it (the key is not taken).
   */
  const moveDay = (delta: number): boolean => {
    if (grid === undefined) return false;
    const day = currentDay();
    const target = day + delta;
    const outside = target < 1 || target > daysInMonth();
    if (outside && (delta === 7 || delta === -7)) return false;
    const next = new Date(month().getFullYear(), month().getMonth(), target);
    if (disabled(next)) return true;
    if (outside) {
      // The other month's days exist once this key's updates have run.
      pendingDay = next.getDate();
      setMonth(new Date(next.getFullYear(), next.getMonth(), 1));
    } else {
      focusDay(target);
    }
    return true;
  };
  let pendingDay: number | undefined;
  createEffect(() => {
    month();
    if (pendingDay === undefined) return;
    const day = pendingDay;
    pendingDay = undefined;
    focusDay(day);
  });

  // An over-tall panel clips its content, which moves to keep the focused
  // control in sight. It runs on a focus move while the picker is open, and
  // never otherwise. (Dragging the content waits for the scroll track's
  // viewports.)
  const [scrollY, setScrollY] = createSignal(0);
  const overTall = () => layout().content > layout().panel.height;
  createEffect(() => {
    if (!visible() || !overTall()) {
      setScrollY(0);
      return;
    }
    const focused = activeElement();
    const view = layout().panel.height;
    let top = 0;
    let node = focused;
    while (node !== undefined && node !== body) {
      top += node.y || 0;
      node = node.parent;
    }
    if (focused === undefined || node !== body) return;
    const margin = theme().spacing(2);
    const current = untrack(scrollY);
    let next = current;
    if (top - margin < current) next = top - margin;
    else if (top + focused.height + margin > current + view)
      next = top + focused.height + margin - view;
    setScrollY(Math.max(0, Math.min(layout().content - view, next)));
  });

  // A day's ring takes the text colour, which shows on the panel and on the
  // chosen day's fill alike.
  const dayStyle = (): NodeStyles => focusRing(theme(), theme().colors.text);

  return (
    <Modal
      visible={visible()}
      onRequestClose={() => props.onRequestClose?.()}
      label={title()}
      transparent
      // The panel is placed in the room in window coordinates: the insets
      // apply once, there.
      useSafeArea={false}
      initialFocus={() => body}
    >
      <view
        x={layout().panel.x}
        y={layout().panel.y}
        width={layout().panel.width}
        height={layout().panel.height}
        clipping={overTall()}
        color={theme().colors.surface}
        borderRadius={theme().radius.medium}
        role="none"
        forwardFocus={0}
        onMouseClick={() => true}
        onEnter={() => true}
      >
        {/* Rows in reading order: title, month, weekdays, days, time,
            actions. Up and Down move between the ones that take focus; it
            opens on the days (index 3). An over-tall body scrolls along y
            (`scrollAxis`), which is how the overflow audit knows it moves. */}
        <view
          ref={(node) => {
            body = node as ElementNode;
          }}
          x={0}
          y={-scrollY()}
          width={layout().panel.width}
          height={layout().content}
          scrollAxis={overTall() ? 'y' : undefined}
          role="none"
          selected={3}
          forwardFocus={navigableForwardFocus}
          onUp={function (this: ElementNode, ...args) {
            return sideStep(-1) || onUp.apply(this, args);
          }}
          onDown={function (this: ElementNode, ...args) {
            return sideStep(1) || onDown.apply(this, args);
          }}
          // Beside the calendar, Left from the side column goes back to the
          // days.
          onLeft={() => {
            if (!layout().beside || grid === undefined) return false;
            grid.setFocus();
            return true;
          }}
        >
          <text
            skipFocus
            x={layout().title.x}
            y={layout().title.y}
            width={layout().title.width}
            contain="width"
            fontSize={layout().titleSize}
            color={theme().colors.text}
          >
            {title()}
          </text>

          {/* Left on the first button and Right on the last change the
              month as the buttons themselves do; beside the calendar, Left
              on the first goes back to the days instead. */}
          <view
            ref={(node) => {
              header = node as ElementNode;
            }}
            x={layout().header.x}
            y={layout().header.y}
            width={layout().header.width}
            height={layout().header.height}
            selected={0}
            forwardFocus={navigableForwardFocus}
            onLeft={function (this: ElementNode, ...args) {
              if (onLeft.apply(this, args) === true) return true;
              if (layout().beside) return false;
              shiftMonth(-1);
              return true;
            }}
            onRight={function (this: ElementNode, ...args) {
              if (onRight.apply(this, args) !== true) shiftMonth(1);
              return true;
            }}
          >
            <PickerButton
              x={0}
              y={0}
              width={layout().button}
              height={layout().button}
              label="<"
              ariaLabel="Previous month"
              fontSize={theme().typography.body}
              onPress={() => shiftMonth(-1)}
            />
            <text
              skipFocus
              x={layout().monthX}
              y={(layout().header.height - layout().monthSize) / 2}
              width={layout().monthWidth}
              contain="width"
              maxLines={1}
              textAlign="center"
              fontSize={layout().monthSize}
              color={theme().colors.text}
            >
              {monthLabel()}
            </text>
            <PickerButton
              x={layout().header.width - layout().button}
              y={0}
              width={layout().button}
              height={layout().button}
              label=">"
              ariaLabel="Next month"
              fontSize={theme().typography.body}
              onPress={() => shiftMonth(1)}
            />
          </view>

          <view
            skipFocus
            x={layout().weekdays.x}
            y={layout().weekdays.y}
            width={layout().weekdays.width}
            height={layout().weekdays.height}
          >
            <For each={weekdayLabels()}>
              {(label, index) => (
                <text
                  x={index() * layout().cellWidth}
                  y={0}
                  width={layout().cellWidth}
                  contain="width"
                  maxLines={1}
                  textAlign="center"
                  fontSize={layout().weekdaySize}
                  color={theme().colors.textMuted}
                >
                  {label}
                </text>
              )}
            </For>
          </view>

          <view
            ref={(node) => {
              grid = node as ElementNode;
            }}
            x={layout().grid.x}
            y={layout().grid.y}
            width={layout().grid.width}
            height={layout().grid.height}
            forwardFocus={enterGrid}
            onLeft={() => moveDay(-1)}
            onRight={() => moveDay(1)}
            onUp={() => moveDay(-7)}
            onDown={() => moveDay(7)}
            // Focus can land on the grid itself (the body is its forwardFocus
            // fallback); Enter then picks the day arrows would start from.
            onEnter={() => {
              chooseDay(currentDay());
              return true;
            }}
          >
            {/* One cell per day of the month, kept across months: a new
                month moves them. A tap focuses a day and presses Enter. */}
            <For each={days()}>
              {(day) => {
                const date = () =>
                  new Date(month().getFullYear(), month().getMonth(), day);
                const slot = () => firstWeekday() + day - 1;
                const selected = () => sameDay(date(), working());
                const isDisabled = () => disabled(date());
                return (
                  <view
                    x={(slot() % 7) * layout().cellWidth}
                    y={Math.floor(slot() / 7) * layout().cellHeight}
                    width={layout().cellWidth}
                    height={layout().cellHeight}
                    color={selected() ? theme().colors.primary : 0x00000000}
                    borderRadius={theme().radius.small}
                    style={/* @once */ dayStyle()}
                    ariaSelected={selected()}
                    ariaDisabled={isDisabled()}
                    onEnter={() => {
                      chooseDay(day);
                      return true;
                    }}
                    cursorStyle={isDisabled() ? 'not-allowed' : 'pointer'}
                  >
                    <text
                      x={0}
                      y={(layout().cellHeight - layout().daySize) / 2}
                      width={layout().cellWidth}
                      contain="width"
                      maxLines={1}
                      textAlign="center"
                      fontSize={layout().daySize}
                      color={
                        selected()
                          ? theme().colors.onPrimary
                          : isDisabled()
                            ? theme().colors.textMuted
                            : theme().colors.text
                      }
                    >
                      {String(day)}
                    </text>
                  </view>
                );
              }}
            </For>
          </view>

          {/* Always a row of the body, so that the rows keep their places;
              without a time it is empty and passed over. */}
          <view
            ref={(node) => {
              timeRow = node as ElementNode;
            }}
            skipFocus={!props.withTime}
            x={layout().time.x}
            y={layout().time.y}
            width={layout().time.width}
            height={layout().time.height}
            selected={2}
            forwardFocus={navigableForwardFocus}
            onLeft={onLeft}
            onRight={onRight}
          >
            <Show when={props.withTime}>
              <text
                skipFocus
                x={0}
                y={(layout().time.height - layout().timeSize) / 2}
                width={layout().timeLabel}
                alpha={layout().timeLabel > 0 ? 1 : 0}
                contain="width"
                maxLines={1}
                fontSize={layout().timeSize}
                color={theme().colors.textMuted}
              >
                Time
              </text>
              <text
                skipFocus
                x={layout().hourX}
                y={(layout().time.height - layout().timeSize) / 2}
                width={layout().timeValue}
                contain="width"
                maxLines={1}
                textAlign="center"
                fontSize={layout().timeSize}
                color={theme().colors.text}
              >
                {String(working().getHours()).padStart(2, '0')}
              </text>
              <PickerButton
                x={layout().hourX + layout().timeValue}
                y={0}
                width={layout().stepper}
                height={layout().time.height}
                label="+"
                ariaLabel="Add an hour"
                fontSize={layout().timeSize}
                onPress={() => shiftTime(60)}
              />
              <text
                skipFocus
                x={layout().minuteX}
                y={(layout().time.height - layout().timeSize) / 2}
                width={layout().timeValue}
                contain="width"
                maxLines={1}
                textAlign="center"
                fontSize={layout().timeSize}
                color={theme().colors.text}
              >
                {String(working().getMinutes()).padStart(2, '0')}
              </text>
              <PickerButton
                x={layout().minuteX + layout().timeValue}
                y={0}
                width={layout().stepper}
                height={layout().time.height}
                label="+"
                ariaLabel="Add 5 minutes"
                fontSize={layout().timeSize}
                onPress={() => shiftTime(5)}
              />
            </Show>
          </view>

          {/* Focus arrives on Done, the action a chosen day leads to. */}
          <view
            ref={(node) => {
              actions = node as ElementNode;
            }}
            x={layout().actions.x}
            y={layout().actions.y}
            width={layout().actions.width}
            height={layout().actions.height}
            selected={1}
            forwardFocus={navigableForwardFocus}
            onLeft={onLeft}
            onRight={onRight}
          >
            <PickerButton
              x={layout().cancelX}
              y={0}
              width={layout().cancel}
              height={layout().actions.height}
              label="Cancel"
              fontSize={layout().actionSize}
              onPress={() => props.onRequestClose?.()}
            />
            <PickerButton
              x={layout().doneX}
              y={0}
              width={layout().done}
              height={layout().actions.height}
              label="Done"
              primary
              fontSize={layout().actionSize}
              onPress={done}
            />
          </view>
        </view>
      </view>
    </Modal>
  );
}
