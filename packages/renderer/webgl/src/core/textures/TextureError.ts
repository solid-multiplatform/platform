import type {
  SceneImageError,
  SceneImageFailure,
} from '../../../../contracts.js';
import { imageError } from '../../platform/Platform.js';

export enum TextureErrorCode {
  MEMORY_THRESHOLD_EXCEEDED = 'MEMORY_THRESHOLD_EXCEEDED',
  TEXTURE_DATA_NULL = 'TEXTURE_DATA_NULL',
  TEXTURE_TYPE_NOT_REGISTERED = 'TEXTURE_TYPE_NOT_REGISTERED',
  TEXTURE_UPLOAD_FAILED = 'TEXTURE_UPLOAD_FAILED',
}

const defaultMessages: Record<TextureErrorCode, string> = {
  [TextureErrorCode.MEMORY_THRESHOLD_EXCEEDED]: 'Memory threshold exceeded',
  [TextureErrorCode.TEXTURE_DATA_NULL]: 'Texture data is null',
  [TextureErrorCode.TEXTURE_TYPE_NOT_REGISTERED]:
    'Texture type is not registered',
  [TextureErrorCode.TEXTURE_UPLOAD_FAILED]: 'Texture upload failed',
};

export class TextureError extends Error {
  code?: TextureErrorCode;

  constructor(message: string);
  constructor(code: TextureErrorCode, message?: string);
  constructor(codeOrMessage: TextureErrorCode | string, maybeMessage?: string) {
    // `defaultMessages` is keyed by every `TextureErrorCode` value, so an own
    // property check tests the same membership as
    // `Object.values(TextureErrorCode).includes` without allocating an array
    // and without needing `Object.values` (Chrome 54, above the Chrome 38
    // floor). Not `in`: it also matches inherited names, making `'toString'`
    // a code.
    const isCode = Object.prototype.hasOwnProperty.call(
      defaultMessages,
      codeOrMessage,
    );

    const code = isCode ? (codeOrMessage as TextureErrorCode) : undefined;
    let message: string;
    if (isCode && code) {
      message = maybeMessage ?? defaultMessages[code];
    } else {
      message = String(codeOrMessage);
    }

    super(message);
    // Not `new.target.name`: that becomes a minified, unstable identifier in
    // production bundles, which breaks the duck-typed `isTextureError`
    // fallback below (it matches on the literal string `'TextureError'`).
    this.name = 'TextureError';
    if (code) this.code = code;
  }
}

export function isTextureError(err: unknown): err is TextureError {
  return (
    err instanceof TextureError ||
    (typeof err === 'object' &&
      err !== null &&
      (err as { name?: unknown }).name === 'TextureError' &&
      typeof (err as { code?: unknown }).code === 'string')
  );
}

/** The contract's failure reasons, as an own-property table. */
const REASONS: Record<SceneImageFailure, true> = {
  http: true,
  network: true,
  timeout: true,
  decode: true,
  unsupported: true,
};

/**
 * `error` as the scene contract's image error: one that already says why
 * (a platform's fetch, the image worker) is kept; any other is given
 * `reason` (an Error keeps its message, name and stack).
 */
export function asImageError(
  error: unknown,
  reason: SceneImageFailure,
): SceneImageError {
  if (error instanceof Error) {
    const known = (error as Partial<SceneImageError>).reason;
    if (
      typeof known !== 'string' ||
      Object.prototype.hasOwnProperty.call(REASONS, known) === false
    ) {
      (error as SceneImageError).reason = reason;
    }
    return error as SceneImageError;
  }
  return imageError(reason, String(error));
}
