# Add a renderer backend

A backend draws the scene. You need a new one only when a platform has a graphics model the existing backends cannot use. A platform that gives you a WebGL context or a 2D canvas reuses `webgl/` or `canvas/` and needs only a [host](/add-a-host.md).

Backends live in `packages/renderer`, one directory each: `webgl/`, `canvas/`, `roku/`, `dom/`.

## The contract

`packages/renderer/contracts.ts`, exported as `@solid-multiplatform/renderer/contracts`. Implement three types:

- `SceneRenderer`: `root`, `capabilities`, `createNode`, `createTextNode`, `createShader`, `createTexture`, `loadFont`, `on`, `requestRender`, `destroy`. Optional: `reprocessUpdates`, `resize`, `pause`, `resume`, `memoryInfo`.
- `SceneNode`: the writable props of `SceneNodeProps`, read-only `absX`, `absY` and `renderState`, and `insertBefore`, `animate`, `animateProp`, `on`, `once`, `off`, `destroy`.
- `SceneTextNode`: a `SceneNode` with the props of `SceneTextLayoutProps`.
  `getTextGeometry()` returns displayed lines and measured character positions
  in local scene units. Return `null` before layout or when measurements are
  unavailable. Selection can ask for geometry without scheduling a frame.

Things the contract asks of you that are easy to miss:

- The platform holds your node object and writes its properties directly, many per frame. Keep property writes cheap.
- `mount`, `pivot` and `scale` are shorthands: writing one sets both axes.
- `insertBefore(child, before)` appends when `before` is null and moves a child that is already attached, also from another parent.
- `createShader(kind, props)` returns `null` when you have no shader of that kind. The kinds the platform asks for are in `SceneEffectKind`: `rounded`, `roundedWithBorder`, `roundedWithShadow`, `roundedWithBorderWithShadow`, `linearGradient`, `radialGradient`, and `cutout`, which erases the scene inside the node's box for a video surface under it. A backend that cannot erase leaves `cutout` out and returns `null` for it, as the DOM and SceneGraph backends do.
- `capabilities` declares what you can do, so that the platform does not have to probe: `effects` lists the kinds of `SceneEffectKind` your `createShader` makes (`EFFECT_KINDS` in `packages/renderer/common/effects.ts` is all of them), and `compositorProps` the props your animations move off the JavaScript thread. A backend that animates in its own frame loop gives `NO_COMPOSITOR_PROPS`.
- `animate` and `animateProp` follow `SceneAnimationSettings` and `SceneAnimationController` as their comments in `contracts.ts` say: `repeat` counts plays, `restore()` writes the starting values, a controller is `'stopped'` until `start()`, and it reports `progress` and `velocity`.
- `on('idle', ...)` must fire when a frame ends with nothing left to draw. The platform runs its task queue from it.
- `requestRender()` schedules a frame. Draw only when something changed.

## Steps

1. Create `packages/renderer/<backend>/` and implement the three types.
2. Add `<backend>/contract.check.ts` with the three `Satisfies<...>` lines the other backends have. The package does not compile until they hold:

   ```ts
   import type {
     SceneNode,
     SceneRenderer,
     SceneTextNode,
   } from '../contracts.js';
   import type { MyNode, MyRenderer, MyTextNode } from './index.js';

   type Satisfies<Contract, _Backend extends Contract> = true;
   export type Node = Satisfies<SceneNode, MyNode>;
   export type TextNode = Satisfies<SceneTextNode, MyTextNode>;
   export type Renderer = Satisfies<
     SceneRenderer<MyNode, MyTextNode>,
     MyRenderer
   >;
   ```

3. Run the conformance suite against it (next section).
4. Export the backend as a subpath in `packages/renderer/package.json`.
5. Give a host a `createRenderer` that constructs it. See [Add a host](/add-a-host.md).

## The conformance suite

`sceneConformance(harness)` from `@solid-multiplatform/renderer/conformance` returns a list of cases. They use no test-runner API, so the same list runs under Vitest, `node:test` or Jest:

```ts
import { test } from 'vitest';
import { sceneConformance } from '@solid-multiplatform/renderer/conformance';
import type { SceneNode } from '@solid-multiplatform/renderer/contracts';
import { RendererMain } from '@solid-multiplatform/renderer';
import { scheduled, settle, target } from './conformance-harness';

for (const c of sceneConformance({
  create: () => new RendererMain({ appWidth: 1920, appHeight: 1080 }, target()),
  settle,
  childrenOf: (node) => (node as unknown as { children: SceneNode[] }).children,
  scheduled,
}))
  test('WebGL backend: ' + c.name, c.run);
```

That is `packages/platform/tests/webgl/conformance-webgl.test.tsx`. The harness has five members:

- `create()`: a fresh renderer with an empty root.
- `settle()`: resolves once the backend has applied pending updates, that is, after a frame.
- `childrenOf(node)`: the node's children in paint order. The contract has no child list, so each backend reads its own.
- `scheduled()`, optional: how many frame and timer callbacks have been requested so far. `tests/webgl/conformance-harness.ts` counts them by wrapping `requestAnimationFrame` and `setTimeout`.
- `gaps`, optional: the backend's known gaps, a case name to the id of the finding that tracks it. Such a case comes back with `gap` set; register it with `test.fails`, so the gap shows in the run and the run turns red the day it is fixed. A name that is no case throws.

The cases check that:

- a node reads back the props it was created with, and a prop write reads back;
- the `mount`, `pivot` and `scale` shorthands set both axes;
- children paint in creation order, and `insertBefore` appends, inserts, moves and takes a child from another parent;
- a destroyed node leaves its parent;
- `absX` and `absY` add every ancestor offset;
- `translateX` and `translateY` offset a node and its children where they are painted (after mount, before pivot and scale), and `absX`/`absY` include them, while `x` and `y` read back unchanged;
- `renderState` is one of the `RenderState` values;
- a clip window bounds the `renderState` of the children (also after the clip narrows, stops clipping or leaves the screen), clip margins widen it on the sides they name, and nested clip windows intersect;
- nothing is in the viewport through a clip window of no area (one that left the viewport, nested windows that do not meet);
- clip margins that reach past the bounds margin keep the children they hold in the viewport while the clipping node's box is out;
- a child is classified by its own box when its parent, which does not clip, is out of the window;
- a node of zero size out of the window has its parent's state;
- `inViewport` and `outOfViewport` fire once per change, from `Init` too for a listener attached at creation;
- `animate` returns a controller that moves nothing until `start()` and then runs to its target, and `animateProp` starts at once and lands on its target;
- every easing name follows its CSS curve at each sampled frame, and an easing function is applied to progress;
- a colour animates channel by channel;
- `animateProp` on a moving prop goes on from where the prop is, and the animation it replaces is stopped;
- a prop has one run: a leg that takes a prop from another run stops that run's track of it, the other run goes on with its other props, and a run left with none stops;
- `pause` holds the value and `start` resumes from it; `stop` leaves the props where they are; `restore` puts them back;
- `waitUntilStopped` resolves once per run, also for a prop animated a second time with the same settings object;
- `loop` runs until stopped, `repeat` is the number of plays, `stopMethod: 'reverse'` plays back to the start, and `delay` and `repeatDelay` hold the animation back; `delay` comes before every lap of a loop and before the way back, during `repeatDelay` the prop rests at the end value, and a run paused inside its `delay` waits only the rest of it when started again;
- `start()` on a run that is over plays it again from where it began;
- a renderer `pause({ immediate: true })`, where the backend has one, holds a `delay` where it was, also for a run paused and started again while the renderer is paused;
- a spring follows the spring equation on each sampled frame, in position and in `velocity`, with and without a starting velocity, ignores `duration` and `easing`, and lands on its target;
- `progress` and `velocity` follow a run and are 0 when it is stopped;
- a spring that replaces a moving animation of its prop starts at that animation's speed, and at its own `velocity` when the prop is at rest; the SwiftUI forms (`duration` and `bounce`, `response` and `dampingFraction`) follow the same equation;
- an eased run that takes a moving prop over starts at its speed, per prop, and never passes its target however fast the prop was going;
- a 24-unit default spring rests before 500 ms;
- a text node reads back its text props;
- `capabilities.effects` holds exactly the effect kinds `createShader` makes, and `capabilities.compositorProps` only props that animate;
- a `rounded` shader, when declared, is created and attaches to a node;
- listeners can be added and removed;
- with `scheduled()`: an idle scene schedules nothing, and neither does an animation that has ended, was stopped, is paused or was never started; an animation inside its `delay`, at the start or before a lap of a loop, schedules at most two callbacks (a wake near its end), one stopped or paused inside its delay leaves nothing scheduled, and a delay longer than a timer can hold (2^31 - 1 ms) schedules nothing.

The easing, colour and delay cases read no wall clock: a linear animation started in the same turn gives the progress of each frame, and the others are compared with where they should be at that progress. So animations started in one turn must step together. The cases that count what a delay schedules read the wall clock only to tell whether a count fell inside the delay; one that a late timer pushed out of it is taken again, three times at most. The case that pauses a run inside its delay reads it to tell that the run waited the rest of the delay (200 ms) and not all of it.

`packages/renderer/common/easing.ts` has the contract's easing names and a `cubic-bezier` solver (`easingFunction`). Use it unless your platform runs the curve itself.

`packages/renderer/common/spring.ts` is the spring. Make one `Spring.from(settings.spring)` per animation, take the longest `restTime(start - target, velocity, restDelta(prop))` of its props as the play's length, and on each frame call `sample(ms)` once and write `target + (start - target) * a + velocity * b` to every prop. Sampling allocates nothing.

`packages/renderer/common/carry.ts` is the eased leg that takes a moving prop over. Read the speed of the run that drives the prop (from its curve, not from frame differences), cap it with `carriedSpeed`, and write `target + (start - target) * (1 - E(p) + c * hermite(p)) + speed * (duration / 1000) * hermite(p)`, with `c` from `carryCurve(easing)`. A loop, a repeat, `stopMethod: 'reverse'`, a delay, a step easing and a colour carry nothing.

Give the harness a `scheduled()` counter. Without it the idle rule is not checked for your backend.

## Where the suite runs today

- DOM backend: `packages/platform/tests/conformance-dom.test.ts`, in jsdom, CI job `unit`.
- WebGL: `packages/platform/tests/webgl/conformance-webgl.test.tsx`, headless Chromium, CI job `browser`.
- Canvas 2D: `packages/platform/tests/webgl/conformance-canvas.test.tsx`, same job.
- Roku SceneGraph: `packages/platform/tests/webgl/conformance-roku.test.tsx`, same job. It runs the backend on an in-browser fake of the Roku SDK, not on a device.

The same job runs the shared app fixture on each backend (`fixture-*.test.tsx`) and compares Canvas and WebGL pixels (`tests/visual/run.mjs`).

Passing the suite is necessary, not sufficient. It checks the behaviour the platform relies on. It does not check what your backend draws. Add pixel or device tests of your own before you call the backend `tested` in the [feature matrix](/features.md).
