// What the native runtime (packages/host-desktop/native) puts on the global
// object. Only this package reads it: apps use the platform's APIs.

/**
 * The ICU4X formatters behind `Intl` (native/src/intl.rs, src/web/intl.ts).
 * Each constructor returns a handle; `format` takes the handle and whether
 * the caller wants a string or a parts array.
 */
interface SolidIntl {
  plural(locale: string, type: string, key: string): number;
  number(
    locale: string,
    style: string,
    currency: string,
    grouping: string,
    key: string,
  ): number;
  date(
    locale: string,
    date: string,
    time: string,
    timeZone: string,
    zoneLong: number,
    key: string,
  ): number;
  relative(
    locale: string,
    unit: string,
    style: string,
    numeric: string,
    key: string,
  ): number;
  list(locale: string, type: string, style: string, key: string): number;
  collator(locale: string, key: string): number;
  /**
   * `parts` 0 returns the text; 1 returns `{ type, value }` parts. A date's
   * components are year, month (1-12), day, hour, minute, second and the
   * UTC offset in seconds.
   */
  format(
    handle: number,
    parts: number,
    ...values: unknown[]
  ): string | unknown[];
  compare(handle: number, left: string, right: string): number;
  /** How many formatters have been built, for tests. */
  stats(): { formatters: number; built: number };
  /** The system's IANA time zone. */
  systemTimeZone(): string;
  /** The zone's UTC offset at an instant, in seconds. */
  zoneOffset(zone: string, epochSeconds: number): number;
}

/** What `decodeImage` does besides decoding; every member is optional. */
interface SolidDecodeOptions {
  /** The source rectangle, in the oriented image's pixels; it may reach past its edges, where it is transparent. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** Whole numbers from 1; one alone keeps the proportions. */
  resizeWidth?: number;
  resizeHeight?: number;
  /** The filter: nearest, bilinear (the default), Catmull-Rom, Lanczos 3. */
  resizeQuality?: 'pixelated' | 'low' | 'medium' | 'high';
  /** 'from-image', the default, applies the EXIF orientation; 'none' does not. */
  imageOrientation?: 'from-image' | 'none' | 'flipY';
  /** Multiply colour by alpha. */
  premultiply?: boolean;
  /**
   * The source is a decoded image, not encoded bytes: its RGBA pixels, of
   * this size, which the decode shares rather than copies;
   * `premultiplied` says whether their colour is multiplied by alpha.
   */
  pixels?: { width: number; height: number; premultiplied: boolean };
}

/**
 * A decoded image: 8-bit RGBA pixels, row by row from the top. The pixels
 * are the runtime's own memory, which the collector does not count: close
 * the image once they are uploaded or copied.
 */
interface SolidDecodedImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  /** Frees the pixels now; `data` is empty afterwards. Closing again does nothing. */
  close(): void;
}

interface SolidWindowSize {
  /** Layout units: what the scene is laid out in. */
  width: number;
  height: number;
  /** The drawing buffer, in pixels. */
  pixelWidth: number;
  pixelHeight: number;
  /** Pixels per layout unit: the display's scale. */
  scale: number;
}

/** One event of a turn's batch; which fields it has depends on `type`. */
interface SolidInputEvent {
  readonly type:
    | 'keydown'
    | 'keyup'
    | 'textinput'
    | 'textediting'
    | 'pointerdown'
    | 'pointermove'
    | 'pointerup'
    | 'pointercancel'
    | 'pointerleave'
    | 'wheel'
    | 'resize'
    | 'expose'
    | 'focus'
    | 'blur'
    | 'windowstate'
    | 'close'
    | 'quit'
    | 'theme'
    | 'locale'
    | 'dropfile'
    | 'droptext';
  // Keys.
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly repeat: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  // Text: committed, composed (with the marked range) or dropped.
  readonly text: string;
  readonly start: number;
  readonly length: number;
  readonly path: string;
  // Pointers and the wheel, in layout units.
  readonly pointerId: number;
  readonly pointerType: 'mouse' | 'touch' | 'pen';
  readonly x: number;
  readonly y: number;
  readonly button: number;
  readonly buttons: number;
  readonly pressure: number;
  readonly deltaX: number;
  readonly deltaY: number;
}

interface SolidFileEntry {
  name: string;
  size: number;
  modified?: number;
  directory: boolean;
}

type SolidDone<T> = (error: Error | null, result?: T) => void;

/** `fetch`'s cache modes, which the runtime's HTTP cache implements. */
type SolidCacheMode =
  | 'default'
  | 'no-store'
  | 'reload'
  | 'no-cache'
  | 'force-cache'
  | 'only-if-cached';

interface SolidNative {
  /** The directory of the running script: relative asset paths start here. */
  readonly appDir: string;
  /** `Intl`'s formatters (native/src/intl.rs). */
  readonly intl: SolidIntl;
  /**
   * What the app was started with, after the runtime's own options: a URL
   * of the app's scheme when the system opened it for one.
   */
  readonly args: readonly string[];
  /** The window's WebGL-shaped context; absent in a run without a window. */
  readonly gl?: WebGLRenderingContext;
  readonly window?: {
    size(): SolidWindowSize;
    /** In layout units. */
    setSize(width: number, height: number): void;
    /**
     * In layout units, kept across a change of display scale; 0 by 0 removes
     * it. A smaller window grows to it.
     */
    setMinimumSize(width: number, height: number): void;
    /** A system cursor by name, or `none` to hide it; SDL is called on a change only. */
    setCursor(
      name:
        | 'default'
        | 'pointer'
        | 'text'
        | 'move'
        | 'not-allowed'
        | 'wait'
        | 'crosshair'
        | 'none',
    ): void;
    setTitle(title: string): void;
    state(): {
      focused: boolean;
      minimized: boolean;
      occluded: boolean;
      hidden: boolean;
    };
    hasTouch(): boolean;
    theme(): 'light' | 'dark' | 'unknown';
    /** Returns whether the system took the request. */
    allowScreenSaver(allow: boolean): boolean;
    screenSaverAllowed(): boolean;
    /** The window's title bar: mode, event-driven state, controls. */
    readonly chrome: {
      readonly mode: 'native' | 'custom' | 'hidden';
      readonly os: 'windows' | 'linux' | 'macos';
      readonly hitTestInstalled: boolean;
      state(): {
        focused: boolean;
        minimized: boolean;
        maximized: boolean;
        fullscreen: boolean;
        resizable: boolean;
      };
      minimize(): boolean;
      toggleMaximized(): boolean;
      setFullscreen(fullscreen: boolean): boolean;
      requestClose(): void;
      showSystemMenu(x: number, y: number): boolean;
      /** One batch of measured regions, in layout units. */
      regions(
        regions: {
          x: number;
          y: number;
          width: number;
          height: number;
          drag: boolean;
        }[],
      ): void;
    };
  };
  /** Present with a window. */
  readonly input?: {
    /**
     * `listener(events, count)` once per turn of the loop in which something
     * happened: the first `count` entries of `events`, which is reused.
     */
    listen(
      listener: ((events: SolidInputEvent[], count: number) => void) | null,
    ): void;
  };
  readonly text?: {
    start(purpose: string, multiline: boolean): void;
    stop(): void;
    active(): boolean;
    /** The edited text's place and the caret's offset in it, layout units. */
    area(
      x: number,
      y: number,
      width: number,
      height: number,
      caret: number,
    ): void;
    /** Where each user-perceived character starts, then the length. */
    graphemes(text: string): number[];
    /**
     * Where each word starts and ends, as pairs `[start, end, ...]`: the
     * Unicode word segments (UAX #29) with a letter or a digit in them.
     */
    words(text: string): number[];
  };
  readonly clipboard?: {
    read(): string;
    write(text: string): void;
  };
  readonly dialog?: {
    open(
      filters: string[],
      multiple: boolean,
      done: SolidDone<{ path: string; size: number }[]>,
    ): void;
    save(
      name: string,
      filters: string[],
      data: string | ArrayBuffer | ArrayBufferView,
      done: SolidDone<string | null>,
    ): void;
  };
  readonly system: {
    info(): {
      os: 'linux' | 'windows' | 'macos';
      arch: string;
      osVersion?: string;
      model?: string;
      memoryMb: number;
    };
    power(): {
      state: 'battery' | 'charging' | 'charged' | 'none' | 'unknown';
      percent?: number;
      seconds?: number;
    };
    locales(): string[];
    openURL(url: string): void;
    /**
     * Whether the user asked the system for less motion
     * (native/src/prefs.rs): the Settings portal on Linux, the client-area
     * animation setting on Windows, never on macOS yet. Without `done`, the
     * answer to the question the runtime asked as it opened the window, or
     * `undefined` when the system has not answered it in time. With `done`,
     * asked again on a worker thread.
     */
    reducedMotion(): boolean | undefined;
    reducedMotion(done: SolidDone<boolean>): void;
  };
  readonly fs: {
    dirs(id: string): { data?: string; cache?: string; documents?: string };
    read(path: string, asText: false, done: SolidDone<ArrayBuffer>): void;
    read(path: string, asText: true, done: SolidDone<string>): void;
    write(
      path: string,
      data: string | ArrayBuffer | ArrayBufferView,
      done: SolidDone<void>,
    ): void;
    stat(path: string, done: SolidDone<SolidFileEntry | null>): void;
    list(path: string, done: SolidDone<SolidFileEntry[]>): void;
    remove(path: string, done: SolidDone<void>): void;
  };
  readonly store: {
    load(id: string, done: SolidDone<string | null>): void;
    save(id: string, text: string, done: SolidDone<void>): void;
  };
  readonly http: {
    send(
      method: string,
      url: string,
      headers: string[],
      body: Uint8Array | undefined,
      follow: boolean,
      cache: SolidCacheMode,
      done: (
        error: Error | null,
        status?: number,
        statusText?: string,
        url?: string,
        redirected?: boolean,
        headers?: string[],
        body?: ArrayBuffer,
      ) => void,
      /**
       * A load of the renderer's asset loader: it waits behind the app's
       * own requests and takes at most four of the six request threads.
       */
      asset?: boolean,
    ): number;
    abort(id: number): void;
    /** The app's HTTP cache, in memory and on disk (native/src/http_cache.rs). */
    readonly cache: {
      /** Until it is called nothing is cached. Defaults: 32 MB, 256 MB. */
      configure(
        id: string,
        budgets?: { memoryBytes?: number; diskBytes?: number },
      ): void;
      clear(done: SolidDone<void>): void;
      /** `disk` is null until the first write has read the directory. */
      stats(): {
        memory: { bytes: number; entries: number };
        disk: { bytes: number; entries: number } | null;
        /** Disk writes queued or under way. */
        writing: number;
      };
    };
  };
  /**
   * The scene's semantics for assistive technology (native/src/a11y.rs);
   * absent without a window and in a runtime built without it.
   */
  readonly a11y?: {
    /** Absent strings are `null`, absent numbers `NaN`; `parent` 0 is the window. */
    set(
      id: number,
      parent: number,
      role: string,
      label: string,
      description: string | null,
      value: string | null,
      x: number,
      y: number,
      width: number,
      height: number,
      flags: number,
      level: number,
      min: number,
      max: number,
      now: number,
    ): void;
    remove(id: number): void;
    /** Ends a batch; `focus` 0 is the window itself. */
    commit(focus: number, scale: number): void;
    listen(callback: (action: 'focus' | 'click', id: number) => void): void;
    /** Whether assistive technology has asked for the tree. */
    active(): boolean;
  };
  /**
   * The desktop's notification service on the session bus
   * (native/src/notify.rs); absent in a runtime built without it.
   */
  readonly notifications?: {
    /** Whether the session bus has the service: one question to the bus. */
    available(): boolean;
    /** `replaces` is the id of the notification to replace, or 0. */
    show(
      app: string,
      title: string,
      body: string,
      replaces: number,
      done: SolidDone<number>,
    ): void;
  };
  /**
   * An app's secrets in the freedesktop Secret Service on the session bus
   * (native/src/secrets.rs); absent in a runtime built without it.
   */
  readonly secrets?: {
    /** Whether the session bus has the service: one question to the bus. */
    available(): boolean;
    /** The value, or `null` when the app has none under that key. */
    get(app: string, key: string, done: SolidDone<string | null>): void;
    set(app: string, key: string, value: string, done: SolidDone<void>): void;
    /** Removing a key that is not there succeeds. */
    remove(app: string, key: string, done: SolidDone<void>): void;
  };
  /**
   * NetworkManager on the system bus (native/src/network.rs); absent in a
   * runtime built without it.
   */
  readonly network?: {
    /** Whether NetworkManager is running: one question to the bus. */
    available(): boolean;
    /** Its state now (`NMState`): 70 is connected with the internet reachable. */
    state(): number;
    /** `callback(state)` on every change, from the first call on. */
    watch(callback: (state: number) => void): void;
  };
  /** Made-up input, when SOLID_DESKTOP_TEST is set: see native/src/testing.rs. */
  readonly test?: {
    key(
      down: boolean,
      scancode: number,
      keycode: number,
      modifiers?: number,
      repeat?: boolean,
    ): void;
    text(text: string, start?: number, length?: number): void;
    mouse(
      kind: 'move' | 'down' | 'up' | 'wheel',
      x: number,
      y: number,
      button?: number,
      a?: number,
      b?: number,
    ): void;
    finger(
      kind: 'down' | 'move' | 'up' | 'cancel',
      id: number,
      x: number,
      y: number,
    ): void;
    /**
     * An event of the window or the system, by name: `close`, `quit`,
     * `focus`, `blur`, `leave`, `minimized`, `restored`, `hidden`, `shown`,
     * `occluded`, `exposed`, `display-changed`, `theme`, `locale`. Only the
     * event: SDL's window flags stay as they are.
     */
    window(kind: string): void;
    drop(kind: 'file' | 'text', data: string, x: number, y: number): void;
    setScale(scale: number): void;
    /**
     * What the hit-test resolver answers at a point in layout units, as SDL's
     * own names: `draggable`, `resize-top`, `resize-topleft`, `normal`, ...
     */
    hitTest(x: number, y: number): string;
    /** The scene's published hit-test regions, in layout units. */
    regions(): {
      x: number;
      y: number;
      width: number;
      height: number;
      drag: boolean;
    }[];
    /** The cursor `window.setCursor` last showed, and how often it changed. */
    cursor(): { name: string; changes: number };
  };
  readFile(
    path: string,
    done: (error: Error | null, data?: ArrayBuffer) => void,
  ): void;
  readText(
    path: string,
    done: (error: Error | null, text?: string) => void,
  ): void;
  /**
   * Decodes on the decode pool, in `createImageBitmap`'s order: EXIF
   * orientation, the rectangle, the resize, flipY. The error has a
   * `reason`: 'decode' (no image it knows, or a broken one) or
   * 'unsupported' (a format it does not decode, or too large). Returns the
   * id `cancelDecode` takes. The source is encoded bytes, or with
   * `options.pixels` a decoded image that is not closed.
   */
  decodeImage(
    source: ArrayBuffer | ArrayBufferView | SolidDecodedImage,
    options: SolidDecodeOptions,
    done: (
      error: (Error & { reason?: 'decode' | 'unsupported' }) | null,
      image?: SolidDecodedImage,
    ) => void,
  ): number;
  /**
   * `done` of that decode is never called, and its pixels are freed as soon
   * as its thread sees it. Nothing happens for a decode that has called back.
   */
  cancelDecode(id: number): void;
  exit(code: number): void;
  /**
   * The loop's counters, for tests, and how it paces frames now: the
   * display's period, and whether the buffer swap is taken to wait for it.
   */
  stats(): {
    wakeups: number;
    frames: number;
    presents: number;
    periodMs: number;
    vsync: boolean;
  };
  write(stream: 1 | 2, text: string): void;
}

declare const __solid: SolidNative;
