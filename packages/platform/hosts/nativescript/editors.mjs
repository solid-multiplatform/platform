import { Color, TextField, TextView } from '@nativescript/core';
import { editorTraits } from '@solid-multiplatform/platform/editor';
import { sceneToHost } from './scene-units.mjs';

/** EditorOptions.autocapitalize to NativeScript's autocapitalizationType. */
const capitalization = {
  none: 'none',
  sentences: 'sentences',
  words: 'words',
  characters: 'allcharacters',
};

/**
 * Native text fields laid over the scene, inside `root`. A field's bounds
 * and type size come in scene units; `renderer` returns the scene's renderer
 * (the platform's `getRenderer`), which gives the scale to the root's units
 * (scene-units.mjs). Without it scene units are taken as the root's.
 */
export function nativeEditorHost(root, target, renderer = () => undefined) {
  const apple = target === 'ios' || target === 'apple-tv';
  return {
    overlaysScene: true,
    createEditor(options) {
      const purpose = options.purpose ?? 'text',
        secret = purpose.endsWith('password');
      if (secret && options.multiline)
        throw new Error('Password fields must be single line');
      const field = options.multiline ? new TextView() : new TextField();
      field.accessibilityLabel = options.label;
      if (secret) field.secure = true;
      if (purpose === 'email') field.keyboardType = 'email';
      // The keyboard the content asks for: a number pad, not the OTP layout
      // a one-time code uses.
      else if (purpose === 'number' || purpose === 'one-time-code')
        field.keyboardType = 'number';
      const traits = editorTraits(options);
      if (traits.autocapitalize !== undefined)
        field.autocapitalizationType = capitalization[traits.autocapitalize];
      if (traits.autocorrect !== undefined)
        field.autocorrect = traits.autocorrect;
      if (options.maxLength !== undefined) field.maxLength = options.maxLength;
      if (!options.multiline) {
        // The Return key says what it does; search submits from the keyboard.
        field.returnKeyType = traits.returnKey ?? 'done';
        // iOS: Return ends the edit as blurOnSubmit says, as on the web; left
        // unset, Done closes the keyboard as UIKit fields do, and a 'next'
        // field hands it on to the next field instead. (Android's DONE
        // closes the keyboard whatever this says.)
        field.closeOnReturn =
          options.blurOnSubmit ?? traits.returnKey !== 'next';
      }
      field.text = options.value ?? '';
      field.horizontalAlignment = 'left';
      field.verticalAlignment = 'top';
      const hints = {
        username: 'username',
        'current-password': 'password',
        'new-password': 'newPassword',
        email: 'emailAddress',
        'one-time-code': 'smsOTPCode',
      };
      const loaded = () => {
        if (apple && options.fontSize !== undefined)
          field.fontSize = options.fontSize;
        if (options.color !== undefined) {
          const rgba = options.color;
          field.color = new Color(
            rgba & 255,
            rgba >>> 24,
            (rgba >>> 16) & 255,
            (rgba >>> 8) & 255,
          );
        }
        if (!apple && field.android) {
          // In DIPs, at the scene's scale: NativeScript's fontSize is SP,
          // which would apply the system font scale on top of the scene's
          // text scale, already in the theme's sizes.
          if (options.fontSize !== undefined)
            field.android.setTextSize(
              android.util.TypedValue.COMPLEX_UNIT_DIP,
              options.fontSize * sceneToHost(root, renderer),
            );
          // The keyboard under the scene, never a fullscreen extract editor
          // over it (a landscape phone's default): the field stays in view.
          const editorInfo = android.view.inputmethod.EditorInfo;
          field.android.setImeOptions(
            field.android.getImeOptions() |
              editorInfo.IME_FLAG_NO_EXTRACT_UI |
              editorInfo.IME_FLAG_NO_FULLSCREEN,
          );
          field.android.setBackground(null);
          field.android.setPadding(0, 0, 0, 0);
          field.android.setIncludeFontPadding(false);
          field.android.setGravity(
            (options.multiline
              ? android.view.Gravity.TOP
              : android.view.Gravity.CENTER_VERTICAL) |
              android.view.Gravity.START,
          );
        } else if (apple) {
          field.backgroundColor = new Color('transparent');
        }
        // A clear button is a standard iOS single-line affordance.
        if (apple && field.ios && !options.multiline) {
          field.ios.clearButtonMode = 1; // whileEditing
        }
        if (apple && field.ios && hints[purpose]) {
          field.ios.textContentType =
            purpose === 'one-time-code' ? 'oneTimeCode' : hints[purpose];
        } else if (
          !apple &&
          field.android &&
          android.os.Build.VERSION.SDK_INT >= 26 &&
          hints[purpose]
        ) {
          const ids = Array.create(java.lang.String, 1);
          ids[0] = hints[purpose];
          field.android.setAutofillHints(ids);
        }
      };
      const changed = () => options.onChange(field.text ?? '');
      const submit = () => {
        options.onSubmit?.(field.text ?? '');
        if (options.blurOnSubmit === true && !options.multiline) {
          field.dismissSoftInput();
          if (apple) field.ios?.resignFirstResponder();
          else field.android?.clearFocus();
        }
      };
      const blurred = () => {
        if (options.overlay) field.visibility = 'collapsed';
        options.onBlur?.();
      };
      field.on('loaded', loaded);
      field.on('textChange', changed);
      field.on('returnPress', submit);
      field.on('blur', blurred);
      if (options.overlay) field.visibility = 'collapsed';
      root.addChild(field);
      return {
        focus() {
          field.visibility = 'visible';
          field.focus();
          if (!apple && field.android) {
            field.android.post(
              new java.lang.Runnable({
                run() {
                  field.android
                    ?.getContext()
                    .getSystemService('input_method')
                    .showSoftInput(field.android, 1);
                },
              }),
            );
          }
        },
        blur() {
          // The keyboard first, while the field still has focus: NativeScript
          // hides it only for a focused view, and a collapsed view has none
          // (on Android the IME stayed up after a tap on a button).
          field.dismissSoftInput();
          if (options.overlay) field.visibility = 'collapsed';
          if (apple) field.ios?.resignFirstResponder();
          else field.android?.clearFocus();
        },
        value: () => field.text ?? '',
        setValue(value) {
          if (field.text !== value) field.text = value;
        },
        setBounds({ x, y, width, height }) {
          const scale = sceneToHost(root, renderer);
          field.marginLeft = x * scale;
          field.marginTop = y * scale;
          field.width = width * scale;
          field.height = height * scale;
        },
        dispose() {
          field.off('loaded', loaded);
          field.off('textChange', changed);
          field.off('returnPress', submit);
          field.off('blur', blurred);
          root.removeChild(field);
          field.text = '';
        },
      };
    },
  };
}
