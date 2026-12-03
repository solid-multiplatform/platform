import { onCleanup, onMount, type JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import type { AnimationSettings } from '../core/intrinsicTypes.js';

export interface SharedElementBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SharedElementFlightProps {
  /** Both boxes in the coordinate space of the flight's parent. */
  from: SharedElementBounds;
  to: SharedElementBounds;
  duration?: number;
  easing?: AnimationSettings['easing'];
  zIndex?: number;
  /** A visual copy of the element, laid out in the source box. */
  children?: JSX.Element;
  onDone?(): void;
}

const valid = ({ x, y, width, height }: SharedElementBounds) =>
  Number.isFinite(x) &&
  Number.isFinite(y) &&
  Number.isFinite(width) &&
  Number.isFinite(height) &&
  width > 0 &&
  height > 0;

/** One renderer animation for a copy travelling between two scene boxes. */
export function SharedElementFlight(
  props: SharedElementFlightProps,
): JSX.Element {
  const { from, to } = props;
  const duration = props.duration ?? 420;
  if (
    !valid(from) ||
    !valid(to) ||
    !(duration > 0) ||
    !Number.isFinite(duration)
  ) {
    onMount(() => props.onDone?.());
    return;
  }

  let clone!: ElementNode;
  onMount(() => {
    const run = clone
      .animate(
        {
          x: to.x,
          y: to.y,
          scaleX: to.width / from.width,
          scaleY: to.height / from.height,
        },
        { duration, easing: props.easing ?? 'cubic-bezier(0.32, 0.72, 0, 1)' },
      )
      .start();

    let live = true;
    onCleanup(() => {
      live = false;
      run.stop();
    });
    void run.waitUntilStopped().then(() => {
      if (live) props.onDone?.();
    });
  });

  return (
    <view
      ref={clone}
      x={from.x}
      y={from.y}
      width={from.width}
      height={from.height}
      pivot={0}
      flexItem={false}
      zIndex={props.zIndex}
      ariaHidden
    >
      {props.children}
    </view>
  );
}
