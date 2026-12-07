import { createMemo, on, onCleanup, Show, type JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import type { TextProps } from '../core/intrinsicTypes.js';
import {
  playTransitionPose,
  writeTransitionPose,
} from '../core/sceneTransition.js';

export interface AnimatedNumberProps extends Pick<
  TextProps,
  'fontSize' | 'fontFamily' | 'color'
> {
  value: number;
  width: number;
  height: number;
  format?(value: number): string;
  duration?: number;
}

/** Slide changing numbers within a fixed text box. */
export function AnimatedNumber(props: AnimatedNumberProps): JSX.Element {
  const current = createMemo(
    on(
      () => props.value,
      (value, previous) => ({
        value,
        initial: previous === undefined,
        direction: previous === undefined || value > previous ? 1 : -1,
      }),
    ),
  );
  let leaving: ReturnType<typeof playTransitionPose>;
  onCleanup(() => leaving?.stop());

  return (
    <view width={props.width} height={props.height} clipping>
      <Show when={current()} keyed>
        {(entry) => {
          let entering: ReturnType<typeof playTransitionPose>;
          let exitDirection = entry.direction;
          onCleanup(() => {
            exitDirection = current().direction;
            entering?.stop();
          });

          function enter(node: ElementNode) {
            if (entry.initial) return;
            writeTransitionPose(node, {
              alpha: 0,
              y: entry.direction * props.height,
            });
            entering = playTransitionPose(
              node,
              { alpha: 1, y: 0 },
              { duration: props.duration },
            );
          }

          function exit(node: ElementNode) {
            leaving?.stop();
            leaving = playTransitionPose(
              node,
              {
                alpha: 0,
                y: -exitDirection * props.height,
              },
              { duration: props.duration },
            );
            return leaving?.waitUntilStopped();
          }

          return (
            <text
              width={props.width}
              height={props.height}
              contain="width"
              maxLines={1}
              color={props.color}
              fontSize={props.fontSize}
              fontFamily={props.fontFamily}
              onCreate={enter}
              onDestroy={exit}
            >
              {props.format?.(entry.value) ?? String(entry.value)}
            </text>
          );
        }}
      </Show>
    </view>
  );
}
