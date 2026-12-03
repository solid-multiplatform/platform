import type { Rect } from './input.js';

export interface EditorOptions {
  label: string;
  value?: string;
  purpose?:
    | 'text'
    | 'username'
    | 'current-password'
    | 'new-password'
    | 'email'
    | 'one-time-code'
    | 'number'
    | 'search';
  multiline?: boolean;
  /** End editing when Return submits (single-line fields). */
  blurOnSubmit?: boolean;
  /** The scene type the editor replaces: size in logical units, 0xRRGGBBAA. */
  fontSize?: number;
  color?: number;
  /** A scene field draws its own value while the host editor is blurred. */
  overlay?: boolean;
  onChange(value: string): void;
  onSubmit?(value: string): void;
  onBlur?(): void;
}
export interface Editor {
  focus(): void;
  blur(): void;
  value(): string;
  setValue(text: string): void;
  setBounds(rect: Rect): void;
  dispose(): void;
}
export interface EditorHost {
  /** True when an editing control is placed over the scene in its bounds. */
  overlaysScene?: boolean;
  createEditor(options: EditorOptions): Editor;
}

export { browserEditorHost } from '../hosts/web-services/editor.js';
