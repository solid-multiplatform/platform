import { onCleanup, onMount, type JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import type { AnimationSettings } from '../core/intrinsicTypes.js';
import { motion } from '../core/motion/tokens.js';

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
  /**
   * The flight's length in ms. Left out, the flight runs the platform's
   * `emphasized` motion token (on Apple hosts a spring, whose `duration` this
   * replaces).
   */
  duration?: number;
  /** An easing for an eased flight of `duration` ms. */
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

/** The emphasized token, with the app's duration or easing on top. */
function flightSettings(
  duration: number | undefined,
  easing: AnimationSettings['easing'] | undefined,
): AnimationSettings {
  const spec = motion().emphasized;
  if (duration === undefined && easing === undefined) return spec;
  if (spec.spring !== undefined) {
    const spring = spec.spring as { duration?: number };
    return easing === undefined
      ? { spring: { ...spec.spring, duration } }
      : { duration: duration ?? spring.duration, easing };
  }
  return {
    duration: duration ?? spec.duration,
    easing: easing ?? spec.easing,
  };
}

/** One renderer animation for a copy travelling between two scene boxes. */
export function SharedElementFlight(
  props: SharedElementFlightProps,
): JSX.Element {
  const { from, to, duration } = props;
  if (
    !valid(from) ||
    !valid(to) ||
    (duration !== undefined && !(duration > 0 && Number.isFinite(duration)))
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
        flightSettings(duration, props.easing),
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
