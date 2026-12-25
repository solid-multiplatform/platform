import { createMemo, on, Show, untrack, type JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import type { TextProps } from '../core/intrinsicTypes.js';
import { PresenceRuns } from '../core/motion/presence.js';
import { motion, type PresenceMotion } from '../core/motion/tokens.js';

export interface AnimatedNumberProps extends Pick<
  TextProps,
  'fontSize' | 'fontFamily' | 'color'
> {
  value: number;
  width: number;
  height: number;
  format?(value: number): string;
}

/**
 * The numeric content transition: the new text comes in from the side the
 * value moves to while the old text leaves the other way, within a fixed,
 * clipped box. Timed by the family's `slide-up` presence; a family whose
 * slide does not move (TV) crossfades. A leaving text finishes its exit
 * even when the value changes again.
 */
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

  return (
    <view width={props.width} height={props.height} clipping>
      <Show when={current()} keyed>
        {(entry) => {
          let runs: PresenceRuns | undefined;
          // The way the text leaves: decided by the value that replaces it.
          let exitDirection = entry.direction;

          // By the box's height: the text's own is its line's.
          function slide(): PresenceMotion {
            const kind = motion().presence['slide-up'];
            const moves = kind.from.translateY !== undefined;
            const height = untrack(() => props.height);
            return {
              from: moves
                ? { alpha: 0, translateY: entry.direction * height }
                : { alpha: 0 },
              to: moves
                ? { alpha: 0, translateY: -exitDirection * height }
                : { alpha: 0 },
              enter: kind.enter,
              exit: kind.exit,
            };
          }

          function enter(node: ElementNode) {
            runs = new PresenceRuns(node, slide);
            if (!entry.initial) runs.enterAfterLayout();
          }

          function exit(): Promise<void> | void {
            const leaving = runs;
            if (leaving === undefined) return;
            exitDirection = current().direction;
            return new Promise<void>((resolve) => leaving.exit(resolve));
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
