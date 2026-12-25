import { createMemo, splitProps, type JSX } from 'solid-js';
import type { TextureOptions } from '@solid-multiplatform/renderer';
import type {
  SceneFailedPayload,
  SceneLoadedPayload,
} from '@solid-multiplatform/renderer/contracts';
import type { ElementNode } from '../core/elementNode.js';
import type { NewOmit, NodeProps, OnEvent } from '../core/intrinsicTypes.js';
import { hexColor } from '../core/hexColor.js';

/** How an image fits its box. */
export type ImageFit = 'cover' | 'contain' | 'fill';

export interface ImageProps extends NewOmit<
  NodeProps,
  'src' | 'placeholderColor' | 'placeholderSrc' | 'fallbackSrc'
> {
  /**
   * The image. `null` or `''` draws the placeholder image, else the
   * placeholder colour, else nothing.
   */
  src?: string | null;
  /** An image drawn while `src` loads, fitted by its own size. */
  placeholder?: string;
  /**
   * A colour drawn while `src` loads and no placeholder image is ready (not
   * under one), and in place of any image when there is no `src`.
   */
  placeholderColor?: number | string;
  /** An image drawn once `src` failed for good. */
  fallback?: string;
  /**
   * `'cover'` (the default) fills the box and crops around `focalPoint`,
   * `'contain'` fits inside it, centred, `'fill'` stretches.
   */
  fit?: ImageFit;
  /** Cover's focal point, 0 to 1 from the left and from the top. */
  focalPoint?: { x: number; y: number };
  /** `'box'` (the default) or `'source'`: see `textureOptions.decodeSize`. */
  decodeSize?: 'box' | 'source';
  /** On a `src` change, keep drawing the old image until the new one is ready. */
  keepPrevious?: boolean;
  /**
   * `onEvent.loaded`, for `src` only: never for the placeholder, even when
   * it is drawn as the image for want of a `src`.
   */
  onLoad?: (node: ElementNode, payload: SceneLoadedPayload) => void;
  /** `onEvent.failed`, once `src` failed for good (`src` only, as onLoad). */
  onError?: (node: ElementNode, payload: SceneFailedPayload) => void;
}

/**
 * An image node. The backend draws the placeholder, the fallback and the
 * fit (`placeholderSrc`, `fallbackSrc`, `textureOptions`: scene contract
 * R3 to R7); Image maps its props onto those and keeps no state.
 */
export function Image(props: ImageProps): JSX.Element {
  const [own, rest] = splitProps(props, [
    'src',
    'placeholder',
    'placeholderColor',
    'fallback',
    'fit',
    'focalPoint',
    'decodeSize',
    'keepPrevious',
    'onLoad',
    'onError',
    'color',
    'textureOptions',
    'onEvent',
  ]);
  const hasSrc = () => typeof own.src === 'string' && own.src !== '';
  const placeholderColor = () =>
    typeof own.placeholderColor === 'string'
      ? hexColor(own.placeholderColor)
      : own.placeholderColor;

  // A memo: the backend derives its texture state again on every write of
  // textureOptions, and a spread reads every prop when any one changes.
  const textureOptions = createMemo((): TextureOptions => {
    const options: TextureOptions = { ...own.textureOptions };
    const fit = own.fit ?? 'cover';
    if (fit === 'fill') delete options.resizeMode;
    else if (fit === 'contain') options.resizeMode = { type: 'contain' };
    else
      options.resizeMode = {
        type: 'cover',
        clipX: own.focalPoint?.x ?? 0.5,
        clipY: own.focalPoint?.y ?? 0.5,
      };
    if (own.decodeSize !== undefined) options.decodeSize = own.decodeSize;
    if (own.keepPrevious !== undefined) options.keepPrevious = own.keepPrevious;
    return options;
  });

  // onLoad and onError join onEvent, which the node reads once, when it is
  // rendered; each handler reads its prop when it runs. Without a src the
  // node's src is the placeholder, whose events are not src's.
  const onEvent = createMemo((): OnEvent | undefined => {
    const base = own.onEvent;
    const load = own.onLoad !== undefined;
    const error = own.onError !== undefined;
    if (!load && !error) return base;
    const events: OnEvent = { ...base };
    if (load)
      events.loaded = (target, payload) => {
        base?.loaded?.call(target, target, payload);
        if (hasSrc()) own.onLoad?.(target, payload as SceneLoadedPayload);
      };
    if (error)
      events.failed = (target, payload) => {
        base?.failed?.call(target, target, payload);
        if (hasSrc()) own.onError?.(target, payload as SceneFailedPayload);
      };
    return events;
  });

  return (
    <view
      {...rest}
      // Without a src the placeholder is the image.
      src={hasSrc() ? own.src : (own.placeholder ?? null)}
      placeholderSrc={hasSrc() ? (own.placeholder ?? null) : null}
      fallbackSrc={hasSrc() ? (own.fallback ?? null) : null}
      // The tint of the image; with no image at all, a node of the
      // placeholder colour (R3's reset applies to a cleared src too).
      color={
        hasSrc() || own.placeholder
          ? (own.color ?? 0xffffffff)
          : (placeholderColor() ?? 0)
      }
      placeholderColor={placeholderColor()}
      textureOptions={textureOptions()}
      onEvent={onEvent()}
    />
  );
}
