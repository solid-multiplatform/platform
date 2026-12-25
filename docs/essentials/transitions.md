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

- `true` uses the element's `animationSettings`, or the platform's `standard`
  motion token when it has none (see [Motion tokens](#motion-tokens)).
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

Set `animationSettings` on one element to change its defaults:

```tsx
<view animationSettings={{ duration: 300, easing: 'ease-out' }} transition />
```

Without it, `transition: true` and `animate()` without settings use the
platform's `standard` token. To change that for the whole app, see
[Motion tokens](#motion-tokens).

The settings mean the same on every target. Times are in ms.

| Setting       | Meaning                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------ |
| `duration`    | The length of one play.                                                                                      |
| `delay`       | The wait before the first play, before every lap of a `loop`, and before the way back of `stopMethod`.       |
| `easing`      | A name, a `cubic-bezier(x1, y1, x2, y2)` string, or a function from progress to eased progress.              |
| `loop`        | Play again and again until `stop()`.                                                                         |
| `repeat`      | How many times to play. `0` and `1` play once.                                                               |
| `repeatDelay` | The wait between two plays of a `repeat`, at the value the play ended on. A `loop` does not use it.          |
| `stopMethod`  | `'reverse'`: having reached the target, play back to the start and stop there. With `loop`, back and forth.  |
| `spring`      | Move as a spring does; see [Springs](#springs).                                                              |
| `role`        | What the run is for: `'ui'` (the default), `'scroll'` or `'gesture'`. See [Reduced motion](#reduced-motion). |

The easing names are `linear`, `step-start`, `step-end`, and the CSS curves
`ease`, `ease-in`, `ease-out`, `ease-in-out` and `ease-in-`, `ease-out-`,
`ease-in-out-` followed by `sine`, `cubic`, `circ` or `back` (`ease-out-cubic`).
A name is the same curve on every target. An unknown name eases linearly.

On Roku, `x`, `y` and `alpha` run on the device's render thread whatever the
easing: the renderer bakes the curve, with its delay, repeats and loop, into
the device's keyframes, within a thousandth of the run's distance. This is
tested on a fake of the Roku SDK and has run on a TV
([record](/evidence/2026-12-24-roku-baked-curves.md)).

## Springs

`spring` moves a prop the way a mass on a spring moves: fast at first, then
settling. It needs no duration, because the spring decides how long it takes.

```tsx
<view
  width={312}
  height={132}
  color={0x253040ff}
  transition={{
    y: { spring: {} },
    scale: { spring: { duration: 400, bounce: 0.2 } },
  }}
/>
```

A spring takes one of three forms. Times are in ms.

| Form                            | Meaning                                                                                                  |
| ------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `{ duration, bounce }`          | SwiftUI's `Spring(duration:bounce:)`. `bounce` 0 (the default) does not overshoot; up to 1 bounces more. |
| `{ response, dampingFraction }` | SwiftUI's `.spring(response:dampingFraction:)`. `dampingFraction` defaults to 0.825; below 1 it bounces. |
| `{ stiffness, damping, mass }`  | The physics. A field left out takes the default spring's: stiffness `157.91`, damping `25.13`, mass `1`. |

`spring: {}` is the default spring, SwiftUI's `.smooth`: `{ duration: 500,
bounce: 0 }`. `SPRINGS` from `@solid-multiplatform/platform/motion` has
SwiftUI's presets in this form: `SPRINGS.smooth`, `SPRINGS.snappy`
(`bounce: 0.15`) and `SPRINGS.bouncy` (`bounce: 0.3`). It does not go past its target. `{ duration: 500, bounce: 0.2 }`
goes about 1.5% past it, `{ duration: 500, bounce: 0.3 }` about 5%.

A spring ends when the prop is within half a unit of its target (a
five-hundredth for `alpha` and colours, a two-thousandth for `scale` and
`rotation`) and stays there. So a short move ends sooner than a long one: with
the default spring, 24 units take about 0.46 s, 200 units about 0.65 s and
1000 units about 0.8 s. No spring runs longer than 10 s.

With `spring`, `duration` and `easing` are not used. `delay`, `loop`, `repeat`
and `stopMethod` work as they do without it. Every form also takes
`velocity`: the speed, in units per second, of a prop that starts at rest.

A spring is the same curve on every target. On Roku a spring of `x`, `y` or
`alpha` is baked like an easing and runs on the device's render thread.

A prop has one animation at a time, and a new one takes over smoothly. When a
prop is written while it is still moving, the new spring starts at the speed
the prop has, so focus that moves again before an element has settled does
not make it stop and start. An eased transition does the same: it starts at
the prop's speed, eases into its curve, and never passes its new target.
`velocity` in the settings is for a prop at rest: the speed a finger had when
it let go, for example.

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

## Motion tokens

Every timing the framework uses comes from one table per platform family,
`motion()` from `@solid-multiplatform/platform/motion`. Rows and columns
scroll with `motion().scroll`, `transition: true` uses `motion().standard`,
`KeepAlive` fades with `motion().fade`, and a `Marquee` scrolls
`motion().marquee.cycles` times. Use the tokens in your own components too:

```tsx
import { motion } from '@solid-multiplatform/platform/motion';

<view transition={{ alpha: motion().fade, scale: motion().standard }} />;
```

The family comes from the host: `apple` on iOS, `material` on Android
phones, `tv` on Roku, Android TV, tvOS and the browser TVs (every TV timing is
an eased curve Roku runs on its render thread), `desktop` on the web and the
desktop runtime.

| Token         | apple                      | material                            | tv                         | desktop                             |
| ------------- | -------------------------- | ----------------------------------- | -------------------------- | ----------------------------------- |
| `fade`        | 250 ms `ease`              | 200 ms `cubic-bezier(0.2, 0, 0, 1)` | 150 ms `ease-out-cubic`    | 150 ms `ease-out`                   |
| `standard`    | spring `SPRINGS.smooth`    | 300 ms `cubic-bezier(0.2, 0, 0, 1)` | 200 ms `ease-out-cubic`    | 200 ms `cubic-bezier(0.2, 0, 0, 1)` |
| `emphasized`  | spring `SPRINGS.snappy`    | 500 ms `cubic-bezier(0.2, 0, 0, 1)` | 300 ms `ease-in-out-cubic` | 300 ms `cubic-bezier(0.2, 0, 0, 1)` |
| `scroll`      | 250 ms `ease-out-cubic`    | 250 ms `ease-out-cubic`             | 250 ms `ease-out-cubic`    | 200 ms `ease-out-cubic`             |
| `release`     | spring `{ duration: 350 }` | spring `{ duration: 350 }`          | 350 ms `ease-out-cubic`    | spring `{ duration: 350 }`          |
| `reducedFade` | 200 ms `ease-out`          | 0 (lands)                           | 150 ms `ease-out-cubic`    | 150 ms `ease-out`                   |
| `marquee`     | 3 cycles, 1500 ms hold     | the same                            | the same                   | the same                            |

`setMotion` changes them for the app. Call it before render:

```ts
import { setMotion } from '@solid-multiplatform/platform/motion';

setMotion('tv'); // choose a family
setMotion({ standard: { duration: 180, easing: 'ease-out' } }); // replace a token
setMotion({ marquee: { cycles: 1 } }); // change part of the marquee token
```

A token you give replaces the family's token of that name; `scroll` and
`release` keep their role. Calls add up.

A held arrow scrolls a list in linear legs, one per auto-repeat, each a half
longer than the time since the last repeat (at most the scroll token's
duration), so a repeat that comes a little late finds the list still moving.
A press that takes a moving list over goes on at the speed it had.

## Turning transitions off

`Config.animationsEnabled = false` turns every animation off: a `transition`
writes its value at once and `animate()` puts its props on their targets at
`start()`. Only runs that continue a gesture (`role: 'gesture'`, such as a
fling) still run.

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

`withoutTransitions(fn)` does the same for every write and every `animate()`
`fn` makes, on any node, whatever its role, as UIKit's
`performWithoutAnimation`. Screen-history restore uses it to put a returning
screen's lists in place before their first frame. It covers only what `fn`
does synchronously.

```ts
import { withoutTransitions } from '@solid-multiplatform/platform';

withoutTransitions(() => {
  rail.y = -460;
  poster.alpha = 1;
});
```

## Render offsets

`translateX` and `translateY` move a node where it is painted without moving
it in layout: they add to `x` and `y` after `mountX`/`mountY`, before pivot,
scale and rotation, and the node's children, `absX`/`absY` and hit testing
move with it. Layout never reads or writes them, so a run on them and a
layout pass never fight. They are physical: a right-to-left parent does not
mirror them. Entrances, exits and `LayoutTransition` move them, not `x` and
`y`.

## Presence kinds

`Presence`, `useTransition`, `ScreenTransition` and `Screen` take `motion`: a
kind from `motion().presence`, or an object of their own. A view enters after
layout from the kind's `from` pose and exits to its `to` pose (`from` when
unset). A pose sets `alpha` and `scale` as a fraction of the view's own, and
`translateX`/`translateY` in scene units or as a percentage of the view's
size. A view sized by a text that is not measured yet fades in at once and
starts its percentage slide when the text is measured, in the frame that
first draws it.

| Kind         | apple                               | material                                                                                 | tv                                                              | desktop                                                                 |
| ------------ | ----------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `fade`       | alpha 0, `SPRINGS.smooth` both ways | alpha 0; in 220 ms `cubic-bezier(0.2, 0, 0, 1)`, out 150 ms `cubic-bezier(0.3, 0, 1, 1)` | alpha 0; in 150 ms `ease-out-cubic`, out 150 ms `ease-in-cubic` | alpha 0; in 150 ms `ease-out`, out 150 ms `ease-in`                     |
| `scale`      | from 0.8, `SPRINGS.smooth`          | from 0.9 over 220 ms, alpha over 150 ms                                                  | the `fade`                                                      | from 0.96; in 200 ms `cubic-bezier(0.2, 0, 0, 1)`, out 150 ms `ease-in` |
| `slide-up`   | from 100% of its height below       | from 20 below, out 10 up, on the `fade` timings                                          | the `fade`                                                      | from 24 below, on the `scale` timings                                   |
| `slide-down` | from 100% of its height above       | from 20 above, out 10 down                                                               | the `fade`                                                      | from 24 above                                                           |

Every kind fades from and to alpha 0. Apple's are SwiftUI's `.opacity`,
`.scale` and `.move(edge:)` transitions under `withAnimation`; Material's are
the platform's popup and grow/fade animations. On TV every kind is a
crossfade, which Roku runs on its render thread.

```tsx
<Presence when={open()} motion="slide-up" width={400} height={240} />;

// For the app: replaces one kind, keeps the others.
setMotion({
  presence: {
    fade: {
      from: { alpha: 0 },
      enter: motion().fade,
      exit: { duration: 100, easing: 'ease-in' },
    },
  },
});

// For one view: replaces parts of the family's `fade`.
<Presence when={open()} motion={{ from: { alpha: 0, translateY: 40 } }} />;
```

Reopening during an exit turns the same view round from where it is, at its
speed; layout moving the view during a run moves where it lands.

On Roku an `x`, `y` or `alpha` run, with any easing or spring, plays on the
render thread: the renderer bakes its curve into SceneGraph keyframes. Every
TV kind animates alpha only, so it runs there; a `translateX`/`translateY`
run (a custom pose, `LayoutTransition`) runs on the JavaScript clock until
Roku runs the render offset natively.

## Screen changes

[`ScreenStack`](/essentials/screen-history.md#screen-transitions) takes its
motion from `motion().screen`: `push` (Forward plays it too), `pop` and
`replace`. A motion moves two screens: `incoming` runs from its `from` pose to
rest and `outgoing` from rest to its `to` pose, each on its own `spec`, with an
optional `fade` that times alpha apart. `incomingOnTop` says which is drawn
over the other. A screen's pose also has `dim`, how strongly black covers it.

| Family   | `push`                                                                                                                                                   | `pop`                                                                                                    | `replace`                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| apple    | from 100% on top; the screen below moves to -30% and dims by 0.1; a 350 ms spring without bounce                                                         | the reverse, the leaving screen on top                                                                   | crossfade, 250 ms `ease`                       |
| material | from 96 on top, alpha over 83 ms after 50 ms; the screen below moves to -96; 450 ms `cubic-bezier(0.2, 0, 0, 1)` (AOSP `activity_open_enter` and `exit`) | the screen below from -96; the leaving one to 96 on top, alpha over 83 ms after 35 ms (`activity_close`) | crossfade, 200 ms `cubic-bezier(0.2, 0, 0, 1)` |
| tv       | crossfade, 200 ms `ease-out-cubic`                                                                                                                       | the same                                                                                                 | the same                                       |
| desktop  | crossfade, 200 ms `ease-out`                                                                                                                             | the same                                                                                                 | the same                                       |

In a crossfade the arriving screen fades in over the leaving one, which holds
still. On Roku that is one `alpha` run, on the render thread. Under a
right-to-left locale the horizontal moves are mirrored. `backdrop` (material)
fills the strip the two screens uncover with the theme's background while they
move.

```tsx
// For the app: replaces one kind, keeps the others.
setMotion({
  screen: {
    push: {
      incoming: {
        from: { translateY: '100%' },
        spec: motion().emphasized,
      },
      outgoing: { to: {}, spec: motion().emphasized },
      incomingOnTop: true,
    },
  },
});

// For one stack: every `replace` moves as a push; the rest is the family's.
<ScreenStack history={history} motion={{ replace: motion().screen.push }}>
  {(entry) => <Page entry={entry} />}
</ScreenStack>;
```

An app that replaces `push` replaces `pop` with it, so that Back is its
reverse.

## Reduced motion

When the user has asked their device for less motion, movement is replaced
by fades, as Apple's Human Interface Guidelines ask, and motion that follows
the user's own input keeps going:

- Props that move (`x`, `y`, `translateX`, `translateY`, `width`, `height`,
  `scale`, `rotation`, `mount`, `pivot`, `zIndex`, shader props) land at once. `alpha` and colours fade
  with the `reducedFade` token. On Android phones that is 0, as the system's
  "Remove animations" setting does: fades land too.
- `animate()`, and so `chain()`, puts the moving props on their targets at
  `start()` and fades the rest; with nothing to fade the controller is already
  stopped, so `waitUntilStopped()` resolves and a chain goes on.
- `Presence`, `useTransition` and `ScreenTransition` fade a view in and out
  where layout puts it: every kind keeps only its poses' `alpha`, so a slide
  or a scale never jumps to its offset before it fades.
- `ScreenStack` crossfades with the `reducedFade` token for every kind, an
  app's own motions too; on Android phones the screens change at once.
- An animation that repeats does not play: a `loop` or `stopMethod: 'reverse'`
  moves nothing, a `repeat` lands. `Marquee` does not scroll and shows its
  text ellipsized.
- Scrolling keeps animating: focus scrolling in rows, columns and grids, and
  every run with `role: 'scroll'` (iOS and Android keep animated scrolling
  under their settings too: a jump loses the user's place).
- Runs with `role: 'gesture'` (a fling's momentum, a rubber band's return, a
  sheet settling after a drag) run as they would.

The setting comes from the host's `preferences` service and follows the
device while the app runs ([Accessibility settings and
speech](/services.md#accessibility-settings-and-speech)). You do not check
it yourself. `wantsReducedMotion()` from
`@solid-multiplatform/platform/preferences` tells you what it is, for a design
that should change, not only stop. Give a run the role it has:

```ts
// The scroll position follows a button press: it should not jump.
list.animate({ y: -target }, motion().scroll);
// A fling continues the finger's motion.
content.animate(
  { y: end },
  { duration: 900, easing: 'ease-out', role: 'gesture' },
);
```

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

`Presence` from `@solid-multiplatform/platform/app` fades its view in after
layout and keeps it mounted until it has faded out. Toggle `when` instead of
wrapping it in a conditional; it accepts the same scene-node props as a view.
For an existing element, `useTransition` from
`@solid-multiplatform/platform/transition` does the same through `ref`.

```tsx
<Presence when={shown()} motion="fade" width={400} height={240}>
  <text>Saved</text>
</Presence>
```
