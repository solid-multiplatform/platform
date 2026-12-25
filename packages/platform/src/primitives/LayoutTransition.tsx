import { createEffect, on, onCleanup, type JSX } from 'solid-js';
import type { SceneAnimationController } from '@solid-multiplatform/renderer/contracts';
import type { ElementNode } from '../core/elementNode.js';
import { motion, type MotionSpec } from '../core/motion/tokens.js';
import type { Rect } from '../sdk/input.js';

export interface LayoutTransitionProps {
  /** Layout box in the parent view's coordinate space. */
  bounds: Rect;
  /** The move's timing; the family's `emphasized` token by default. */
  motion?: MotionSpec;
  children?: JSX.Element;
}

const rest = { translateX: 0, translateY: 0, scaleX: 1, scaleY: 1 } as const;

/**
 * Lay the children out at the new size at once and move their render
 * offset and scale from where they were painted to it.
 */
export function LayoutTransition(props: LayoutTransitionProps): JSX.Element {
  let content!: ElementNode;
  let moving: SceneAnimationController | undefined;

  createEffect(
    on(
      () => {
        const { x, y, width, height } = props.bounds;
        return { x, y, width, height };
      },
      (next, previous) => {
        if (
          previous === undefined ||
          (next.x === previous.x &&
            next.y === previous.y &&
            next.width === previous.width &&
            next.height === previous.height)
        )
          return;

        // A write under a run is overwritten by the run (design section 9):
        // stop it, then put the content back where it is painted.
        moving?.stop();
        moving = undefined;
        const scaleX = (previous.width * (content.scaleX ?? 1)) / next.width;
        const scaleY = (previous.height * (content.scaleY ?? 1)) / next.height;
        if (
          !(scaleX > 0) ||
          !(scaleY > 0) ||
          !Number.isFinite(scaleX) ||
          !Number.isFinite(scaleY)
        ) {
          content.setImmediate('translateX', rest.translateX);
          content.setImmediate('translateY', rest.translateY);
          content.setImmediate('scaleX', rest.scaleX);
          content.setImmediate('scaleY', rest.scaleY);
          return;
        }

        // The outer node is already in the new layout. Offset the visual
        // child back to where it was painted before taking the new path.
        content.setImmediate(
          'translateX',
          previous.x + (content.translateX ?? 0) - next.x,
        );
        content.setImmediate(
          'translateY',
          previous.y + (content.translateY ?? 0) - next.y,
        );
        content.setImmediate('scaleX', scaleX);
        content.setImmediate('scaleY', scaleY);
        moving = content
          .animate(rest, props.motion ?? motion().emphasized)
          .start();
      },
    ),
  );
  onCleanup(() => moving?.stop());

  return (
    <view
      x={props.bounds.x}
      y={props.bounds.y}
      width={props.bounds.width}
      height={props.bounds.height}
      flexItem={false}
    >
      <view
        ref={content}
        width={props.bounds.width}
        height={props.bounds.height}
        pivot={0}
      >
        {props.children}
      </view>
    </view>
  );
}
