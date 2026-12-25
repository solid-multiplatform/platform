import {
  editorTraits,
  type EditorHost,
  type EditorOptions,
} from '../../sdk/editor.js';

/**
 * Where the scene is drawn in a page element: a scene point (x, y) is at
 * CSS pixel (`x` + x × `scale`, `y` + y × `scale`) from the element's corner.
 * A browser TV fits its 1920×1080 stage in the window and centres it.
 */
export interface ScenePageTransform {
  scale: number;
  x: number;
  y: number;
}

export interface BrowserEditorOptions {
  /**
   * The scene's place in the parent, read at each placement. Without it a
   * scene unit is a CSS pixel of the parent, as on the web.
   */
  sceneToPage?: () => ScenePageTransform;
}

const IDENTITY: ScenePageTransform = { scale: 1, x: 0, y: 0 };

/**
 * iOS Safari zooms the page into a focused field whose text is below 16 CSS
 * pixels, and does not zoom back out.
 */
const TOUCH_MIN_FONT = 16;

/**
 * What a key in the input is for. `edit`: the input's own (text, caret,
 * deletion, Enter, anything composing), stopped there. `leave`: the field
 * ends and the key goes on to the scene, which moves focus. `end`: the field
 * ends and nothing else happens (Back must not also navigate). `pass`: the
 * input has no use for it and the scene gets it while the edit goes on.
 */
type KeyUse = 'edit' | 'leave' | 'end' | 'pass';

/** Remote Back: webOS 461, Tizen 10009, a browser's 166; Tizen IME Done/Cancel. */
const END_CODES = new Set([461, 10009, 166, 65376, 65385]);
const EDIT_KEYS = new Set([
  'Backspace',
  'Delete',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'Enter',
  'Dead',
  'Process',
  // Modifiers make capitals, characters and shortcuts in the input; in the
  // scene a key-down shows the focus ring along the whole focus path.
  'Shift',
  'Control',
  'Alt',
  'AltGraph',
  'Meta',
  'OS',
  'CapsLock',
]);

/**
 * The IME has the key: Firefox flags it, Chrome and Safari send 229 (Safari's
 * Enter that commits a composition is 229 with `isComposing` false).
 */
const composing = (event: KeyboardEvent) =>
  event.isComposing || event.keyCode === 229;

/**
 * A named key (`F5`, `MediaPlayPause`) is not text; anything else is a
 * character, whatever its length.
 */
const NAMED_KEY = /^[A-Z][A-Za-z0-9]+$/;

function keyUse(event: KeyboardEvent, multiline: boolean): KeyUse {
  if (composing(event)) return 'edit';
  // By code first: web-tv's fixKey renames 461 and 10009 to Backspace before
  // the input sees them, and a keyboard's Backspace (8) deletes.
  if (END_CODES.has(event.keyCode)) return 'end';
  const key = event.key ?? '';
  if (key === 'Escape' || key === 'GoBack' || key === 'BrowserBack')
    return 'end';
  if (key === 'Tab') return 'leave';
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    // Lines to move between, or a selection or caret command.
    if (
      multiline ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return 'edit';
    return 'leave';
  }
  if (EDIT_KEYS.has(key)) return 'edit';
  if (multiline && (key === 'PageUp' || key === 'PageDown')) return 'edit';
  // Old TV engines leave `key` out.
  return key === '' || !NAMED_KEY.test(key) ? 'edit' : 'pass';
}

/** 0xRRGGBBAA to CSS. */
const cssColor = (rgba: number) =>
  `rgba(${rgba >>> 24}, ${(rgba >>> 16) & 255}, ${(rgba >>> 8) & 255}, ${
    Math.round(((rgba & 255) / 255) * 1000) / 1000
  })`;

/** Pass a positioned overlay or a form. The browser owns selection, IME and autofill. */
export function browserEditorHost(
  parent: HTMLElement,
  host: BrowserEditorOptions = {},
): EditorHost {
  return {
    overlaysScene: true,
    createEditor(options: EditorOptions) {
      const input = options.multiline
        ? document.createElement('textarea')
        : document.createElement('input');
      const purpose = options.purpose ?? 'text';
      const multiline = input instanceof HTMLTextAreaElement;
      if (multiline && purpose.includes('password'))
        throw new Error('Password fields must be single line');
      if (input instanceof HTMLInputElement)
        // A number is text on a numeric keyboard: type=number draws spinners,
        // reads an unfinished entry as empty and takes the wheel.
        input.type = purpose.includes('password')
          ? 'password'
          : purpose === 'email'
            ? 'email'
            : purpose === 'search'
              ? 'search'
              : 'text';
      if (purpose === 'number' || purpose === 'one-time-code')
        input.setAttribute('inputmode', 'numeric');
      input.name = purpose;
      input.setAttribute('aria-label', options.label);
      // `number` is no autofill token.
      input.setAttribute(
        'autocomplete',
        purpose === 'search' || purpose === 'text'
          ? 'on'
          : purpose === 'number'
            ? 'off'
            : purpose,
      );
      const traits = editorTraits(options);
      if (traits.autocapitalize !== undefined)
        input.setAttribute('autocapitalize', traits.autocapitalize);
      // Safari's own attribute; others read spellcheck.
      if (traits.autocorrect !== undefined)
        input.setAttribute('autocorrect', traits.autocorrect ? 'on' : 'off');
      if (traits.spellcheck !== undefined)
        input.setAttribute('spellcheck', String(traits.spellcheck));
      if (traits.returnKey !== undefined)
        input.setAttribute('enterkeyhint', traits.returnKey);
      if (options.maxLength !== undefined) input.maxLength = options.maxLength;
      input.value = options.value ?? '';
      // The field's own type on a box of its own: nothing of the input's.
      // Selection and Safari's edit menu (paste) come back from the surface,
      // which turns both off for the scene and passes the callout down.
      input.style.cssText =
        'position:absolute;box-sizing:border-box;margin:0;padding:0;border:0;outline:0;background:transparent;pointer-events:auto;user-select:text;-webkit-user-select:text;-webkit-touch-callout:default';
      if (options.color !== undefined) {
        input.style.color = cssColor(options.color);
        input.style.caretColor = cssColor(options.color);
      }
      const minFont =
        typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0
          ? TOUCH_MIN_FONT
          : 0;
      const restyle = (scale: number) => {
        if (options.fontSize !== undefined)
          input.style.fontSize =
            Math.max(minFont, options.fontSize * scale) + 'px';
        if (options.lineHeight !== undefined)
          input.style.lineHeight = options.lineHeight * scale + 'px';
      };
      restyle((host.sceneToPage?.() ?? IDENTITY).scale);
      input.addEventListener('input', () => options.onChange(input.value));
      // Keys stopped at the input, by physical key, so that their key-ups
      // are stopped too and no other: the key-up of the OK that opened this
      // editor belongs to the scene, which saw its key-down.
      const stopped = new Set<string | number>();
      const id = (e: KeyboardEvent) => e.code || e.keyCode || e.key;
      input.addEventListener('blur', () => {
        stopped.clear();
        if (options.overlay) input.hidden = true;
        options.onBlur?.();
      });
      input.addEventListener('keydown', (e) => {
        const key = e as KeyboardEvent;
        const use = keyUse(key, multiline);
        if (use === 'pass') return;
        if (use === 'leave') {
          input.blur();
          return;
        }
        key.stopPropagation();
        if (use === 'end') {
          key.preventDefault();
          input.blur();
          return;
        }
        stopped.add(id(key));
        // An Enter that commits a composition is the IME's, not a submit.
        if (
          key.key === 'Enter' &&
          !multiline &&
          !composing(key) &&
          options.onSubmit
        ) {
          key.preventDefault();
          options.onSubmit(input.value);
          if (options.blurOnSubmit === true) input.blur();
        }
      });
      input.addEventListener('keyup', (e) => {
        const key = e as KeyboardEvent;
        // Also the key-ups whose key-downs the scene cannot have seen: an
        // IME's, and a character's. Chrome on Android sends a soft
        // keyboard's key-downs as 229 and names the character only on its
        // key-up.
        if (
          stopped.delete(id(key)) ||
          composing(key) ||
          (key.key !== undefined && key.key !== '' && !NAMED_KEY.test(key.key))
        )
          key.stopPropagation();
      });
      parent.appendChild(input);
      return {
        focus: () => {
          input.hidden = false;
          // The page under a TV stage or a phone's scene never scrolls.
          input.focus({ preventScroll: true });
        },
        blur: () => input.blur(),
        value: () => input.value,
        setValue(text) {
          if (input.value !== text) input.value = text;
        },
        setBounds(rect, visible = rect) {
          const { scale, x, y } = host.sceneToPage?.() ?? IDENTITY;
          const style = input.style;
          style.left = x + rect.x * scale + 'px';
          style.top = y + rect.y * scale + 'px';
          style.width = rect.width * scale + 'px';
          style.height = rect.height * scale + 'px';
          restyle(scale);
          // A clipping ancestor hides what it hides of the field, and a
          // clipped part takes no taps. A field scrolled out of sight keeps
          // its edit, as a platform field does: clipped whole, not hidden
          // (Chromium blurs a focused input that turns visibility:hidden).
          if (visible.width <= 0 || visible.height <= 0) {
            style.clipPath = 'inset(50%)';
            return;
          }
          const top = visible.y - rect.y;
          const left = visible.x - rect.x;
          const bottom = rect.y + rect.height - (visible.y + visible.height);
          const right = rect.x + rect.width - (visible.x + visible.width);
          style.clipPath =
            top > 0 || left > 0 || bottom > 0 || right > 0
              ? `inset(${Math.max(0, top) * scale}px ${Math.max(0, right) * scale}px ${Math.max(0, bottom) * scale}px ${Math.max(0, left) * scale}px)`
              : '';
        },
        dispose() {
          input.remove();
          input.value = '';
        },
      };
    },
  };
}
