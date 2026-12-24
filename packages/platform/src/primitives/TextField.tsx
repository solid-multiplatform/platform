import {
  createEffect,
  createSignal,
  onCleanup,
  useContext,
  type JSX,
} from 'solid-js';
import type { ElementNode } from '@solid-multiplatform/platform';
import { getRenderer } from '../core/lightningInit.js';
import { AppScope } from '../app/context.js';
import type { Editor, EditorHost, EditorOptions } from '../sdk/editor.js';
import type { Rect } from '../sdk/input.js';
import { useThemeAccessor } from '../sdk/theme.jsx';

export interface TextFieldProps {
  /** Drawn above the field and given to assistive technology. */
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
  disabled?: boolean;
  width?: number;
  height?: number;
  /** The host keyboard hint; derived from `password`/`numeric` when omitted. */
  purpose?: EditorOptions['purpose'];
}

/** The editor options a field asks the host for. */
function purposeOf(props: TextFieldProps): EditorOptions['purpose'] {
  if (props.purpose) return props.purpose;
  if (props.password) return 'new-password';
  if (props.numeric) return 'number';
  return 'text';
}

/**
 * The position and size of a node on screen, following the scale of its
 * ancestors. Host editors that draw over the scene (the web input) place
 * themselves with it.
 */
function screenRect(node: ElementNode): Rect {
  const chain: ElementNode[] = [];
  for (let n: ElementNode | undefined = node; n; n = n.parent) chain.unshift(n);
  let x = 0;
  let y = 0;
  let scale = 1;
  for (const n of chain) {
    x += (n.x || 0) * scale;
    y += (n.y || 0) * scale;
    scale *= n.scale || 1;
  }
  return {
    x,
    y,
    width: node.width * scale,
    height: node.height * scale,
  };
}

/**
 * A labelled text field drawn in the scene. Focus it and press Enter (or
 * click it) to type: the host's editor takes over with its own keyboard,
 * IME and autofill, and every change calls `onChange`. No `Controls` wrapper
 * and no bounds are needed — the field gets the host editor from the app
 * context. Without an editor it still draws label, placeholder and value.
 */
export function TextField(props: TextFieldProps): JSX.Element {
  const theme = useThemeAccessor();
  const host: EditorHost | undefined = useContext(AppScope)?.text;
  const [inner, setInner] = createSignal(props.value ?? '');
  let node: ElementNode | undefined;
  let editor: Editor | undefined;
  const [editing, setEditing] = createSignal(false);
  let placed: Rect | undefined;

  const value = () => props.value ?? inner();
  const masked = (text: string) =>
    props.password ? '•'.repeat([...text].length) : text;
  const shown = () => {
    const text = value();
    return text === '' ? (props.placeholder ?? '') : masked(text);
  };

  const bounds = () => {
    const rect = node ? screenRect(node) : { x: 0, y: 0, width: 0, height: 0 };
    return {
      ...rect,
      width: rect.width || props.width || 0,
      height:
        rect.height ||
        props.height ||
        Math.round(theme().typography.body * 1.35) + 2 * theme().spacing(2),
    };
  };

  const place = () => {
    if (!editor) return;
    const next = bounds();
    if (placed && placed.x === next.x && placed.y === next.y &&
        placed.width === next.width && placed.height === next.height) return;
    editor.setBounds(next);
    placed = next;
  };

  // Layout and renderer motion can move a parent without moving the field
  // locally. Follow the frames already being drawn while an editor is open.
  createEffect(() => {
    if (!editing()) return;
    const renderer = getRenderer();
    if (!('off' in renderer)) return;
    renderer.on('frameTick', place);
    renderer.on('idle', place);
    onCleanup(() => {
      renderer.off('frameTick', place);
      renderer.off('idle', place);
    });
  });

  const open = () => {
    if (props.disabled || host === undefined) return;
    if (editor === undefined) {
      editor = host.createEditor({
        label: props.label,
        value: value(),
        purpose: purposeOf(props),
        multiline: props.multiline,
        blurOnSubmit: props.blurOnSubmit,
        overlay: host.overlaysScene,
        fontSize: theme().typography.body,
        color: theme().colors.text,
        onBlur: () => setEditing(false),
        onChange(next) {
          setInner(next);
          props.onChange?.(next);
        },
        onSubmit: props.onSubmit,
      });
    }
    place();
    setEditing(host.overlaysScene === true);
    editor.focus();
  };

  createEffect(() => {
    if (props.value !== undefined) setInner(props.value);
    if (editor !== undefined) editor.setValue(value());
  });
  onCleanup(() => {
    editor?.dispose();
    editor = undefined;
  });

  return (
    <view
      ref={(el) => (node = el)}
      display="flex"
      flexDirection="column"
      alignItems="flexStart"
      gap={theme().spacing(1)}
      width={props.width}
      height={props.height}
      padding={theme().spacing(2)}
      autofocus={props.autofocus}
      skipFocus={props.disabled}
      ariaDisabled={props.disabled}
      role="textbox"
      ariaLabel={props.label}
      cursorStyle={props.disabled ? 'not-allowed' : 'text'}
      forwardStates
      style={/* @once */ {
        color: theme().colors.surface,
        $focus: { color: theme().colors.focus },
        $hover: { color: theme().colors.border },
      }}
      onLayout={() => { if (editing()) place(); }}
      onFocus={open}
      onEnter={open}
      onMouseClick={open}
    >
      <text alpha={editing() ? 0 : 1} fontSize={theme().typography.label} color={theme().colors.textMuted}>
        {props.label}
      </text>
      <text
        alpha={editing() ? 0 : 1}
        fontSize={theme().typography.body}
        color={value() === '' ? theme().colors.textMuted : theme().colors.text}
      >
        {shown()}
      </text>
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
