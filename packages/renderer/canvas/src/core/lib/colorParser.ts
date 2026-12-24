export interface IParsedColor {
  /** The RGB channels are white: drawing needs no tint, at any alpha. */
  isWhite: boolean;
  /**
   * The RGB channels as one 24-bit integer (alpha excluded): the key of a
   * tinted copy, which is the same whatever alpha it is drawn at.
   */
  rgb: number;
  a: number;
  r: number;
  g: number;
  b: number;
}

const SCRATCH: IParsedColor = {
  isWhite: true,
  rgb: 0xffffff,
  a: 1,
  r: 0xff,
  g: 0xff,
  b: 0xff,
};

/**
 * Extract color components.
 *
 * Tint and alpha are separate: `isWhite` and `rgb` ignore alpha, which the
 * Canvas renderer applies with `globalAlpha` alone, so a fade never re-tints.
 *
 * Returns a shared scratch object to avoid a per-call allocation in the
 * canvas frame loop — consume it synchronously, never retain it.
 */
export function parseColor(abgr: number): IParsedColor {
  const rgb = abgr & 0xffffff;
  SCRATCH.isWhite = rgb === 0xffffff;
  SCRATCH.rgb = rgb;
  SCRATCH.a = ((abgr >>> 24) & 0xff) / 255;
  SCRATCH.b = (abgr >>> 16) & 0xff;
  SCRATCH.g = (abgr >>> 8) & 0xff;
  SCRATCH.r = abgr & 0xff;
  return SCRATCH;
}

export function parseToAbgrString(abgr: number): string {
  const a = ((abgr >>> 24) & 0xff) / 255;
  const b = (abgr >>> 16) & 0xff & 0xff;
  const g = (abgr >>> 8) & 0xff & 0xff;
  const r = abgr & 0xff & 0xff;
  return `rgba(${r},${g},${b},${a})`;
}

export function parseToRgbaString(rgba: number): string {
  const r = (rgba >>> 24) & 0xff;
  const g = (rgba >>> 16) & 0xff & 0xff;
  const b = (rgba >>> 8) & 0xff & 0xff;
  const a = (rgba & 0xff & 0xff) / 255;
  return `rgba(${r},${g},${b},${a})`;
}
