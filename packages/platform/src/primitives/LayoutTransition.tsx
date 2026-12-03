import { createEffect, on, onCleanup, type JSX } from 'solid-js';
import type { SceneAnimationController } from '@solid-multiplatform/renderer/contracts';
import type { ElementNode } from '../core/elementNode.js';
import type { AnimationSettings } from '../core/intrinsicTypes.js';
import type { Rect } from '../sdk/input.js';

export interface LayoutTransitionProps {
  /** Layout box in the parent view's coordinate space. */
  bounds: Rect;
  duration?: number;
  easing?: AnimationSettings['easing'];
  children?: JSX.Element;
}

const rest = { x: 0, y: 0, scaleX: 1, scaleY: 1 } as const;

/** Lay the children out at the new size and animate their visual transform. */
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

        moving?.stop();
        moving = undefined;
        const duration = props.duration ?? 220;
        const scaleX = (previous.width * (content.scaleX ?? 1)) / next.width;
        const scaleY = (previous.height * (content.scaleY ?? 1)) / next.height;
        if (
          !(duration > 0) ||
          !Number.isFinite(duration) ||
          !(scaleX > 0) ||
          !(scaleY > 0) ||
          !Number.isFinite(scaleX) ||
          !Number.isFinite(scaleY)
        ) {
          content.setImmediate('x', rest.x);
          content.setImmediate('y', rest.y);
          content.setImmediate('scaleX', rest.scaleX);
          content.setImmediate('scaleY', rest.scaleY);
          return;
        }

        // The outer node is already in the new layout. Translate the visual
        // child back to where it was painted before taking the new path.
        content.setImmediate('x', previous.x + content.x - next.x);
        content.setImmediate('y', previous.y + content.y - next.y);
        content.setImmediate('scaleX', scaleX);
        content.setImmediate('scaleY', scaleY);
        moving = content
          .animate(rest, { duration, easing: props.easing ?? 'ease-out' })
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
