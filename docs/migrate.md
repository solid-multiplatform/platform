# Migrating from the old names

Solid Multiplatform grew out of the project published as `@lightningtv/solid` and later as `@solidtv/solid` ("SolidTV"). This page lists what changed for an app that used either. It is a rename plus a short list of removals.

## Packages

- `@lightningtv/solid` or `@solidtv/solid` becomes `@solid-multiplatform/platform`.
- `@lightningjs/renderer`, `@lightningtv/renderer` or `@solidtv/renderer` becomes `@solid-multiplatform/renderer`.

The platform package names the exact renderer version it was built and tested with as a peer dependency. Install that version, not the newest one.

## Imports

The subpaths an app is likely to use kept their names:

- `@solid-multiplatform/platform`
- `@solid-multiplatform/platform/primitives`
- `@solid-multiplatform/platform/primitives/router`
- `@solid-multiplatform/platform/devtools`
- `@solid-multiplatform/platform/shaders`
- `@solid-multiplatform/platform/jsx-runtime`

```ts
// before
import { Config } from '@solidtv/solid';
import { Row, Column } from '@solidtv/solid/primitives';

// after
import { Config } from '@solid-multiplatform/platform';
import { Row, Column } from '@solid-multiplatform/platform/primitives';
```

## Build configuration

- `vite-plugin-solid`: set `solid.generate` to `'universal'` and `solid.moduleName` to `'@solid-multiplatform/platform'`.
- `resolve.dedupe`: `'solid-js'`, `'@solid-multiplatform/platform'`, `'@solid-multiplatform/renderer'`.
- `tsconfig.json`: set `jsxImportSource` to `'@solid-multiplatform/platform'`.

An app created with `solid-platform init` has all of this already. See [Getting started](/getting-started.md).

## Names that did not change yet

These still carry the old project's name on `main`. Use them as they are. They will be renamed before 1.0.

- The build defines `SOLIDTV_DOM_RENDERING` and `SOLIDTV_DISABLE_SHADERS`. The older `LIGHTNING_*` defines are not read.
- The `@solidtv/source` import condition.
- `ElementNode.lng`, the backend node behind an element.

## Removed or changed

- `render` is not exported from the package root. Call `createRenderer()` and use the `render` it returns, or use `startApp` from `@solid-multiplatform/platform/host`. See [Starting an app](/essentials/render.md).
- The renderer settings `renderEngine` and `fontEngines` are ignored, with a console warning. The WebGL backend has one engine and SDF text. The Canvas 2D backend is a separate host (`canvasHost` from `@solid-multiplatform/platform/browser-tv/canvas`), which `build <target> --backend canvas` starts a browser TV on.
- `renderer.stage.shManager.registerShaderType(...)` still works through an alias that warns. Call `renderer.registerShaderType(...)`.
- There is one flex engine. The `VITE_USE_NEW_FLEX` switch is gone.
- `HashRouter`, `KeepAlive` and `KeepAliveRoute` are exported from `@solid-multiplatform/platform/primitives/router`, not from the package root.
- `<View>` and `<Text>` still work but are deprecated. Use the `<view>` and `<text>` intrinsic elements.
- `LazyUp` was removed. Use `LazyRow` and `LazyColumn`.
- The Node.js desktop host (`packages/platform/hosts/desktop`) is gone. An app's desktop build now runs in the Rust runtime that embeds Hermes, and no Node process starts the app. Install the host package into the app with `solid-platform add desktop`, then `corepack pnpm install`; the CLI builds bytecode through it. See [Desktop](/targets/desktop.md).
- The exports `@solid-multiplatform/platform/services/desktop` and `@solid-multiplatform/platform/editor/desktop` were removed with that host. They were host internals; apps use the SDK (`menus`, `update`, text fields through `TextField`) which the desktop host now provides.
- `createNetwork(fetch)` from `@solid-multiplatform/platform/network` is removed. Call `request(input, init)` from the same module, which sends through the host's `request` service with the same `timeoutMs` and `signal` on every target, or wrap a `fetch` of your own with `boundedFetch(fetch)`. A request past its deadline now rejects with an error named `TimeoutError`, not one whose message is `Request deadline exceeded`. The `request` service's `fetch` is no longer typed `typeof fetch`: it takes `RequestOptions` (`RequestInit` with `timeoutMs`). See [Network requests](/services.md#network-requests).
- Picture-in-picture moved from `FullscreenPort.pictureInPicture` and `enterPictureInPicture` to the video player. Call `player.enterPip()` when `player.capabilities.pip` is true. On Android, set `video.pictureInPicture: true` in the app config so the CLI declares support in the manifest. See [Video](/video.md#picture-in-picture).
- `PlatformCapabilities` (`useCapabilities()` and a host's `capabilities`) no longer has `insets` or `haptics`. They were fixed per target and disagreed with the hosts. `insets` was `true` on Android TV and tvOS, whose hosts report no insets. `haptics` said nothing about whether a haptics service was installed, and nothing read either flag. Use `serviceAvailable('haptics') === 'available'` (`@solid-multiplatform/platform/services`) instead of `haptics`. Read `viewport().insets` (`@solid-multiplatform/platform/viewport`) instead of `insets`; the insets are zero where the host reports none. A host that set either flag in its `capabilities` should remove it.
- `scrollAxis`, `dragToScroll` and `wheelToScroll` were removed from `@solid-multiplatform/platform/scroll`. `scrollAxis` animated by writing a signal every frame and jumped on hosts without frames. Use `createScrollEngine` (with a `driver` to animate a node), or a `Row`/`Column` with `scroll="touch"`. `revealAboveKeyboard` takes anything with `reveal(start, end, visible, duration?)`, such as an engine.
- `TOUCH_DECELERATION_RATE` and `RUBBER_BAND_COEFFICIENT` are `UIKIT_PHYSICS.decelerationRate` and `UIKIT_PHYSICS.rubberBand`. `createScrollEngine`'s `decelerationRate` and `rubberBand` options, which were never read, are replaced by `physics: Partial<ScrollPhysics>`, which is.
- A `ScrollDriver`'s `animate` receives a fourth argument, `role` (`'gesture'` or `'scroll'`); pass it to `ElementNode.animate` in the settings. Under Reduced Motion a `role: 'gesture'` run keeps its motion and every other run lands, so flings and bounces no longer stop dead. `createScrollEngine` without a driver now throws where there is no `requestAnimationFrame` instead of stepping on a 16 ms timer.
- `AXIS_LOCK_SLOP`, `chooseDragAxis` and `lockDragAxis` were removed from `@solid-multiplatform/platform/scroll`. The scene pointer alone routes a drag now: a node declares the axis it drags along with `dragAxis` (`'x'`, `'y'` or `'both'`, the default), and the press goes to the nearest node on the axis it moved along. A row using `createSwipeActions` or a view using `createPullToRefresh` should pass the helper's `dragAxis` to the node beside its `drag`, so that a drag across it scrolls the list around it. An `onPointerDrag` may return `false` from `start` to decline the drag.
- A tap on a node that only has `onPointerDrag` (such as the empty space of a `Row` with `scroll="touch"`) no longer focuses it and presses Enter.
- A wheel that nothing scrolls steps focus only where the host's inputs include `remote` (webOS). On the web and desktop it is returned to the host. An app on a remote host that does not start with `startApp` should call `setCapabilities` with its target. A wheel gesture stays with the node that took its first event until 1500 ms pass without a wheel event it could use (one its `onPointerScroll` did not return `false` from). A `Row` or `Column` with `scroll="touch"` passes the wheel on when it has no delta on its axis or is at its edge, instead of always consuming it.
- `Row` and `Column` with `scroll="touch"` do not drag with a mouse, and a touch on their content shows `$pressed` after 150 ms (`pointerPressDelay`). `useMouse` marks its points `pointerType: 'mouse'`.
- A scroll engine's release velocity uses event times and a stop rule: a finger that rests over 40 ms before it lifts does not fling. Pass the event's time to `engine.drag(phase, { x, y, time })` or `engine.dragAxis(phase, value, time)`; without one the engine reads its clock when each sample arrives. A host's `PointerSink` points take optional `time` and `pointerType`, and the `ScenePoint` a handler receives carries `time`, `synthetic` and `pointerType`; tests that compared a `ScenePoint` with `toEqual({ x, y })` compare `toMatchObject` instead.

## Controls: a tap is Enter, focus is a `$focus` style

A breaking change to the `borderBox` directive, `Grid` and the framework's controls.

- **`borderBox` and `BorderBoxStyle` are removed.** The directive created a node on every focus change and destroyed it on blur, drew in `0xffffff` (cyan, as colours are `0xRRGGBBAA`), and kept the size it read when focus first arrived. Draw focus with a `$focus` style instead, which needs no extra node and follows the host's focus policy (no ring after a tap on a phone). `focusRing(theme)` from `@solid-multiplatform/platform` gives the framework's ring, hover and pressed looks to spread into a `style`:

  ```tsx
  // before
  <view use:borderBox={{ borderSpace: 10 }} width={300} height={170} />

  // after
  <view
    width={300}
    height={170}
    style={{ ...focusRing(useTheme()), color: 0x264653ff }}
  />
  ```

- **A tap on `Checkbox`, `Radio`, `Select`, `Menu` rows, `Alert` and `Drawer` buttons, `ListState`'s action and `GestureAlternatives` focuses the control and presses Enter on it.** They had an `onMouseClick` that ran the action without focusing, so the row or column they sat in kept its old `selected` and the next arrow started from there. The control's `onEnter` is the one action; a tap runs it once. These controls and `Button` now take the Enter they handle: it no longer goes on to an `onEnter` of the row, column or screen around them.
- **`Toast`'s action is a button of its own.** The whole banner used to be the action and a focus stop. Now the message is neither, a tap on it reaches nothing under it, and the dismiss countdown stops while the action is focused or under the pointer. Running the action ends the toast: `onAction` runs, then `onDismiss`, as with Android's `Snackbar` and Flutter's `SnackBar`.
- **`Drawer`'s `side` follows the writing direction.** `start` is the right edge in a right-to-left locale.
- **`Grid` fits its width.** With no `columns` it fits as many columns as its width holds at `minItemWidth` (300 by default), where it always had 4 columns of 300. Give `columns` to keep a fixed count; with `columns` and no `itemWidth` the cells share the width. A cell with no `itemHeight` is as high as it is wide (or its width over `itemAspectRatio`), where it was 300. The focused cell is the grid node's `selected`; setting the `selected` prop on a grid that does not have focus moves its cursor but no longer pulls focus into it.

## Flex: padding offsets children on the cross axis

A breaking change to flex layout. A flex container that is padded on the side its children start from (`paddingTop` in a row, `paddingLeft` in a column) and has no `alignItems` now places its children at that padded edge. Before, only a row that takes its height from its children did so; a row with a height of its own, and every column, left the cross-axis position of each child alone, so padded text touched the container's edge unless the app moved it.

What changes for an app is a child with a cross-axis position of its own inside such a container: the position is replaced.

```tsx
<view display="flex" height={300} padding={10}>
  <view width={50} height={50} />
  <view width={50} height={50} y={40} />
</view>
```

- Before: the first child is at `y` 0 and the second at `y` 40.
- After: both are at `y` 10, the padded edge.

The same holds for `x` in a padded column: `<view display="flex" flexDirection="column" padding={10}>` now starts its children at `x` 10, and a child's own `x` is replaced.

What to do:

- A child that was moved by hand to clear the padding (`x={10}` beside `padding={10}`): remove the position. It now starts at the padded edge.
- A child that needs an offset of its own: use `marginTop` in a row or `marginLeft` in a column. A margin is added to the padded edge, so `y={40}` under `padding={10}` becomes `marginTop={30}`.
- A child that is not part of the layout (a badge, a background): set `flexItem={false}`. It keeps its own `x` and `y`.
- A container that should not move its children: it has no padding on that side, or it sets no `display: 'flex'`.

Not changed: containers with `alignItems`, children with `alignSelf`, containers padded only on the far side (`paddingBottom` in a row, `paddingRight` in a column), and the main axis. See [Layout](/flow/layout.md).

## System bars: one style, named for the glyphs

A breaking change to `applySystemBarStyle` and its `SystemBarStyle`, and the end of the second Android API beside it.

The booleans `lightStatusIcons` and `lightNavigationIcons` are gone. They meant opposite things in the two places that took them: in `applySystemBarStyle`, `true` asked for dark glyphs (Android's "light bar"); in `setSystemBars` from `@solid-multiplatform/platform/android/system`, `true` asked for light glyphs. The style now names the glyph colour, per bar:

```ts
// before
applySystemBarStyle({
  statusBarColor: 0xff101826,
  lightStatusIcons: false, // light glyphs
  lightNavigationIcons: false,
});

// after
applySystemBarStyle({
  statusBar: { content: 'light', color: 0x101826ff },
  navigationBar: { content: 'light' },
});
```

| Before                                      | After                                                      |
| ------------------------------------------- | ---------------------------------------------------------- |
| `lightStatusIcons: true`                    | `statusBar: { content: 'dark' }`                           |
| `lightStatusIcons: false`                   | `statusBar: { content: 'light' }`                          |
| `lightNavigationIcons: true` / `false`      | `navigationBar: { content: 'dark' }` / `'light'`           |
| `statusBarColor`, `navigationBarColor`      | `statusBar: { color }`, `navigationBar: { color }`         |
| `setSystemBars({ statusVisible: false })`   | `applySystemBarStyle({ statusBar: { hidden: true } })`     |
| `setSystemBars({ lightStatusIcons: true })` | `applySystemBarStyle({ statusBar: { content: 'light' } })` |

Also changed:

- A colour is a scene colour, `0xRRGGBBAA`. The type said `0xAARRGGBB`; the web provider read `0xRRGGBBAA` and the Android provider read `0xAARRGGBB`, so no one value was right on both.
- On a target with no bars, `applySystemBarStyle` does nothing and returns a function that does nothing. It threw a `CapabilityError`.
- Styles stack, and can be withdrawn in any order. Before, each restore put back whatever was there when its own style was applied, so two screens that swapped left the first screen's bars behind.
- `setSystemBars` still works and now calls `applySystemBarStyle`, with its own meaning of the booleans. It is deprecated and will be removed with the `/android/system` export; an old field passed to `applySystemBarStyle` is ignored, and TypeScript reports it.

See [System bars](/essentials/system-bars.md).

## Android phone: a status bar, and insets on every version

Two changes to what an Android phone app looks like.

- **A new phone target has a status bar.** `solid-platform init` copied the television theme, with `android:windowFullscreen`, into the phone target, so a phone app had no status bar at all. It no longer does. The scene still covers the whole window: it draws behind the bar, and `useViewport().insets.safeArea.top` is the bar's height. An existing project keeps its theme; to get the status bar, delete the `android:windowFullscreen` item from `targets/android/App_Resources/Android/src/main/res/values/styles.xml`. Content that started at `y` 0 is then under the bar: put it in `<Screen>` or `<SafeArea>`, or offset it by the inset.
- **Android 10 and older report their insets.** The host read the insets only from Android 11, so on older phones every inset was zero, the keyboard included, although the window was already edge to edge and content sat under the bars. They are now reported on every version. An app that added its own margins for old Android should remove them.

See [System bars and insets](/essentials/system-bars.md).

## What is new

- Targets beyond browser TVs, a CLI and a project layout: [Getting started](/getting-started.md) and [Targets](/targets/README.md).
- Device services behind one registry: [Services](/services.md).
- A typed contract between the platform and its drawing backends: [Architecture](/architecture.md).

## Animation settings mean the same on every backend

The WebGL backend already behaved as below. The others changed to match it, and the conformance suite now checks each of them.

- **Roku: `repeat` is the number of plays.** It was the number of plays after the first, so `repeat: 2` played three times. Subtract one from a `repeat` written for Roku.
- **Roku: `stopMethod: 'reverse'`** plays to the target, then back to the start, and stops. It used to do nothing until `stop()` was called, which then animated back. Call `animate()` towards the starting value where you relied on that.
- **Roku: `ease`, `ease-in`, `ease-out` and `ease-in-out` are the CSS curves.** They were quadratic curves; `ease` was the same curve as `ease-in-out`, and is now the CSS one, which starts fast. For the old `ease`, use `ease-in-out`. The names `easeIn`, `quadOut`, `cubicInOut` and the like are unchanged.

## Motion: one vocabulary and one gate

Every timing the framework uses comes from the motion tokens of the platform
family (`motion()` from `@solid-multiplatform/platform/motion`), and one
policy decides what the user's reduced-motion preference and the app's switch
do. See [Transitions](/essentials/transitions.md#motion-tokens).

- `Config.animationSettings` is gone. `transition: true` and `animate()`
  without settings use `motion().standard`. To change it for the app, call
  `setMotion({ standard: { duration: 250, easing: 'ease-in-out' } })` before
  render; an element's own `animationSettings` still win.
- `transition()` from `@solid-multiplatform/platform/motion` is gone. Use
  `node.animate(props, motion().standard).start()`; a new run on a prop takes
  it over at the speed it has, so nothing needs stopping first.
- The theme's `motion: { fast, normal, slow }` field is gone (nothing read
  it), and so is `motion` in `defineTheme` overrides. Use `motion()` tokens.
- `Config.animationsEnabled` is the app's switch only: it no longer reads
  `false` under reduced motion, and `false` now also lands `animate()`
  (except `role: 'gesture'` runs). Read `wantsReducedMotion()` from
  `@solid-multiplatform/platform/preferences` for the preference.
- `viewport().reducedMotion` and `ViewportInput.reducedMotion` are deprecated:
  the host's `preferences` service is the setting's only source, and a
  viewport publish no longer changes what animates. An app started with
  `mount()` instead of `startApp` calls `bindPreferences()` from
  `@solid-multiplatform/platform/preferences` itself.
- Under reduced motion, alpha and colour fade instead of landing, and focus
  scrolling keeps animating (see
  [Reduced motion](/essentials/transitions.md#reduced-motion)). Give a fling
  or a settle `role: 'gesture'` so it keeps running.
- Row and Column scroll on `motion().scroll` in both directions; the four
  direction curves are gone. `defaultTransitionBack`, `defaultTransitionForward`,
  `defaultTransitionUp` and `defaultTransitionDown` are that token.
- `withoutTransitions(fn)` also lands `animate()` calls made inside it.
- `Marquee` scrolls three cycles per focus, holding 1500 ms at the start of
  each, then shows the text ellipsized; it no longer loops while focused.

## `useTransition` attaches to an element

Keep rendering the subtree with `mounted()`. Replace the `alpha()`, `y()` and
`scale()` bindings with `ref={transition.ref}` on the scene element to animate.

```tsx
const transition = useTransition({ when: open, motion: 'slide-up' });

<Show when={transition.mounted()}>
  <view ref={transition.ref} y={120} width={400} height={240} />
</Show>;
```

Set the visible `alpha`, `y` and `scale` on the element as ordinary props. Use
`onExited` for exit completion. Code that previously subscribed to `progress()`
can read the controller's `progress` when driving a custom animation with
`ElementNode.animate()`.

## Presence: kinds from the motion family, moved by a render offset

`Presence`, `useTransition` and `ScreenTransition` take one `motion`: a
presence kind of the host's family (`'fade'`, `'scale'`, `'slide-up'`,
`'slide-down'`) or an object with `from`, `enter`, `to` and `exit`. The
family's tokens time them; see
[Presence kinds](/essentials/transitions.md#presence-kinds).

- `motion={{ type: 'slide-up' }}` is `motion="slide-up"`; `useTransition`'s
  `type` option is `motion`. `distance`, `duration`, `easing` and `spring` are
  gone: give `from: { alpha: 0, translateY: 24 }` and `enter`/`exit` specs,
  or `setMotion({ presence: { 'slide-up': ... } })` for the app.
  `TransitionType` is `PresenceKind`.
- A slide moves the new `translateX`/`translateY` props (a render offset
  layout never reads), not `y`: the view enters after layout and lands at the
  `y` layout gives it. Code that read `y` mid-entrance reads `translateY`.
- Reopening during an exit turns the same view round from where it is, at its
  speed, instead of stopping and starting again.
- `FadeInOut`, `fadeIn`, `fadeOut`, `ALPHA_NONE` and `ALPHA_FULL` are gone.
  Use `<Presence when={shown()} motion="fade">` in the conditional, or
  `useTransition` for an existing element.
- `motionDefaults()` and `chooseMotionDefaults()` are gone. A screen fades
  by default; name a kind (`<Screen motion="slide-up">`) for another.
- `LayoutTransition` takes `motion` (a spec, `motion().emphasized` by default)
  instead of `duration` and `easing`, and moves its content by render offset.
  `AnimatedNumber` has no `duration`: it uses the family's `slide-up` timing.

- **Roku: `restore()` stops the animation.** It used to keep the controller running. A controller's `state` is `'stopped'` before `start()`, not `'scheduled'`.
- **Canvas: `repeat` and `repeatDelay` work.** They were ignored, so an animation with `repeat: 3` played once. `ease-out-sine` was the `ease-in-sine` curve and is now its own.
- **Canvas: `waitUntilStopped()` belongs to one run.** A prop animated a second time with the same settings object resolved at once, so `onAnimation.stopped` fired when the second transition started, not when it ended.
- **Roku: between two plays of a `repeat` the prop rests at the end value.** It used to jump back to the start value at once and wait there.
- **Roku: a `loop` waits `delay` before every lap**, not `repeatDelay`, and `stopMethod: 'reverse'` waits `delay` before the way back. For a pause between the laps of a loop, set `delay`.
- **Roku: `start()` on an animation that has ended plays it again.** It used to do nothing.

## Insets: one value per kind, applied once

`viewport()` still works and keeps its shape, but it is one value: anything that reads it runs again when any part of it changes, the keyboard included. Read the part you need instead (all from `@solid-multiplatform/platform`):

| Before                                                     | After                                                                                   |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `viewport().width`, `.height`, `.scale`                    | `windowSize()`                                                                          |
| `viewport().safeArea`, `viewport().insets.safeArea`        | `insets('safeArea')`, or `useInsets().safeArea()` inside a container                    |
| `viewport().insets.systemBars`                             | `insets('systemBars')`, or one kind: `insets('statusBars')`, `insets('navigationBars')` |
| `viewport().insets.displayCutout`                          | `insets('displayCutout')`                                                               |
| `viewport().keyboardInset`, `viewport().insets.ime.bottom` | `keyboard().height`; `keyboardAnimation()` for the host's timing                        |

`breakpoint()` now changes only when the window class does.

Also changed:

- **A `SafeArea` inside a `Screen` or another `SafeArea` no longer applies the safe area twice.** A container that keeps its content clear of an edge consumes it: `useInsets().safeArea()` inside it is 0 on that edge, and a `SafeArea` there pads only what is left. Content in a `Portal` (`Modal`, `Toast`, `Tooltip`) starts again from the window's insets. Remove an `edges` subset you added only to undo the double inset.
- **`Screen` takes `safeAreaEdges`.** The default is all four edges. An edge left out is not applied by the screen; its children read it from `useInsets()` (a tab bar that draws under the home indicator and pads only its labels).
- **Web: the keyboard is reported when the page is zoomed.** It was 0 whenever `visualViewport.scale` was not 1. Where the browser has the VirtualKeyboard API (Chromium), the page sets `navigator.virtualKeyboard.overlaysContent`, so the browser no longer resizes or pans the page for the keyboard: the keyboard is read from `geometrychange`, with Android's keyboard timing.
- **Hosts publish `keyboard` and `insets`.** `ViewportInput.keyboardInset`, `ime`, `systemBars` and `displayCutout` are deprecated and still read: `keyboard: { height, animation }` replaces the first two, `insets: { statusBars, navigationBars, displayCutout, … }` the others.

## Keys and focus: a keyboard's own keys, and nothing focused that is gone

- **Escape no longer goes back on the web and on iOS.** On a host with a keyboard it travels the focus path as `Escape`: an open dialog, menu or sheet closes on it, an `onEscape` of yours runs (it never did in a browser), and an Escape nothing takes does nothing. Back is a Back key (`GoBack`, `BrowserBack`), the browser's own Back, or a remote's. To keep going back on Escape, handle `onEscape` at your root and call your history's `back()`.
- **Tab is a mapped key.** `onTab` and `onCaptureTab` hear it, `onKeyPress` gets `'Tab'` as its mapped name, and a `FocusGroup`'s order and `wrap={false}` now hold: the scene's own tab order used to move focus after them. It also works on a host without a pointer. `focusNext` is gone from the scene pointer and `key` from `createInputScope()`: a host's Tab goes to its key target like any other key.
- **Space presses the focused button, checkbox, radio or switch** on its release. Return `true` from `onSpace` to use the key for something else.
- **`l` is not mapped to `Last` any more.** Map a key yourself: `keyMap: { Last: 'l' }`.
- **The latest focus request wins.** A `setFocus()` in `onMount` used to lose to the `autofocus` of the screen or list around it. An autofocused `Row`, `Column` or `VirtualGrid` calls `onSelectedChanged` once on mount, not twice, after its children have rendered and been laid out.
- **Focus leaves an element as it leaves the scene**, on every target, also while it fades out. On the web, the desktop and phones it used to stay, and Enter ran the removed element's handler again. See [Focus](/essentials/focus.md#when-the-focused-element-goes-away).

## Keyboard: the screen moves with it, a tap outside dismisses it

- **`Screen` no longer shrinks for the keyboard; it shows the focused element.** Its column keeps the size the safe area gives it. When the keyboard comes up, the screen moves up just enough to keep the focused element 16 units above the keyboard (and below the safe area's top), in one animation with the keyboard's own duration and curve, and moves back as it hides: Android's `adjustPan`. A `Spacer` no longer collapses while the keyboard is up. `avoidKeyboard={false}` turns it off. Content in a scroll view is not scrolled to the field yet; the screen moves for it as for any other.
- **A tap on a `Screen`'s empty space dismisses the keyboard** on hosts with touch, as React Native's `ScrollView` does by default. Empty space includes the screen's margins and safe area. A tap on a control still reaches the control. `dismissKeyboardOnTap={false}` turns it off. While the keyboard is up, the screen's root view has an `onMouseClick`; an `onMouseClick` you give the `Screen` still runs, and dismisses too.
- **`dismissKeyboard()`** (new) hides the keyboard and ends editing in the focused field, from anywhere. Hosts provide it as the `softKeyboard` service (Android, iOS, the browser); elsewhere it does nothing.
- **`KeyboardAvoidingView` makes room for the part of it the keyboard covers**, not the keyboard's whole height, and keeps its `y`. A view that ends above the keyboard does not change. `position` moves the children (in an inner box) with the keyboard; `padding` keeps the frame and ends the children's box at the keyboard (it was the same as `height`); `height` shrinks the frame. `keyboardVerticalOffset` now adds space between the content and the keyboard, as in React Native; it used to take space away. Inside a `Screen` (which avoids the keyboard already) it does nothing: put it in a `Screen` with `avoidKeyboard={false}`, or outside one.
- **Removed: `revealAboveKeyboard`, `keyboardAwareBounds` and `useKeyboard().availableHeight` / `.insets`.** Nothing used them. `useKeyboard()` returns `visible`, `height` and `animation`; its type is now `SoftKeyboard`. For a field in a fixed layout, a `Screen` keeps it above the keyboard; for your own surface, read `keyboard()` and `keyboardAnimation()`.

## Margins, TV overscan and system chrome

- **`Screen` pads by the platform's margin, at the sides only.** Its default `padding` was 32 units on every edge of every target. It is now `layoutMargin()` on the left and right and nothing at the top and bottom: on iOS 16 at compact width and 20 wider, on Android, the web and desktop 16 at compact width and 24 wider, and 0 on a TV. A phone screen's content now starts right under the status bar and is 32 units wider. An explicit `padding` still applies to all four edges: pass `padding={32}` for the old look.
- **TVs keep content inside a 5% overscan floor.** On Roku, Tizen, webOS, Vizio, PS4 and Android TV, `insets('overscan')`, and with it the safe area that `Screen`, `SafeArea` and the overlays apply, is at least 5% of the screen on each edge (96 by 54 at 1920 by 1080), whatever the host measures. Apple TV keeps the 60 by 80 safe area tvOS reports. Content a TV `Screen` drew at 32 now starts at 96 by 54. Set `app.overscan` in `solid-platform.config.json` (or `overscan` in the `options` export, or call `setOverscan`): a fraction, exact insets, or `0` to turn the floor off.
- **Android: fullscreen is a system bar style.** `enterFullscreen()` applies a style that hides both bars and `exitFullscreen()` withdraws it, so leaving fullscreen no longer shows a bar another style hides (a player's status bar). Replacing one style with another no longer shows and hides again a bar both of them hide.
- **`navigationBar.scrim: false`** (new) removes the scrim Android 10 and later draw behind three-button navigation.
- **`excludeSystemGestures(node)`** (new) leaves an edge swipe that starts on `node` to the app, instead of Back, on Android 10 and later with gesture navigation.

## Theme: sizes per UI family, read live

A breaking change to the theme's sizes and to the size of every framework control.

The theme had one set of type sizes for every target (body 24, label 20, title 34, headline 48), and each overlay had sizes of its own, two of them chosen by whether the host had a remote. The theme is now sized for the UI family, `phone`, `tablet`, `tv` or `desktop` (`useUiFamily()`), times the OS text scale, and every control reads its sizes from it. See [Theming](/essentials/theming.md#sizes-per-ui-family).

- **Type is smaller off the TV.** Body text is 14 on the desktop and the web, 16 on Android, 17 on iOS and 29 on a TV. To keep the old sizes, set them in your theme; sizes a theme sets are kept on every family and scaled by the text scale:

  ```ts
  const theme = defineTheme({
    typography: { body: 24, label: 20, title: 34, headline: 48 },
  });
  ```

- **`Theme` has `family` and `metrics`.** `metrics` holds `minTarget`, `controlHeight`, `rowHeight`, `menuWidth`, `dialogWidth`, `focusRing` and `gutter`. Both are filled in for the family when a provider resolves the theme. A `Theme` you write out in full, without `defineTheme`, needs them to type-check (spread a built-in theme to get them), and keeps its own `typography` on every family.
- **Control sizes follow the family.** `Button` is `metrics.controlHeight` high (32 on the desktop, 44 on iOS, 48 on Android, 72 on a TV), where it was 54. The default `height` of `Select`, `Checkbox` and `Radio`, and a `RadioGroup`'s row, is `controlHeight` (was 48), and their default `width` is `metrics.menuWidth`, never wider than the safe area less a `metrics.gutter` on each side (was 280 for `Select`, 240 for `Checkbox` and `Radio`, 320 for `RadioGroup`). `GestureAlternatives` buttons are `controlHeight` high (were 44), as wide as that default in a column and half of it in a row (were 180 and 120). `Popover` defaults to `menuWidth` by five rows (was 280 by 240), `Tooltip` to at most `menuWidth` (was 320) and `Drawer` to `menuWidth` plus 80 (was 360). Menu rows are `metrics.rowHeight` (were 56, or 72 with a remote). Pass `width` and `height` where a layout depends on the old sizes.
- **`Tooltip` is drawn in the theme's colours:** the text colour as its fill and the background colour for its label. It was a fixed dark panel with light text in every theme.
- **The focus ring is `metrics.focusRing.width`:** 4 on a TV, 2 elsewhere. It was 2 everywhere.
- **A `ThemeProvider` without `theme` inside another provider keeps the outer theme.** It went back to the platform's light or dark theme. Pass `theme` to replace the outer theme, or `family` to size a part of the scene for another family.
- **`Button`, `Text` and the controls follow a theme that changes while they are on screen** in their sizes and in the colours they set as props. Colours in a `style`, `$focus` and the other states included, are still the ones the control was created with.
