# Insets, the keyboard and safe areas

A phone app is drawn edge to edge: the scene covers the whole window, under the status bar, the navigation bar or home indicator, and the camera cutout (a notch, a punch hole, the Dynamic Island). A TV may crop the edges of the picture. The software keyboard rises over the bottom of the window. Insets say how much of each edge these take, so that content stays clear of them while backgrounds still fill the window.

Most apps need nothing beyond `<Screen>`: it keeps its content inside the safe area, keeps the focused field above the keyboard and dismisses the keyboard on a tap outside. The rest of this page is for the cases a `Screen` does not cover. Bar styles (glyph colour, hiding the bars, fullscreen) are on [System bars and insets](/essentials/system-bars.md).

## Kinds and groups

`insets(kind)` returns one kind of inset, `{ top, right, bottom, left }`, in scene units. It is reactive and changes only when that kind changes: a reader of the status bar does not run when the keyboard moves. The names follow Android's `WindowInsetsCompat.Type` and Compose's `WindowInsets`.

| Kind                      | What it is                                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `statusBars`              | The status bar (0 while it is hidden).                                                                    |
| `navigationBars`          | Android's navigation bar (three buttons or the gesture handle); iOS's home indicator.                     |
| `captionBar`              | A title bar the scene draws (desktop `TitleBar`).                                                         |
| `displayCutout`           | The camera housing, per edge: in landscape it is on the left or the right.                                |
| `overscan`                | TV overscan: what the TV reports, never less than the floor below.                                        |
| `systemGestures`          | The edges where a swipe belongs to the system (Back from the sides, Home from the bottom).                |
| `mandatorySystemGestures` | The gestures an app cannot take back (Home, Notification Center).                                         |
| `tappableElement`         | Bars that take taps: three-button navigation, the status bar. 0 for a gesture handle.                     |
| `ime`                     | The software keyboard, from the bottom of the window. `keyboard()` has it with its animation (see below). |

Two groups are the per-edge maximum of their members:

- `systemBars`: `statusBars`, `navigationBars` and `captionBar`.
- `safeArea`: the system bars, the cutout, the TV overscan and the safe area the host measures as one value (UIKit's `safeAreaInsets`, the web's `env(safe-area-inset-*)`). Keep content inside it.

The keyboard is never part of a group. The room to keep clear at the bottom is `Math.max(insets('safeArea').bottom, keyboard().height)`, never the sum: Android's keyboard inset already covers the navigation bar under it.

`windowSize()` is the window's `{ width, height, scale }` (scale is device pixels per scene unit). It changes on a resize or a rotation, never for an inset or the keyboard: the window does not shrink when the keyboard rises.

`viewport()` and `useViewport()` still return all of this as one value, and run again when any part changes. Read the narrow accessors in new code.

## Units

Everything is in scene units, the units the scene lays out in: points on iOS, density-independent pixels on Android, CSS pixels on the web. A `Screen` with a `designSize` scales its content; inside it `useInsets()` is in its design units.

## Applying an inset once

A container that keeps its content clear of an edge consumes that edge for everything inside it, so nothing nested applies it again (Compose's `consumeWindowInsets`, Flutter's `MediaQuery.removePadding`).

| Container              | Applies                                                                     |
| ---------------------- | --------------------------------------------------------------------------- |
| `Screen`               | the safe area on `safeAreaEdges` (default all four), and the keyboard       |
| `SafeArea`             | the edges in `edges` (default all four) that are left, as padding or margin |
| `KeyboardAvoidingView` | the keyboard, unless a container above (a `Screen`) already handles it      |
| `Portal` content       | starts again from the window: a dialog opened inside a `Screen` sees it all |

`useInsets()` reads what is left at a point of the tree: `safeArea()` (the edges no container above has applied, in local units) and `keyboardHandled()`. A container of your own that pads by `useInsets().safeArea()` wraps its children in `<InsetScope consume={['bottom']}>` so they see that edge as applied.

```tsx
import { Screen, Spacer } from '@solid-multiplatform/platform/app';
import { useInsets, windowSize } from '@solid-multiplatform/platform';
import { SafeArea } from '@solid-multiplatform/platform/primitives';

// The screen applies the top edge only, with no side margins: the tab bar
// spans the window and takes the other edges itself.
function Library() {
  return (
    <Screen safeAreaEdges={['top']} padding={0}>
      <Shelves />
      <Spacer />
      <TabBar />
    </Screen>
  );
}

// The bar's colour runs under the home indicator and, in landscape, the
// cutout; its tabs clear both.
function TabBar() {
  const { safeArea } = useInsets(); // the edges the screen left
  return (
    <SafeArea
      edges={['left', 'right', 'bottom']}
      width={windowSize().width}
      height={49 + safeArea().bottom}
      style={{ color: 0x101826ff }}
    >
      <Tabs height={49} />
    </SafeArea>
  );
}
```

A `SafeArea` is the window's size unless it is given `width` and `height`: inside a `Screen`, give it both.

`contentRect({ edges, keyboard })` is the box a window-level surface (a sheet, a dialog) may draw in: the window less the safe area, and less the keyboard at the bottom when `keyboard` is true.

## The keyboard

`keyboard()` is `{ height, animation? }`: the height the keyboard covers at the bottom of the window once its current animation ends, and the host's animation of that change (`duration` in milliseconds, `easing`, `startedAt`). The host publishes it once per change, at the start of the animation, never per frame. `keyboardAnimation()` returns what is left of the animation that is running now, or `undefined`. `useKeyboard()` wraps both as `visible()`, `height()` and `animation()`.

| Host           | Where the keyboard comes from                                                                         | Its timing                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Android phone  | `WindowInsetsAnimationCompat`: the end state the system dispatches, published at `onStart`            | the system's duration times the animator duration scale (none when animations are off) and its curve       |
| iOS            | `UIKeyboardWillChangeFrameNotification`: the end frame in the screen's coordinates; a docked keyboard | UIKit's duration and curve; a floating or undocked iPad keyboard covers nothing                            |
| Web (Chromium) | the VirtualKeyboard API (`overlaysContent` set from script, `geometrychange`)                         | Android's own, assumed (the API gives none; not measured on a phone): 285 ms, `cubic-bezier(0.2, 0, 0, 1)` |
| Web (others)   | `visualViewport`, at any zoom                                                                         | none: the browser reports after the keyboard has moved                                                     |
| TVs, desktop   | none: `keyboard().height` stays 0                                                                     |                                                                                                            |

Android TV's on-screen keyboard, and one a TV's browser opens, are not reported by their hosts: the keyboard covers the bottom of the scene, and nothing below moves a field out from under it. Place text fields in the upper half of a TV screen.

### Keeping the focused field visible

A `Screen` keeps the focused element above the keyboard, as Android's `adjustPan` does: when the keyboard rises over the focused field, the screen moves up in one renderer animation with the keyboard's own duration and curve, just far enough to put the field 16 units above the keyboard and never past the top of the safe area. Its layout does not change; no JavaScript runs per frame. When the keyboard goes down the screen moves back. `avoidKeyboard={false}` turns it off.

`KeyboardAvoidingView` makes room where no `Screen` does (React Native's component, with the same props). It uses only the part of the view the keyboard covers. `behavior="position"` moves its children up with the keyboard's animation; `"padding"` keeps its frame and ends the children's box at the keyboard; `"height"` shrinks the frame. `padding` and `height` change the layout once, as the keyboard starts to move, rather than with it. Inside a `Screen` that avoids the keyboard it does nothing.

### Dismissing the keyboard

- **A tap outside.** While the keyboard is up, a tap on a `Screen`'s empty space, its margins or its safe area dismisses it on hosts with touch (`dismissKeyboardOnTap`, React Native's `keyboardShouldPersistTaps="never"`). A tap on a control still reaches the control, and a tap on another field moves editing there.
- **In code.** `dismissKeyboard()` ends editing in the focused field and hides the keyboard, as React Native's `Keyboard.dismiss()`: Android hides the IME and clears the native field's focus, iOS calls `endEditing(true)` on the window, the web and the browser TVs blur the page's input. Android TV puts its on-screen keyboard down the same way as a phone. It does nothing on Roku, Apple TV and desktop.
- **Return.** A field with `blurOnSubmit` ends editing when Return submits.

A drag on a scroller does not dismiss the keyboard yet.

## Edge swipes

`excludeSystemGestures(() => node)` asks Android to leave its edge swipes (Back) over the node to the app: a slider or carousel at the edge of the screen. Android honours at most 200 dp per side, and never the Home swipe. It does nothing on other targets. See [System bars and insets](/essentials/system-bars.md#edge-swipes-excludesystemgestures).

## TV overscan and margins

On Roku, Tizen, webOS, Vizio, PS4 and Android TV, `insets('overscan')` is never less than 5% of the screen per edge (96 by 54 at 1920 by 1080, the action-safe zone Roku and Android TV ask for). Apple TV uses the safe area tvOS reports (60 by 80). The floor is part of `safeArea`, so a `Screen` and the overlays keep content inside it while backgrounds drawn edge to edge still fill the screen. `app.overscan` in `solid-platform.config.json`, or `setOverscan()`, changes it: a fraction of the screen, exact insets, or `0` for none.

`layoutMargin()` is the platform's horizontal margin, which a `Screen` adds inside the safe area on the left and right: iOS 16 at compact width and 20 wider (UIKit's system minimum layout margins), Android, the web and desktop 16 and 24 (Material's window margins), TVs 0 (their safe area is the margin). There is none at the top and bottom. An explicit `padding` on a `Screen` replaces it on all four edges.

## What each target reports

| Target                   | Safe area                                  | Kinds                                                                                           | Keyboard                            | `dismissKeyboard()` |
| ------------------------ | ------------------------------------------ | ----------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------- |
| Android phone            | the system bars and the cutout             | each from `WindowInsetsCompat.Type`, in every rotation and navigation mode                      | animated (see above)                | yes                 |
| iOS                      | UIKit's safe area                          | derived: the status bar, the home indicator, the sensor housing, gestures at the top and bottom | animated                            | yes                 |
| Web                      | `env(safe-area-inset-*)`                   | not separated: zero                                                                             | VirtualKeyboard or `visualViewport` | yes                 |
| Android TV               | what the TV reports, at least the 5% floor | `overscan`                                                                                      | none                                | yes                 |
| Apple TV                 | tvOS's safe area                           | `overscan`                                                                                      | none                                | no                  |
| Tizen, webOS, Vizio, PS4 | the 5% floor                               | `overscan`                                                                                      | none                                | yes                 |
| Roku                     | the 5% floor                               | `overscan`                                                                                      | none                                | no                  |
| Desktop                  | the scene's own title bar, at the top      | `captionBar`                                                                                    | none                                | no                  |

Which of these is tested where is in the [feature matrix](/features.md): the `viewport-insets` and `keyboard-avoidance` rows.
