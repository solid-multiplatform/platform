import { isInteger } from './utils.js';

/**
 * Converts a color string to a color number value.
 */
export function hexColor(color: string | number = ''): number {
  if (isInteger(color)) {
    return color;
  }

  if (typeof color === 'string') {
    // Renderer expects RGBA values
    let hex: string;
    if (color.charCodeAt(0) === 35 /* '#' */) {
      hex = color.slice(1);
      if (/^[0-9a-f]{3,4}$/i.test(hex)) {
        hex = hex.replace(/./g, (digit) => digit + digit);
      }
      if (hex.length === 6) hex += 'ff';
    } else if (
      color.charCodeAt(0) === 48 &&
      color.charCodeAt(1) === 120 /* '0x' */
    ) {
      hex = color.slice(2);
    } else {
      hex = color.length === 6 ? color + 'ff' : color;
    }
    return parseInt(hex, 16);
  }

  return 0x00000000;
}
