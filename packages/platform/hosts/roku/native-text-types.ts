export interface NativeTextRequest {
  title: string;
  initial: string;
  /**
   * The PIN pad (`StandardPinPadDialog`), which takes digits only, instead
   * of the keyboard dialog (`StandardKeyboardDialog`).
   */
  numeric: boolean;
  secret: boolean;
  /**
   * The keyboard dialog's domain: what voice entry listens for and when a
   * value is complete. The PIN pad has none.
   */
  domain?: 'generic' | 'email' | 'alphanumeric' | 'numeric' | 'password';
  /** Allow Roku voice dictation. Defaults to true. */
  voice?: boolean;
  /**
   * The most characters the dialog takes. On the PIN pad it is also the
   * number of digit slots it draws (4 unless set).
   */
  maximumLength: number;
  confirm: string;
  change: (value: string) => void;
  done: (value: string) => void;
  cancel: () => void;
  failed: () => void;
}

export interface NativeTextPort {
  open(request: NativeTextRequest): { close(): void };
  ownsInput(): boolean;
}
