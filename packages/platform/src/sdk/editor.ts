import type { ElementNode } from '../core/elementNode.js';
import type { Point, Rect } from './input.js';

export type EditorPurpose =
  | 'text'
  | 'username'
  | 'current-password'
  | 'new-password'
  | 'email'
  | 'one-time-code'
  | 'number'
  | 'search';

/** What the keyboard's Return key says, and what a field does on submit. */
export type ReturnKey = 'done' | 'next' | 'go' | 'search' | 'send';

export interface EditorOptions {
  label: string;
  value?: string;
  purpose?: EditorPurpose;
  multiline?: boolean;
  /** End editing when Return submits (single-line fields), on every host. */
  blurOnSubmit?: boolean;
  /**
   * How the keyboard capitalises. Defaults to `none` for credentials, email,
   * codes and numbers, and to the platform's own default otherwise.
   */
  autocapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  /** Autocorrection and suggestions. Off by default where capitalising is. */
  autocorrect?: boolean;
  /** Spell checking. Follows `autocorrect` unless set, as in UIKit. */
  spellcheck?: boolean;
  /** The Return key's label. `search` for a search field by default. */
  returnKey?: ReturnKey;
  /** The most characters the field takes. */
  maxLength?: number;
  /** The scene type the editor replaces: size and line in logical units, 0xRRGGBBAA. */
  fontSize?: number;
  lineHeight?: number;
  color?: number;
  /** A scene field draws its own value while the host editor is blurred. */
  overlay?: boolean;
  /**
   * Where a host that draws in the scene (`EditorHost.drawsInScene`) draws
   * the field: the node that holds the field's value line. Its view fills
   * the node, so the field's clipping, z-order, alpha and motion are the
   * view's too. Such a host reads the type, the colours and the placeholder
   * where it draws them: a field may give them as getters, and the editor
   * follows its theme.
   */
  parent?: ElementNode;
  /** Shown while the field is empty, in `placeholderColor` (0xRRGGBBAA). */
  placeholder?: string;
  placeholderColor?: number;
  onChange(value: string): void;
  onSubmit?(value: string): void;
  onBlur?(): void;
}

export interface EditorTraits {
  autocapitalize?: EditorOptions['autocapitalize'];
  autocorrect?: boolean;
  spellcheck?: boolean;
  returnKey?: ReturnKey;
}

/**
 * The text traits a host applies: the options' own, else the purpose's. A
 * login, an address or a code is typed as it is, so those purposes neither
 * capitalise nor correct; `undefined` leaves the platform's default.
 */
export function editorTraits(options: EditorOptions): EditorTraits {
  const purpose = options.purpose ?? 'text';
  const literal = purpose !== 'text' && purpose !== 'search';
  const autocorrect = options.autocorrect ?? (literal ? false : undefined);
  return {
    autocapitalize: options.autocapitalize ?? (literal ? 'none' : undefined),
    autocorrect,
    spellcheck: options.spellcheck ?? autocorrect,
    returnKey:
      options.returnKey ?? (purpose === 'search' ? 'search' : undefined),
  };
}

export interface Editor {
  /**
   * Starts editing. `at` is where the click or tap that started it landed,
   * in scene units: a host that draws in the scene puts the caret there.
   */
  focus(at?: Point): void;
  blur(): void;
  value(): string;
  setValue(text: string): void;
  /**
   * Where the field draws its value, in scene units, after every ancestor's
   * position and scale. `visible` is the part of it the field's clipping
   * ancestors leave on screen (equal to `rect` when nothing clips it; empty
   * when a clip hides it): a host that draws over the scene clips to it. A
   * host that draws in the scene reads its `parent` instead, and takes this
   * call to mean that the parent's size may have changed.
   */
  setBounds(rect: Rect, visible?: Rect): void;
  dispose(): void;
}
export interface EditorHost {
  /** True when an editing control is placed over the scene in its bounds. */
  overlaysScene?: boolean;
  /**
   * True when the host draws the field being edited in the scene, as a child
   * of `EditorOptions.parent`: it moves, clips and hides with the field, and
   * nothing follows it frame by frame. The field hides its own value while
   * the editor has the keyboard; the host draws the value, the placeholder,
   * the selection and the caret.
   */
  drawsInScene?: true;
  createEditor(options: EditorOptions): Editor;
}

export { browserEditorHost } from '../hosts/web-services/editor.js';
