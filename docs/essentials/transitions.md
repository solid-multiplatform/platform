# Transitions and animations

A transition animates a prop when its value changes. You name the props that
animate in `transition`.

```tsx
import { createEffect, on } from 'solid-js';
import { activeElement, type ElementNode } from '@solid-multiplatform/platform';

let ring!: ElementNode;

createEffect(
  on(
    activeElement,
    (element) => {
      if (element) ring.x = element.x;
    },
    { defer: true },
  ),
);

<view
  ref={ring}
  width={312}
  height={8}
  color={0x31609bff}
  transition={{ x: true, scale: { duration: 1500, easing: 'ease-in-out' } }}
/>;
```

- `true` uses the element's `animationSettings`, or the backend's defaults when
  it has none.
- An object is the settings for that prop.
- `transition={true}` animates every animatable prop.

`transition` works in a style object too, and states use it:

```ts
const button = {
  scale: 1,
  alpha: 0.8,
  transition: {
    scale: { duration: 200, easing: 'ease-out' },
    alpha: { duration: 200, easing: 'ease-out' },
  },
  $focus: { scale: 1.1, alpha: 1 },
} as const;
```

## Animation settings

```ts
import { Config } from '@solid-multiplatform/platform';

Config.animationSettings = {
  duration: 250,
  delay: 0,
  easing: 'ease-in-out',
};
```

Set `animationSettings` on one element to change its defaults.

The settings mean the same on every target. Times are in ms.

| Setting       | Meaning                                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| `duration`    | The length of one play.                                                                                     |
| `delay`       | The wait before the first play, before every lap of a `loop`, and before the way back of `stopMethod`.      |
| `easing`      | A name, a `cubic-bezier(x1, y1, x2, y2)` string, or a function from progress to eased progress.             |
| `loop`        | Play again and again until `stop()`.                                                                        |
| `repeat`      | How many times to play. `0` and `1` play once.                                                              |
| `repeatDelay` | The wait between two plays of a `repeat`, at the value the play ended on. A `loop` does not use it.         |
| `stopMethod`  | `'reverse'`: having reached the target, play back to the start and stop there. With `loop`, back and forth. |
| `spring`      | Move as a spring does; see [Springs](#springs).                                                             |

The easing names are `linear`, `step-start`, `step-end`, and the CSS curves
`ease`, `ease-in`, `ease-out`, `ease-in-out` and `ease-in-`, `ease-out-`,
`ease-in-out-` followed by `sine`, `cubic`, `circ` or `back` (`ease-out-cubic`).
A name is the same curve on every target. An unknown name eases linearly.

On Roku, `x`, `y` and `alpha` run on the device's render thread when the
easing is within 8% of one of the device's own curves; that covers every name
above except the `back` curves and the steps, which run from JavaScript and
are exact.

## Springs

`spring` moves a prop the way a mass on a spring moves: fast at first, then
settling. It needs no duration, because the spring decides how long it takes.

```tsx
<view
  width={312}
  height={132}
  color={0x253040ff}
  transition={{ y: { spring: {} }, scale: { spring: { damping: 20 } } }}
/>
```

| Setting     | Default | Meaning                                                  |
| ----------- | ------- | -------------------------------------------------------- |
| `stiffness` | `170`   | How hard the spring pulls. Higher is faster.             |
| `damping`   | `26`    | How much it is slowed. Lower bounces more.               |
| `mass`      | `1`     | Higher is slower and bounces more.                       |
| `velocity`  | `0`     | The speed the prop starts with, in its units per second. |

`spring: {}` is the default spring. It takes about 0.8 s and does not go past
its target. Lower `damping` to make it bounce: `{ damping: 20 }` goes about 2%
past the target, `{ damping: 14 }` about 14%.

With `spring`, `duration` and `easing` are not used. `delay`, `loop`, `repeat`
and `stopMethod` work as they do without it.

A spring is the same curve on every target. On Roku it runs from JavaScript,
not on the device's render thread.

A spring takes over smoothly. When a prop with a spring transition is written
while it is still moving, the new spring starts at the speed the prop has, so
focus that moves again before an element has settled does not make it stop
and start. `velocity` in the settings is for a prop at rest: the speed a
finger had when it let go, for example.

```ts
// `speed` is what your gesture measured on release, in units per second.
sheet.transition = { y: { spring: { velocity: speed } } };
sheet.y = 0;
```

## Animating directly

`animate(props, settings)` returns a controller. Nothing moves until you call
`start()`.

```tsx
import { onMount } from 'solid-js';
import type { ElementNode } from '@solid-multiplatform/platform';

let tile!: ElementNode;

onMount(() => {
  tile.animate({ alpha: 1, scale: 1.1 }, { duration: 500 }).start();
});

<view ref={tile} width={312} height={132} alpha={0} color={0x253040ff} />;
```

The controller has:

- `start()`: starts the run, or resumes it after `pause()`. On an animation
  that has ended or was stopped, it plays again from where it began.
- `pause()`: holds the props where they are. A paused animation schedules
  nothing.
- `stop()`: ends the run. The props stay where they are.
- `restore()`: ends the run and puts the props back to their values from
  before it.
- `waitUntilStopped()`: a promise that resolves when the run stops.
- `state`: `'stopped'` before `start()` and after the run, `'running'`,
  `'paused'`, or `'scheduled'` between `start()` and the first frame.
- `progress`: how much of the current play has run, from 0 to 1.
- `velocity`: the speed of the animated prop now, in its units per second. It
  is 0 when the animation is stopped or paused. For several props it is the
  speed of the first one.

The node must be rendered. Calling `animate` earlier does nothing.

Chain animations with `chain`, then `start` on the node:

```ts
tile
  .chain({ x: 50, y: 100 }, { duration: 100 })
  .chain({ x: 250, y: 200 }, { duration: 200 })
  .chain({ x: 50, y: 100 }) // uses { duration: 200 }
  .start();
```

A `chain` call without settings reuses the settings of the one before it.

## Turning transitions off

`Config.animationsEnabled = false` turns every transition off. Values change at
once. It does not stop direct `animate` calls.

To skip transitions while a page first renders:

```ts
import { onMount } from 'solid-js';
import { Config } from '@solid-multiplatform/platform';

Config.animationsEnabled = false;
onMount(() => {
  Config.animationsEnabled = true;
});
```

Use `setImmediate` to write a numeric prop through its usual setter and skip
its transition. An animation already running on that property continues.

```ts
tile.setImmediate('alpha', 0.5);
```

`withoutTransitions(fn)` does the same for every write `fn` makes, on any
node, as UIKit's `performWithoutAnimation`. Screen-history restore uses it to
put a returning screen's lists in place before their first frame. It covers
only what `fn` does synchronously, and not direct `animate` calls.

```ts
import { withoutTransitions } from '@solid-multiplatform/platform';

withoutTransitions(() => {
  rail.y = -460;
  poster.alpha = 1;
});
```

## Platform motion defaults

`motionDefaults()` from `@solid-multiplatform/platform/motion` chooses a
screen transition from the host and renderer capabilities. Pass it to the
`motion` prop on `Screen`, `ScreenTransition` or `Presence`.

```tsx
import { motionDefaults } from '@solid-multiplatform/platform/motion';

<Screen motion={motionDefaults()}>{content}</Screen>;
```

The iOS preset uses a spring and TV uses a short fade. The Android preset
uses Material's emphasized deceleration curve. [Material motion guidance](https://github.com/material-components/material-components-android/blob/master/docs/theming/Motion.md#curves-easing--duration)

A renderer that advertises compositor alpha gets a fade with a named easing.
On Roku that easing maps to SceneGraph's `outCubic`.
An explicit spring on Roku uses the renderer's JavaScript clock.

## Reduced motion

When the user has asked their device for less motion, nothing animates:

- A `transition` writes its value at once. `Config.animationsEnabled` reads as
  `false` while the preference is on.
- `animate()`, and so `chain()`, puts the props on their targets at `start()`.
  The controller is already stopped, so `waitUntilStopped()` resolves and a
  chain goes on.
- An animation that ends where it began does not move: a `loop`, or
  `stopMethod: 'reverse'`. `Marquee` does not scroll.
- `FadeInOut` shows and hides without a fade.

You do not check the preference yourself. `viewport().reducedMotion` tells you
what it is, for a design that should change, not only stop.

## `onAnimation`

`onAnimation` reports transitions on an element. It has two events.

```tsx
<view
  width={312}
  height={132}
  transition={{ alpha: true }}
  onAnimation={{
    animating(name, endValue) {
      console.log(name, 'started, going to', endValue);
    },
    stopped(name, endValue) {
      console.log(name, 'finished at', endValue);
    },
  }}
/>
```

- `animating`: a transition started.
- `stopped`: the transition's animation stopped. A transition retargeted
  before it ends reports `stopped` once, for the last target; a looping one
  never stops on its own.

In both, `this` is the `ElementNode`, `name` is the prop and `endValue` its
target.

## Fade a subtree on insertion and removal

`FadeInOut` from `@solid-multiplatform/platform/primitives` animates its view's opacity as it enters and leaves the scene. Place the component inside the conditional that owns its lifetime. It accepts the same scene-node props as a view. For an existing element, `fadeIn(element)` starts the entrance and `await fadeOut(element)` waits for the exit before the caller removes it.
