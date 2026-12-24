// What the NativeScript iOS typings leave out. The only hand-written native
// declarations of the Apple providers.

declare namespace NSObject {
  /**
   * Defines an Objective-C subclass of NSObject whose methods are the given
   * functions, conforming to the given protocols. `exposedMethods` gives
   * the Objective-C signature of a method no protocol declares, such as a
   * selector a display link or a gesture recognizer calls.
   */
  function extend<T extends object>(
    methods: T & ThisType<NSObject & T>,
    options?: {
      name?: string;
      protocols?: readonly object[];
      exposedMethods?: Record<
        string,
        { returns: unknown; params: readonly unknown[] }
      >;
    },
  ): { new (): NSObject & T };
}

declare namespace UIView {
  /**
   * Defines an Objective-C subclass of UIView. A method named like one of
   * UIView's overrides it, and must take as many parameters; it calls the
   * original through `UIView.prototype`. `new` makes a view with a zero frame.
   */
  function extend<T extends object>(
    methods: T & ThisType<UIView & T>,
    options?: { name?: string },
  ): { new (): UIView & T };
}
