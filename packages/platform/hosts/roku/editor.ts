import type {
  EditorHost,
  EditorOptions,
} from '@solid-multiplatform/platform/editor';
import type { NativeTextPort } from './native-text-types';

/** SceneGraph uses a modal editor. Position the activating control in the app's scene. */
export function rokuEditorHost(
  port: NativeTextPort,
  unavailable: (reason: string) => void,
): EditorHost {
  return {
    createEditor(options: EditorOptions) {
      let value = options.value ?? '',
        active: ReturnType<NativeTextPort['open']> | undefined;
      const close = () => {
        active?.close();
        active = undefined;
      };
      return {
        focus() {
          close();
          const before = value;
          const purpose = options.purpose;
          // A one-time code goes on the PIN pad, which takes digits only and
          // has no length limit to set; every other field on the keyboard.
          const pin = purpose === 'one-time-code';
          active = port.open({
            title: options.label,
            initial: value,
            numeric: pin,
            secret: purpose?.endsWith('password') ?? false,
            // What voice entry listens for and when a value is complete. A
            // password gets its own domain from `secret`.
            domain:
              purpose === 'email'
                ? 'email'
                : purpose === 'number'
                  ? 'numeric'
                  : undefined,
            maximumLength: pin ? undefined : 1024,
            confirm: 'Done',
            change(next) {
              value = next;
              options.onChange(next);
            },
            done(next) {
              value = next;
              options.onChange(next);
              options.onSubmit?.(next);
              options.onBlur?.();
              active = undefined;
            },
            cancel() {
              value = before;
              options.onChange(value);
              options.onBlur?.();
              active = undefined;
            },
            failed() {
              active = undefined;
              unavailable('Native Roku editor unavailable');
            },
          });
        },
        blur: close,
        value: () => value,
        setValue(next) {
          value = next;
        },
        setBounds() {
          /* OS sizes the dialog. */
        },
        dispose() {
          close();
          value = '';
        },
      };
    },
  };
}
