// Text entry: the platform's `EditorHost` over the runtime's text input.
//
// The system owns the keyboard layout and the input method (composition and
// its candidate window, placed beside the caret); this file owns the text,
// the caret, the selection and the undo history; `field.tsx` draws them in
// the field's own value box (`drawsInScene`). A field that has the keyboard
// hears keys before the focus manager does, as an `<input>` does in a page.
// Shortcuts it does not implement, Tab, and plain Up and Down in a single
// line go on to the app. Arrows with any modifier, and modifiers alone, stay:
// focus never leaves a field being edited by an arrow.
//
// Editing follows the system's. Ctrl (Windows, Linux) or Option (macOS) with
// Left, Right, Backspace or Delete moves or deletes by word: Right goes to
// the next word's start on Windows and to the word's end elsewhere. On macOS
// Cmd with Left or Right goes to the line's ends and with Up or Down to the
// text's; elsewhere Ctrl+Home and Ctrl+End do. Undo (Ctrl+Z, Cmd+Z) and redo
// (Ctrl+Y, Ctrl+Shift+Z, Cmd+Shift+Z) step through a bounded history in
// which a run of typing, or of deleting, is one step; a password keeps none.
//
// Offsets are UTF-16, as in a JavaScript string; the caret and deletion move
// by user-perceived characters, and words are Unicode's (`__solid.text`). Not
// implemented: double- and triple-click selection, and Shift+click.
import type {
  Editor,
  EditorHost,
  EditorOptions,
} from '@solid-multiplatform/platform/editor';
import type { Point } from '@solid-multiplatform/platform/input';
import { onNative } from './events.js';
import { mountField, type FieldStyle } from './field.jsx';
import type { DesktopKeyboardEvent } from './keys.js';

/** What a field shows; offsets are into `display`. */
export interface FieldState {
  /** The text with the composition in place; dots for a password. */
  display: string;
  caret: number;
  selectionStart: number;
  selectionEnd: number;
  /** The text an input method is composing; empty (equal offsets) when none. */
  compositionStart: number;
  compositionEnd: number;
  focused: boolean;
}

/** The editor `createEditor` returns, with what the field's view needs. */
export interface DesktopEditor extends Editor {
  /** Select from `start` to `end` (the caret), in offsets of the text. */
  select(start: number, end?: number): void;
  /** Whether this editor has the keyboard. */
  focused(): boolean;
}

export interface DesktopEditorHost extends EditorHost {
  readonly drawsInScene: true;
  createEditor(options: EditorOptions): DesktopEditor;
  /** A key for the focused field, if any: true when the field took it. */
  handleKey(event: DesktopKeyboardEvent): boolean;
  dispose(): void;
}

const DOT = '•';
/** The most undo steps a field keeps. */
const HISTORY = 100;

/** Where each user-perceived character of `text` starts, then its length. */
const boundaries = (text: string): number[] => __solid.text!.graphemes(text);

/** The keys an input method may use while it composes. */
const COMPOSING = new Set([
  'Enter',
  'Backspace',
  'Delete',
  'Escape',
  'Tab',
  'Home',
  'End',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
]);

/**
 * Modifiers pressed alone. They make capitals and shortcuts in the field; in
 * the scene a key press turns the focus ring on along the focus path.
 */
const MODIFIERS = new Set([
  'Shift',
  'Control',
  'Alt',
  'AltGraph',
  'Meta',
  'CapsLock',
]);

/**
 * The letter of a shortcut: the key's own where it is a Latin letter (Ctrl+A
 * on AZERTY is A), otherwise the physical key's, as every system does for a
 * layout without Latin letters (Ctrl+C on a Russian layout copies).
 */
function letterOf(event: DesktopKeyboardEvent): string {
  const key = event.key.toLowerCase();
  if (key >= 'a' && key <= 'z') return key;
  const physical = /^Key([A-Z])$/.exec(event.code);
  return physical === null ? key : physical[1]!.toLowerCase();
}

/** A run of typing or of deleting, which undo takes back as one step. */
type Run = 'type' | 'delete';

interface Step {
  value: string;
  anchor: number;
  caret: number;
}

interface Field extends DesktopEditor {
  /** A key press for the field: true when it took it. */
  key(event: DesktopKeyboardEvent): boolean;
  inserted(text: string): void;
  composing(text: string, start: number): void;
  /** Whether a point is on the field: its value, label or padding. */
  owns(point: Point): boolean;
}

/**
 * The editor host of a window on `os`. A field draws in its own value box
 * (`EditorOptions.parent`) and takes the pointer there while it has the
 * keyboard: a click places its caret and a drag selects.
 */
export function desktopEditors(
  os: 'windows' | 'linux' | 'macos',
  style: FieldStyle = {},
): DesktopEditorHost {
  const text = __solid.text;
  const clipboard = __solid.clipboard;
  if (text === undefined || clipboard === undefined) {
    throw new Error('The desktop host needs a window: run without --headless');
  }
  const mac = os === 'macos';
  let active: Field | undefined;
  const fields = new Set<Field>();
  /** The keys whose press a field took: their releases are its too. */
  const taken = new Set<string>();

  function createEditor(options: EditorOptions): DesktopEditor {
    const parent = options.parent;
    if (parent === undefined) {
      throw new Error(
        'The desktop editor draws inside its field: pass `parent`, as TextField does',
      );
    }
    const purpose = options.purpose ?? 'text';
    const secret = purpose.endsWith('password');
    const multiline = options.multiline === true;
    if (secret && multiline) {
      throw new Error('Password fields must be single line');
    }
    let value = options.value ?? '';
    let anchor = value.length;
    let caret = value.length;
    let preedit = '';
    // The caret inside the composition, as the input method places it.
    let preeditCaret = 0;
    let closed = false;
    /** Whether this field has the keyboard. */
    let keyboard = false;
    // Undo: the states before each step, and those undone since the last edit.
    const undone: Step[] = [];
    const redone: Step[] = [];
    /** The run the next edit of the same kind joins, if one is open. */
    let run: Run | undefined;

    const mask = (part: string): string =>
      secret ? DOT.repeat(boundaries(part).length - 1) : part;

    function state(): FieldState {
      const lo = Math.min(anchor, caret);
      const hi = Math.max(anchor, caret);
      const before = mask(value.slice(0, lo));
      if (preedit !== '') {
        // The composition stands where the selection was until it commits.
        const composed = mask(preedit);
        const at = before.length + mask(preedit.slice(0, preeditCaret)).length;
        return {
          display: before + composed + mask(value.slice(hi)),
          caret: at,
          selectionStart: at,
          selectionEnd: at,
          compositionStart: before.length,
          compositionEnd: before.length + composed.length,
          focused: keyboard,
        };
      }
      const selected = mask(value.slice(lo, hi));
      const caretAt =
        caret === lo ? before.length : before.length + selected.length;
      return {
        display: before + selected + mask(value.slice(hi)),
        caret: caretAt,
        selectionStart: before.length,
        selectionEnd: before.length + selected.length,
        compositionStart: caretAt,
        compositionEnd: caretAt,
        focused: keyboard,
      };
    }

    const view = mountField({
      parent,
      state: state(),
      multiline,
      // The scene's type, so that the field looks the same with the keyboard
      // as without it. Read where they are drawn: the field's may follow its
      // theme.
      style: {
        ...style,
        get fontSize() {
          return options.fontSize ?? style.fontSize;
        },
        get color() {
          return options.color ?? style.color;
        },
      },
      get lineHeight() {
        return options.lineHeight;
      },
      get placeholder() {
        return options.placeholder;
      },
      get placeholderColor() {
        return options.placeholderColor;
      },
      /** An offset into what is shown as an offset into the text. */
      toText(offset: number): number {
        if (!secret) return offset;
        const stops = boundaries(value);
        return stops[Math.min(offset, stops.length - 1)]!;
      },
      caretMoved(): void {
        if (keyboard) place();
      },
      /** A click places the caret. */
      click: (point) => field.focus(point),
      /** A drag selects from where it began to where it is. */
      drag(point, origin): void {
        if (preedit !== '') return;
        field.focus();
        field.select(view.offsetAt(origin), view.offsetAt(point));
      },
    });
    const notify = (): void => view.update(state());
    /** Tells the input method where the field and its caret are. */
    function place(): void {
      const { rect, caret: at } = view.area();
      text!.area(rect.x, rect.y, rect.width, rect.height, at);
    }

    /** Remembers the state before an edit of kind `kind`, unless it joins the open run. */
    function remember(kind: Run | undefined): void {
      // A password keeps no history: it leaves memory with its field.
      if (secret || (kind !== undefined && kind === run)) return;
      undone.push({ value, anchor, caret });
      if (undone.length > HISTORY) undone.shift();
      redone.length = 0;
      run = kind;
    }

    /** Replaces the text between two offsets with `inserted`; the caret ends after it. */
    function edit(
      from: number,
      to: number,
      inserted: string,
      kind?: Run,
    ): void {
      const lo = Math.min(from, to);
      const hi = Math.max(from, to);
      const insert = multiline ? inserted : inserted.replace(/[\r\n]+/g, '');
      const next = value.slice(0, lo) + insert + value.slice(hi);
      const changed = next !== value;
      if (changed) remember(kind);
      value = next;
      anchor = caret = lo + insert.length;
      preedit = '';
      notify();
      if (changed) options.onChange(value);
    }
    const replace = (inserted: string, kind?: Run): void =>
      edit(anchor, caret, inserted, kind);

    /** Undo (`from` the undone steps) or redo (`from` the redone ones). */
    function travel(from: Step[], to: Step[]): void {
      const step = from.pop();
      if (step === undefined) return;
      to.push({ value, anchor, caret });
      run = undefined;
      const changed = step.value !== value;
      ({ value, anchor, caret } = step);
      preedit = '';
      notify();
      if (changed) options.onChange(value);
    }

    /** The boundary next to the caret in `direction`. */
    function neighbour(direction: -1 | 1): number {
      const stops = boundaries(value);
      if (direction < 0) {
        let previous = 0;
        for (const stop of stops) {
          if (stop >= caret) break;
          previous = stop;
        }
        return previous;
      }
      for (const stop of stops) if (stop > caret) return stop;
      return value.length;
    }

    /** Where words start and end; a password is one word, as on every system. */
    const words = (): number[] =>
      secret ? [0, value.length] : text!.words(value);

    /** The start of the word at or before the caret. */
    function wordBefore(): number {
      const stops = words();
      let to = 0;
      for (let i = 0; i < stops.length && stops[i]! < caret; i += 2) {
        to = stops[i]!;
      }
      return to;
    }

    /** The next word's start on Windows, the end of this or the next word elsewhere. */
    function wordAfter(): number {
      const stops = words();
      const edge = os === 'windows' ? 0 : 1;
      for (let i = 0; i < stops.length; i += 2) {
        if (stops[i + edge]! > caret) return stops[i + edge]!;
      }
      return value.length;
    }

    /** The boundary at or before `offset`. */
    function snap(offset: number): number {
      let at = 0;
      for (const stop of boundaries(value)) {
        if (stop > offset) break;
        at = stop;
      }
      return at;
    }

    const lineStart = (offset: number): number =>
      multiline && offset > 0 ? value.lastIndexOf('\n', offset - 1) + 1 : 0;
    function lineEnd(offset: number): number {
      const end = multiline ? value.indexOf('\n', offset) : -1;
      return end === -1 ? value.length : end;
    }

    /** The caret one line up or down, in the same column where there is one. */
    function vertical(direction: -1 | 1): number {
      const start = lineStart(caret);
      const column = caret - start;
      if (direction < 0) {
        if (start === 0) return 0;
        const previousStart = lineStart(start - 1);
        return snap(Math.min(previousStart + column, start - 1));
      }
      const end = value.indexOf('\n', caret);
      if (end === -1) return value.length;
      return snap(Math.min(end + 1 + column, lineEnd(end + 1)));
    }

    function move(to: number, extend: boolean): void {
      caret = to;
      if (!extend) anchor = to;
      // Moving the caret ends a run of typing: the next is a step of its own.
      run = undefined;
      notify();
    }

    /** A shortcut with Ctrl, or Cmd on a Mac: true when the field has it. */
    function command(letter: string, shift: boolean): boolean {
      const lo = Math.min(anchor, caret);
      const hi = Math.max(anchor, caret);
      switch (letter) {
        case 'a':
          if (shift) return false;
          anchor = 0;
          move(value.length, true);
          return true;
        case 'c':
        case 'x':
          if (shift) return false;
          // A password does not leave its field.
          if (!secret && lo !== hi) {
            clipboard!.write(value.slice(lo, hi));
            if (letter === 'x') replace('');
          }
          return true;
        case 'v':
          // With Shift, as plain text: all text is plain here.
          replace(clipboard!.read());
          return true;
        case 'z':
          if (shift) travel(redone, undone);
          else travel(undone, redone);
          return true;
        case 'y':
          // Redo on Windows and Linux; Cmd+Y is not the editor's on a Mac.
          if (mac || shift) return false;
          travel(redone, undone);
          return true;
        default:
          return false;
      }
    }

    const field: Field = {
      value: () => value,
      setValue(next) {
        if (next === value) return;
        value = next;
        anchor = caret = Math.min(caret, value.length);
        preedit = '';
        // The app replaced the text: the steps before it no longer apply.
        undone.length = 0;
        redone.length = 0;
        run = undefined;
        notify();
      },
      setBounds() {
        // The field's box may have changed size: the view fills it again.
        view.place();
      },
      focused: () => keyboard,
      focus(at) {
        if (closed) return;
        if (active !== field) {
          active?.blur();
          active = field;
          keyboard = true;
          run = undefined;
          place();
          text!.start(purpose, multiline);
          notify();
        }
        // A click that started editing places the caret, as one in the field
        // does.
        if (at !== undefined && preedit === '' && view.contains(at)) {
          field.select(view.offsetAt(at));
        }
      },
      blur() {
        if (active !== field) return;
        text!.stop();
        active = undefined;
        keyboard = false;
        preedit = '';
        notify();
        options.onBlur?.();
      },
      select(start, end = start) {
        anchor = snap(Math.max(0, Math.min(start, value.length)));
        caret = snap(Math.max(0, Math.min(end, value.length)));
        run = undefined;
        notify();
      },
      owns: (point) => view.owns(point),
      inserted: (typed) => replace(typed, 'type'),
      composing(composed, start) {
        preedit = composed;
        // The input method counts characters, a string UTF-16 units.
        const marked = Array.from(composed).slice(0, Math.max(0, start));
        preeditCaret = start < 0 ? composed.length : marked.join('').length;
        notify();
      },
      key(event) {
        const name = event.key;
        if (MODIFIERS.has(name)) return true;
        // While an input method composes, the keys it uses are its own.
        if (preedit !== '') return name.length === 1 || COMPOSING.has(name);
        if (name === 'Tab') {
          // Tab leaves the field and goes on to whoever moves focus.
          field.blur();
          return false;
        }
        if (name === 'Escape') {
          field.blur();
          return true;
        }
        const { shiftKey: shift, ctrlKey: ctrl, altKey: alt } = event;
        const meta = event.metaKey;
        /** No modifier but Shift. */
        const plain = !ctrl && !alt && !meta;
        /** The word modifier alone: Option on a Mac, Ctrl elsewhere. */
        const byWord = mac ? alt && !ctrl && !meta : ctrl && !alt && !meta;
        /** Cmd alone, on a Mac: the line's and the text's ends. */
        const byLine = mac && meta && !ctrl && !alt;
        if (name.length === 1) {
          // Cmd on a Mac, Ctrl elsewhere: the field's shortcuts, or the app's.
          if (mac ? byLine : byWord) return command(letterOf(event), shift);
          // Typing: the character itself arrives as `textinput`. Option types
          // on a Mac and AltGr (Ctrl+Alt) elsewhere; Ctrl on a Mac, Alt
          // elsewhere and the system key are the app's shortcuts.
          return mac ? !meta && !ctrl : ctrl === alt && !meta;
        }
        switch (name) {
          case 'Enter':
            // Ctrl+Enter and its like are the app's.
            if (!plain) return false;
            if (multiline) {
              replace('\n', 'type');
            } else {
              options.onSubmit?.(value);
              // Return ends editing when the field asks for it, as the phone
              // and web editors do.
              if (options.blurOnSubmit === true) field.blur();
            }
            return true;
          case 'Backspace':
          case 'Delete': {
            const forward = name === 'Delete';
            let to: number;
            if (plain) to = neighbour(forward ? 1 : -1);
            else if (byWord && !shift)
              to = forward ? wordAfter() : wordBefore();
            else if (byLine && !shift) {
              to = forward ? lineEnd(caret) : lineStart(caret);
            } else return false;
            // A selection goes, whatever the key would delete without one.
            if (anchor !== caret) replace('', 'delete');
            else edit(caret, to, '', plain ? 'delete' : undefined);
            return true;
          }
          case 'ArrowLeft':
          case 'ArrowRight': {
            const back = name === 'ArrowLeft';
            let to: number;
            if (plain) {
              // Without Shift a selection collapses to the end moved towards.
              to =
                anchor !== caret && !shift
                  ? (back ? Math.min : Math.max)(anchor, caret)
                  : neighbour(back ? -1 : 1);
            } else if (byWord) to = back ? wordBefore() : wordAfter();
            else if (byLine) to = back ? lineStart(caret) : lineEnd(caret);
            // Any other combination moves nothing. It stays here all the
            // same: the focus manager reads no modifiers, and an arrow it
            // got would move focus out of the field.
            else return true;
            move(to, shift);
            return true;
          }
          case 'ArrowUp':
          case 'ArrowDown': {
            // A single line has no lines to move between: plain Up and Down
            // are the app's, and focus moves on. With a modifier they stay,
            // as Left and Right do.
            if (!multiline) return !plain || shift;
            const up = name === 'ArrowUp';
            if (plain) move(vertical(up ? -1 : 1), shift);
            else if (byLine) move(up ? 0 : value.length, shift);
            return true;
          }
          case 'Home':
          case 'End': {
            const home = name === 'Home';
            if (plain) move(home ? lineStart(caret) : lineEnd(caret), shift);
            else if (!mac && byWord) move(home ? 0 : value.length, shift);
            else return false;
            return true;
          }
          default:
            // Function, media and paging keys are not the field's.
            return false;
        }
      },
      dispose() {
        if (closed) return;
        field.blur();
        closed = true;
        fields.delete(field);
        view.dispose();
        // A password does not stay in memory with its field.
        value = '';
        preedit = '';
        undone.length = 0;
        redone.length = 0;
      },
    };
    fields.add(field);
    return field;
  }

  const stops = [
    onNative('textinput', (e) => active?.inserted(e.text)),
    onNative('textediting', (e) => active?.composing(e.text, e.start)),
    // A press anywhere else takes the keyboard from the field. One on the
    // field's label or padding is the field's: it keeps the keyboard, and an
    // input method keeps what it is composing.
    onNative('pointerdown', (e) => {
      if (active !== undefined && !active.owns(e)) active.blur();
    }),
  ];

  return {
    drawsInScene: true,
    createEditor,
    handleKey(event) {
      const id = event.code || event.key;
      // A release goes where its press went.
      if (event.type !== 'keydown') return taken.delete(id);
      const took = active?.key(event) ?? false;
      if (took) taken.add(id);
      else taken.delete(id);
      return took;
    },
    dispose() {
      for (const stop of stops) stop();
      for (const field of [...fields]) field.dispose();
      taken.clear();
    },
  };
}
