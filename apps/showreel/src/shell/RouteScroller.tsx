/**
 * The root of every route: a clipping viewport whose content column scrolls
 * to reveal the focused child. This is the one file that knows the scroll
 * mechanism (design 4.4); when the framework's viewport scroller lands
 * (scroll:viewport) only this body changes.
 *
 * The content's horizontal margin is applied here once, from the theme's
 * spacing scale, until a gutter token (primitives-u03) or the insets' layout
 * margin replaces it.
 */
import { onMount, type JSX } from 'solid-js';
import { Column, useTheme } from '@solid-multiplatform/platform/app';
import type { ElementNode } from '@solid-multiplatform/platform';
import { useRouter } from './router';

/**
 * The content's horizontal margin. A child that wraps text inside the
 * column keeps the same margin on its trailing side (`marginRight`).
 */
export function useGutter(): () => number {
  const theme = () => useTheme();
  return () => theme().spacing(6);
}

export interface RouteScrollerProps {
  /** `screen:<routeId>`: the route's stable id. */
  id: string;
  children?: JSX.Element;
}

export function RouteScroller(props: RouteScrollerProps): JSX.Element {
  const router = useRouter();
  const theme = () => useTheme();
  const gutter = useGutter();
  let content: ElementNode | undefined;
  // After the frame's post-mutation pass, which the route's nodes queued as
  // they entered the scene: that pass applies the outlet's own pending
  // focus, and the route's choice must come after it.
  onMount(() =>
    queueMicrotask(() => {
      if (content !== undefined && !content.destroyed) router.mounted(content);
    }),
  );
  return (
    <view id={props.id} clipping forwardFocus={0}>
      <Column
        ref={content}
        focusKey={props.id}
        x={gutter()}
        gap={theme().spacing(4)}
        padding={[theme().spacing(6), 0]}
        scroll="auto"
      >
        {props.children}
      </Column>
    </view>
  );
}
