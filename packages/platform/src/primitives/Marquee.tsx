import * as s from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { chainFunctions } from './utils/chainFunctions.js';
import { motion } from '../core/motion/tokens.js';
import { motionPolicy } from '../core/motion/policy.js';

export interface MarqueeAnimationProps {
  /**
   * The hold in ms at the start of every cycle. Default: the platform's
   * marquee token (`motion().marquee.hold`).
   */
  delay?: number;
  /** pixels per second, @default 200 */
  speed?: number;
  /**
   * distance between the end of the text and the start of the next animation
   * @default `0.5 * clipWidth`
   */
  scrollGap?: number;
  /** easing function, @default 'linear' */
  easing?: string;
}

export interface MarqueeControlProps {
  /**
   * Whether to scroll the text (usually: while focused). It scrolls the
   * platform's number of cycles (`motion().marquee.cycles`), then rests on
   * the ellipsized text until `marquee` goes false and true again. It does
   * not scroll under Reduced Motion or with animations off.
   */
  marquee: boolean;
}

export interface MarqueeTextProps
  extends lng.TextProps, MarqueeControlProps, MarqueeAnimationProps {
  /** width of the container */
  clipWidth: number;
}

export interface MarqueeProps
  extends
    lng.NewOmit<lng.NodeProps, 'children'>,
    MarqueeControlProps,
    MarqueeAnimationProps {
  textProps?: lng.TextProps;
  children: lng.TextProps['children'];
}

const SAFETY_MARGIN = 10;

/**
 * MarqueeText is a component that scrolls text when it overflows the container,
 * a bounded number of cycles, then shows it ellipsized.
 *
 * @example
 * ```tsx
 * <view width={400} height={28} clipping>
 *   <MarqueeText
 *     clipWidth={400}
 *     marquee={inFocus()}
 *     speed={200}
 *     delay={1000}
 *     scrollGap={24}
 *     easing='ease-in-out'
 *   >
 *     This is a long text that will scroll when it overflows the container.
 *   </MarqueeText>
 * </view>
 */
export function MarqueeText(props: MarqueeTextProps) {
  const speed = s.createMemo(() => props.speed || 200);
  const delay = s.createMemo(() => props.delay ?? motion().marquee.hold);
  const scrollGap = s.createMemo(
    () => props.scrollGap ?? props.clipWidth * 0.5,
  );

  const [textWidth, setTextWidth] = s.createSignal(0);

  const isTextOverflowing = s.createMemo(
    () => textWidth() > props.clipWidth - SAFETY_MARGIN,
  );
  // Automatic and repetitive motion: only under the full motion policy
  // (HIG: Reduce Motion), read when the marquee is turned on.
  const canScroll = s.createMemo(
    () => props.marquee && isTextOverflowing() && motionPolicy() === 'full',
  );
  // Set once the cycles have run: the text rests ellipsized, so a focused
  // tile on an idle screen draws nothing.
  const [rested, setRested] = s.createSignal(false);
  const shouldScroll = s.createMemo(() => canScroll() && !rested());

  const wasFocusedBefore = s.createMemo<boolean>(
    (p) => p || props.marquee,
    false,
  );

  s.createEffect(() => {
    if (!canScroll()) return;
    setRested(false);

    // One bounded run per text, not a loop: the two copies make each
    // restart invisible, and the run ends.
    const options: lng.AnimationSettings = {
      duration: ((textWidth() + scrollGap()) / speed()) * 1000,
      delay: delay(),
      repeat: motion().marquee.cycles,
      repeatDelay: delay(),
      easing: props.easing,
    };

    text1.setImmediate('x', 0);
    text2.setImmediate('x', textWidth() + scrollGap());

    const a1 = text1
      .animate({ x: -textWidth() - scrollGap() }, options)
      .start();
    const a2 = text2.animate({ x: 0 }, options).start();

    let live = true;
    s.onCleanup(() => {
      live = false;
      a1.stop();
      a2.stop();
    });
    void a1.waitUntilStopped().then(() => {
      if (live) setRested(true);
    });
  });

  const events = {
    loaded(el: lng.ElementNode) {
      setTextWidth(el.width);
    },
  };

  let text1!: lng.ElementNode;
  let text2!: lng.ElementNode;
  return (
    <>
      {wasFocusedBefore() && (
        <>
          <text
            {...props}
            ref={text1}
            hidden={!shouldScroll()}
            maxLines={1}
            onEvent={events}
          />
          <text {...props} ref={text2} hidden={!shouldScroll()} maxLines={1} />
        </>
      )}
      <text {...props} maxLines={1} hidden={shouldScroll()} contain="width" />
    </>
  );
}

/**
 * Marquee is a component that scrolls text when it overflows the container.
 * It uses the {@link MarqueeText} component to do the actual scrolling.
 *
 * @example
 * ```tsx
 * <Marquee
 *   width={400}
 *   marquee={inFocus()}
 *   easing='ease-in-out'
 *   textProps={{
 *     fontSize: 28,
 *   }}
 * >
 *   This is a long text that will scroll when it overflows the container.
 * </Marquee>
 * ```
 */
export function Marquee(props: MarqueeProps) {
  const [clipWidth, setClipWidth] = s.createSignal(props.width || 0);
  const clipHeight = s.createMemo(
    () =>
      props.height ||
      props.textProps?.lineHeight ||
      (props.textProps?.fontSize || 16) * 1.5,
  );

  return (
    <view
      {...props}
      height={clipHeight()}
      onLayout={
        /* @once */ chainFunctions(props.onLayout, (e: lng.ElementNode) =>
          setClipWidth(e.width),
        )
      }
      clipping={props.marquee}
    >
      <MarqueeText
        {...props.textProps}
        marquee={props.marquee}
        clipWidth={clipWidth()}
        speed={props.speed}
        delay={props.delay}
        scrollGap={props.scrollGap}
        easing={props.easing}
      >
        {props.children}
      </MarqueeText>
    </view>
  );
}
