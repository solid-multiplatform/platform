// The window's size and minimum size, as the build tool passes them to the
// runtime: in layout units, which the display's scale turns into pixels.
// `run` passes them as flags; packaging writes them to resources/app.json,
// which the runtime reads before SDL starts (an explicit flag wins).

/**
 * @typedef {object} DesktopWindow
 * @property {number} [width] As the window opens; 1280 when absent.
 * @property {number} [height] As the window opens; 720 when absent.
 * @property {number} [minWidth] The smallest it can be made; none when absent.
 * @property {number} [minHeight]
 */

const KEYS = ['width', 'height', 'minWidth', 'minHeight'];
const MAX = 65535;

/**
 * Throws unless `window` is a DesktopWindow the runtime takes: sizes from 1,
 * minimums from 0, all up to 65535, and no minimum above the size.
 *
 * @param {unknown} window
 * @param {string} who The caller, for the message.
 * @returns {DesktopWindow | undefined}
 */
export function checkWindow(window, who) {
  if (window === undefined) return undefined;
  if (typeof window !== 'object' || window === null || Array.isArray(window)) {
    throw new Error(
      `${who}: window must be { width, height, minWidth, minHeight }`,
    );
  }
  const given = /** @type {Record<string, unknown>} */ (window);
  for (const key of Object.keys(given)) {
    if (!KEYS.includes(key)) {
      throw new Error(`${who}: window.${key} is not one of ${KEYS.join(', ')}`);
    }
    const value = given[key];
    const least = key.startsWith('min') ? 0 : 1;
    if (
      value !== undefined &&
      (typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < least ||
        value > MAX)
    ) {
      throw new Error(
        `${who}: window.${key} must be a number from ${least} to ${MAX}`,
      );
    }
  }
  const { width, height, minWidth, minHeight } = /** @type {DesktopWindow} */ (
    given
  );
  if ((minWidth ?? 0) > (width ?? 1280) || (minHeight ?? 0) > (height ?? 720)) {
    throw new Error(`${who}: the window's minimum is larger than its size`);
  }
  return /** @type {DesktopWindow} */ (given);
}

/**
 * The runtime's flags for `window`: `--window-size=WxH` when it has a size,
 * `--min-window-size=WxH` when it has a minimum.
 *
 * @param {DesktopWindow | undefined} window
 * @returns {string[]}
 */
export function windowFlags(window) {
  if (window === undefined) return [];
  const { width, height, minWidth, minHeight } = window;
  return [
    ...(width === undefined && height === undefined
      ? []
      : [`--window-size=${width ?? 1280}x${height ?? 720}`]),
    ...(minWidth === undefined && minHeight === undefined
      ? []
      : [`--min-window-size=${minWidth ?? 0}x${minHeight ?? 0}`]),
  ];
}

/**
 * The DesktopWindow the runtime's flags describe, as `windowFlags` writes
 * them: `size` and `minimum` are `WxH`, or absent.
 *
 * @param {string | undefined} size
 * @param {string | undefined} minimum
 * @returns {DesktopWindow | undefined}
 */
export function windowFromFlags(size, minimum) {
  if (size === undefined && minimum === undefined) return undefined;
  /** @param {string} text @param {string} flag */
  const parse = (text, flag) => {
    const match = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/i.exec(text);
    if (match === null) {
      throw new Error(`${flag}: "${text}" is not a size such as 1280x720`);
    }
    return [Number(match[1]), Number(match[2])];
  };
  /** @type {DesktopWindow} */
  const window = {};
  if (size !== undefined) {
    [window.width, window.height] = parse(size, '--window-size');
  }
  if (minimum !== undefined) {
    [window.minWidth, window.minHeight] = parse(minimum, '--min-window-size');
  }
  return window;
}
