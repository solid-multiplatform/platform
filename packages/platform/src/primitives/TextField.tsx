import {
  createEffect,
  createSignal,
  onCleanup,
  untrack,
  useContext,
  type JSX,
} from 'solid-js';
import type { ElementNode } from '@solid-multiplatform/platform';
import { getRenderer } from '../core/lightningInit.js';
import { focusVisible } from '../core/focusManager.js';
import {
  isFocused,
  sceneRect,
  visibleSceneRect,
  type Rect,
} from '../core/utils.js';
import { AppScope } from '../app/context.js';
import { focusVisibility } from '../sdk/capabilities.js';
import type { Editor, EditorHost, EditorOptions } from '../sdk/editor.js';
import type { Point } from '../sdk/input.js';
import { useThemeAccessor } from '../sdk/theme.jsx';
import { controlWidth } from './utils/controlWidth.js';
import { FocusGroupContext } from './utils/focusGroupContext.js';

export interface TextFieldProps {
  /** Drawn above the value, on one line, and given to assistive technology. */
  label: string;
  /** Shown muted while the value is empty. */
  placeholder?: string;
  /** The current value; leave it out to let the field keep its own. */
  value?: string;
  onChange?: (value: string) => void;
  onSubmit?: (value: string) => void;
  /** Draw bullets and ask the host for a password editor. */
  password?: boolean;
  /** Ask the host for a numeric keyboard (one-time code layout). */
  numeric?: boolean;
  multiline?: boolean;
  /** End editing when Return submits a single-line field. */
  blurOnSubmit?: boolean;
  autofocus?: boolean;
  /**
   * Start editing whenever the field takes focus, however it got it
   * (autofocus, a restore, the D-pad): for a search screen that wants the
   * keyboard at once. Without it a field edits when it is activated.
   */
  editOnFocus?: boolean;
  disabled?: boolean;
  /**
   * Defaults to the width of the theme's other controls (a Select's): a
   * menu's width for the UI family, never wider than the window's safe width
   * less a gutter on each side.
   */
  width?: number;
  /** At least the label's and the value's lines and the padding. */
  height?: number;
  /** The host keyboard hint; derived from `password`/`numeric` when omitted. */
  purpose?: EditorOptions['purpose'];
  /**
   * How the keyboard capitalises. Credentials, email, codes and numbers are
   * not capitalised unless this says so; other fields take the platform's
   * default.
   */
  autocapitalize?: EditorOptions['autocapitalize'];
  /** Autocorrection and suggestions; off by default where capitalising is. */
  autocorrect?: boolean;
  /**
   * What the keyboard's Return key says. `next` moves to the next field of
   * the enclosing `FocusGroup` on submit and starts editing it, as iOS's
   * Next does.
   */
  returnKey?: EditorOptions['returnKey'];
  /** The most characters the field takes. */
  maxLength?: number;
  ref?: (node: ElementNode) => void;
}

/**
 * How to start editing each mounted field: a field whose Return key says
 * Next opens the next one's editor in the same key press, so a phone keeps
 * its keyboard up and iOS Safari lets the next input take it.
 */
const openers = new WeakMap<ElementNode, () => boolean>();

/** The editor options a field asks the host for. */
function purposeOf(props: TextFieldProps): EditorOptions['purpose'] {
  if (props.purpose) return props.purpose;
  if (props.password) return 'new-password';
  if (props.numeric) return 'number';
  return 'text';
}

const sameRect = (a: Rect | undefined, b: Rect) =>
  a !== undefined &&
  a.x === b.x &&
  a.y === b.y &&
  a.width === b.width &&
  a.height === b.height;

/**
 * A labelled text field drawn in the scene. Activating it (OK or Enter, a
 * tap or a click) starts editing: the host's editor takes over with its own
 * keyboard, IME and autofill, and every change calls `onChange`. Focus alone
 * starts editing only where a key moved it on a keyboard host (Tab on the
 * desktop or the web), or with `editOnFocus`: D-pad traversal, autofocus and
 * a focus restore raise no keyboard. Editing ends when the host's editor
 * ends it or when scene focus leaves the field.
 *
 * The field never draws outside its box: the label is one line ending in
 * `…`, and the value one line clipped to the content box, its end kept in
 * view as a platform field keeps the caret in view. A host editor that draws
 * over the scene is placed on that value box. No `Controls` wrapper and no
 * bounds are needed — the field gets the host editor from the app context.
 * Without an editor it still draws label, placeholder and value.
 */
export function TextField(props: TextFieldProps): JSX.Element {
  const theme = useThemeAccessor();
  const host: EditorHost | undefined = useContext(AppScope)?.text;
  const group = useContext(FocusGroupContext);
  const [inner, setInner] = createSignal(props.value ?? '');
  const [editing, setEditing] = createSignal(false);
  const [valueWidth, setValueWidth] = createSignal(0);
  let node: ElementNode | undefined;
  let box: ElementNode | undefined;
  let editor: Editor | undefined;
  // Set while the field has asked its editor to edit, until the editor ends
  // or the field lets it go: a second focus() would close and reopen Roku's
  // dialog, and a field that is not editing must not blur another's editor.
  let opened = false;
  let placed: Rect | undefined;
  let placedVisible: Rect | undefined;

  const padding = () => theme().spacing(2);
  const gap = () => theme().spacing(1);
  const width = () => props.width ?? controlWidth(theme());
  const contentWidth = () => Math.max(0, width() - 2 * padding());
  const labelLine = () => Math.round(theme().typography.label * 1.25);
  const valueLine = () => Math.round(theme().typography.body * 1.35);
  const valueY = () => padding() + labelLine() + gap();
  const height = () =>
    Math.max(props.height ?? 0, valueY() + valueLine() + padding());

  // One object for the field's life: the template's props share one effect,
  // and a fresh style object on each run would be set again (and refused).
  const style = {
    color: theme().colors.surface,
    $focus: { color: theme().colors.focus },
    $hover: { color: theme().colors.border },
  };

  const value = () => props.value ?? inner();
  const masked = (text: string) =>
    props.password ? '•'.repeat([...text].length) : text;
  const shown = () => {
    const text = value();
    return text === '' ? (props.placeholder ?? '') : masked(text);
  };
  // A value wider than its box shows its end, where typing goes on; a
  // placeholder shows its start.
  const valueX = () =>
    value() === '' ? 0 : Math.min(0, contentWidth() - valueWidth());

  const place = () => {
    if (editor === undefined || box === undefined) return;
    const rect = sceneRect(box);
    const visible = visibleSceneRect(box, rect);
    if (sameRect(placed, rect) && sameRect(placedVisible, visible)) return;
    placed = rect;
    placedVisible = visible;
    editor.setBounds(rect, visible);
  };

  // Layout and renderer motion can move a parent without moving the field
  // locally. Follow the frames already being drawn while an editor is open
  // over the scene. A host that draws in the value box moves with it.
  createEffect(() => {
    if (!editing() || host?.drawsInScene) return;
    const renderer = getRenderer();
    if (!('off' in renderer)) return;
    renderer.on('frameTick', place);
    renderer.on('idle', place);
    onCleanup(() => {
      renderer.off('frameTick', place);
      renderer.off('idle', place);
    });
  });

  // Return submitted the value. A Next key hands editing to the field after
  // this one in its group, in this call: the user asked for it.
  const submit = (text: string) => {
    props.onSubmit?.(text);
    if (
      props.returnKey !== 'next' ||
      group === undefined ||
      node === undefined ||
      !group.items().includes(node)
    )
      return;
    const next = group.target(1, node);
    if (next === undefined || next === node) return;
    const start = openers.get(next);
    if (start === undefined || !start()) next.setFocus();
  };

  // A host that draws in the value box fills it: when the box changes size
  // while it edits (a window resize, a theme), it reads the box again.
  createEffect(() => {
    contentWidth();
    valueLine();
    if (!host?.drawsInScene || !untrack(editing)) return;
    placed = undefined;
    untrack(place);
  });

  /**
   * Starts editing. True when the field took the activation. A `tap` focuses
   * the editor even while it is open: the host may have hidden its keyboard
   * without ending the edit (Android's Back hides the IME and the field keeps
   * focus), and only a focus() inside a tap raises iOS Safari's keyboard.
   * `at` is where a click or tap landed, for a host that places the caret.
   */
  const open = (tap = false, at?: Point): boolean => {
    if (props.disabled || node === undefined) return false;
    // A tap lands here before focus does: take scene focus, so the field that
    // was editing resigns and Back reaches this one.
    if (!isFocused(node)) node.setFocus();
    if (host === undefined) return false;
    if (opened && !tap) return true;
    if (editor === undefined) {
      editor = host.createEditor({
        label: props.label,
        value: value(),
        purpose: purposeOf(props),
        multiline: props.multiline,
        blurOnSubmit: props.blurOnSubmit,
        autocapitalize: props.autocapitalize,
        autocorrect: props.autocorrect,
        returnKey: props.returnKey,
        maxLength: props.maxLength,
        overlay: host.overlaysScene,
        parent: box,
        // Read where a host draws them: an editor drawn in the scene follows
        // the theme as the field's own text does.
        get placeholder() {
          return props.placeholder;
        },
        get placeholderColor() {
          return theme().colors.textMuted;
        },
        get fontSize() {
          return theme().typography.body;
        },
        get lineHeight() {
          return valueLine();
        },
        get color() {
          return theme().colors.text;
        },
        onBlur() {
          opened = false;
          setEditing(false);
        },
        onChange(next) {
          setInner(next);
          props.onChange?.(next);
        },
        onSubmit: submit,
      });
    }
    opened = true;
    place();
    setEditing(host.overlaysScene === true || host.drawsInScene === true);
    // In this call, not a microtask: iOS Safari raises the keyboard only for
    // a focus() made inside the tap's own handler.
    editor.focus(at);
    return true;
  };

  // On a keyboard host ('auto' focus visibility) a key such as Tab that moved
  // focus here means typing comes next, and no on-screen keyboard rises.
  // Remote hosts and touch phones edit on activation only.
  const focused = () =>
    untrack(() => {
      if (
        props.editOnFocus === true ||
        (focusVisibility() === 'auto' && focusVisible())
      )
        open();
    });

  // Scene focus left the field (a tap elsewhere, a dialog, a new screen):
  // its editor stops taking keys and drawing over the scene.
  const release = () => {
    if (!opened) return;
    opened = false;
    setEditing(false);
    editor?.blur();
  };

  // A disabled field takes no text: one that was editing lets its editor go.
  createEffect(() => {
    if (props.disabled) release();
  });

  createEffect(() => {
    if (props.value !== undefined) setInner(props.value);
    if (editor !== undefined) editor.setValue(value());
  });
  onCleanup(() => {
    opened = false;
    if (node !== undefined) openers.delete(node);
    editor?.dispose();
    editor = undefined;
  });

  return (
    <view
      ref={(el) => {
        node = el;
        openers.set(el, () => open(true));
        props.ref?.(el);
      }}
      width={width()}
      height={height()}
      autofocus={props.autofocus}
      skipFocus={props.disabled}
      ariaDisabled={props.disabled}
      role="textbox"
      ariaLabel={props.label}
      cursorStyle={props.disabled ? 'not-allowed' : 'text'}
      forwardStates
      style={style}
      onFocus={focused}
      onBlur={release}
      onEnter={() => open()}
      onMouseClick={(point) => void open(true, point)}
    >
      <text
        x={padding()}
        y={padding()}
        width={contentWidth()}
        contain="width"
        maxLines={1}
        overflowSuffix="…"
        lineHeight={labelLine()}
        fontSize={theme().typography.label}
        color={theme().colors.textMuted}
      >
        {props.label}
      </text>
      {/* The value box: the clip, and where a host editor is placed. */}
      <view
        ref={(el) => (box = el)}
        x={padding()}
        y={valueY()}
        width={contentWidth()}
        height={valueLine()}
        clipping
      >
        {/* The value's line, as wide as its text (a row fits its content),
            scrolled along x inside the box. */}
        <view
          display="flex"
          x={valueX()}
          height={valueLine()}
          scrollAxis="x"
          onLayout={(line) => {
            setValueWidth(line.width);
          }}
        >
          <text
            maxLines={1}
            lineHeight={valueLine()}
            fontSize={theme().typography.body}
            color={
              value() === '' ? theme().colors.textMuted : theme().colors.text
            }
            alpha={editing() ? 0 : 1}
          >
            {shown()}
          </text>
        </view>
      </view>
    </view>
  );
}

export interface SearchFieldProps extends Omit<TextFieldProps, 'password'> {
  /** Defaults to the label. */
  placeholder?: string;
}

/** A text field that asks the host for its search keyboard. */
export function SearchField(props: SearchFieldProps): JSX.Element {
  return (
    <TextField
      {...props}
      placeholder={props.placeholder ?? props.label}
      purpose="search"
    />
  );
}
