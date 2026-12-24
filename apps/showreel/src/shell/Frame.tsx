/**
 * The shell's frame: the navigation chrome and the route outlet side by side
 * (`row`, a rail) or stacked (`column`, a tab bar). Arrows move focus between
 * them; the frame itself never moves. It is sized by the `Screen` and holds
 * nothing that can outgrow it (the chrome has the platform's size, the outlet
 * takes the rest and its route scrolls inside it), so it is not a scroller:
 * a container that scrolls would slide the chrome away when focus lands in
 * the content.
 */
import type { JSX } from 'solid-js';
import { Column, Row } from '@solid-multiplatform/platform/app';
import type { ElementNode } from '@solid-multiplatform/platform';

export function Frame(props: {
  direction: 'row' | 'column';
  ref?: (node: ElementNode) => void;
  children: JSX.Element;
}): JSX.Element {
  return props.direction === 'row' ? (
    <Row
      id="frame"
      ref={props.ref}
      gap={0}
      scroll="none"
      flexBoundary="fixed"
      flexCrossBoundary="fixed"
    >
      {props.children}
    </Row>
  ) : (
    <Column
      id="frame"
      ref={props.ref}
      gap={0}
      scroll="none"
      flexBoundary="fixed"
    >
      {props.children}
    </Column>
  );
}
