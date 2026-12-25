# System bars and insets

A phone has a status bar at the top (the clock, the battery) and a navigation bar at the bottom or on a side (Back and Home, or the gesture handle). `applySystemBarStyle` styles both. It is the only API for them.

```tsx
import { onCleanup } from 'solid-js';
import { applySystemBarStyle } from '@solid-multiplatform/platform';

export function App() {
  // A dark app: light glyphs in both bars, for as long as the app is mounted.
  onCleanup(
    applySystemBarStyle({
      statusBar: { content: 'light' },
      navigationBar: { content: 'light' },
    }),
  );
  return <Library />;
}
```

## The style

`statusBar` and `navigationBar` take the same fields. A field left out is left as it is.

| Field     | Values                | Meaning                                                                                                                                                                               |
| --------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `content` | `'light'` or `'dark'` | The colour of what the bar draws over the app: its icons and text. `'light'` is light glyphs, for a dark background. `'dark'` is dark glyphs, for a light background.                 |
| `color`   | a scene colour        | The bar's own background, `0xRRGGBBAA` as everywhere else. Only where the host paints the bar (see the table below). Elsewhere the bar is transparent and the scene shows behind it.  |
| `hidden`  | `true` or `false`     | Hide the bar. The system shows it again for a moment when the user swipes from that edge.                                                                                             |
| `scrim`   | `true` or `false`     | `navigationBar` only. `false` removes the translucent scrim Android 10 and later draw behind three-button navigation, so the scene shows through the bar as under the gesture handle. |

`content` names the glyphs, not the bar. Android's own flag is named for the bar (`APPEARANCE_LIGHT_STATUS_BARS` means dark glyphs); the host translates.

## Styles stack

Each call adds a style and returns a function that withdraws it. A later style wins field by field, and a style can be withdrawn in any order: the bars are always what the remaining styles ask for, and with none left they are as the host had them.

```tsx
function Player() {
  // Hides the status bar over whatever `content` the app set, and gives it
  // back when the player leaves, before or after the next screen applies its own.
  onCleanup(applySystemBarStyle({ statusBar: { hidden: true } }));
  return <Video />;
}
```

A target with no bars to style does nothing and returns a function that does nothing, so the call needs no guard. `serviceAvailable('systemBars')` says whether there is anything to style.

`systemBarStyle()` returns what the app asks of the bars at this moment: every applied style, merged.

On Android `enterFullscreen()` is one of these styles (both bars `hidden`) and `exitFullscreen()` withdraws it, so a bar another style hides stays hidden when fullscreen ends. A bar that two styles in a row both hide is never shown in between.

## What each target does

| Target             | `content`     | `color`                                       | `hidden`                                |
| ------------------ | ------------- | --------------------------------------------- | --------------------------------------- |
| Android phone      | both bars     | both bars, below Android 15 only              | both bars                               |
| Web                | not available | `statusBar.color` as the page's `theme-color` | not available                           |
| iOS                | status bar    | drawn by the scene                            | status bar and home indicator auto-hide |
| TVs, desktop, Roku | no bars       | no bars                                       | no bars                                 |

On Android a bar the app has not styled follows the system: dark glyphs in light mode, light glyphs in dark mode. A `content` the app applied stays when the user switches between the two.

From Android 15 an app is drawn edge to edge and both bars are transparent: draw the colour you want behind a bar in the scene. Where the bars are, per edge, is `insets('systemBars')`.

A generated phone app with a fixed theme uses light glyphs for a dark theme and dark glyphs for a light theme. A screen can override either bar with `applySystemBarStyle`. The default system theme follows the device.

### iOS

On iPhone, `statusBar.content` selects the glyph colour and `statusBar.hidden` controls visibility. `navigationBar.hidden` asks UIKit to auto-hide the home indicator. UIKit chooses its colour and can reveal it during interaction. Draw bar backgrounds in the scene.

## Where the bars are: insets

A phone app is drawn edge to edge: the scene covers the whole window, behind the status bar, the navigation bar and the camera cutout. `insets(kind)` says how much of each edge they take, in scene units, and is reactive. The bars' kinds:

| Inset            | What it is                                                                             |
| ---------------- | -------------------------------------------------------------------------------------- |
| `statusBars`     | The status bar. 0 while it is hidden.                                                  |
| `navigationBars` | Android's navigation bar (three buttons or the gesture handle); iOS's home indicator.  |
| `systemBars`     | Both, per edge.                                                                        |
| `displayCutout`  | The camera housing: the notch, the punch hole or the Dynamic Island.                   |
| `safeArea`       | Keep content inside this: the bars, the cutout and a TV's overscan together, per edge. |

```tsx
import { insets, windowSize } from '@solid-multiplatform/platform';

function Header() {
  // The colour runs behind the status bar; the title starts below it.
  return (
    <view
      width={windowSize().width}
      height={insets('safeArea').top + 56}
      color={0x101826ff}
    >
      <text y={insets('safeArea').top + 12} x={16}>
        Library
      </text>
    </view>
  );
}
```

`<SafeArea>` and `<Screen>` apply `safeArea` for you, once: a `SafeArea` inside a `Screen` does not apply the edges the screen already has. Reach for the numbers when a surface should run behind a bar and only its content should clear it.

- **The edges move.** In landscape the cutout is on the left or the right, depending on which way the phone was turned. With three-button navigation the navigation bar moves to the other side; with gesture navigation it stays at the bottom. Never assume the top and bottom are the only insets.
- **Hiding a bar keeps the cutout.** With the status bar hidden, `statusBars` is 0 and the safe area still keeps content below the camera: on iOS `displayCutout.top` then has all of it.

| Target        | `statusBars`, `navigationBars`                                       | `displayCutout`                                         | `safeArea`                            |
| ------------- | -------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------- |
| Android phone | each from the system, every Android version the host supports        | from the system, per edge                               | the bars and the cutout               |
| iOS           | the status bar's height (0 while hidden); the home indicator's inset | the part of the safe area the status bar does not cover | UIKit's safe area                     |
| Web           | not separated: zero                                                  | not separated: zero                                     | `env(safe-area-inset-*)`              |
| Desktop       | none (`captionBar` is the scene's own title bar)                     | none                                                    | the scene's own title bar, at the top |

The keyboard, the gesture areas, keeping a field above the keyboard, TV overscan and the platform margins are on [Insets, the keyboard and safe areas](/essentials/insets.md).

## Edge swipes: `excludeSystemGestures`

With gesture navigation, Android takes a swipe in from the left or right edge as Back. A control dragged sideways at the edge (a slider, a carousel flush with the screen) asks for that part of the edge:

```tsx
import { onCleanup } from 'solid-js';
import {
  excludeSystemGestures,
  windowSize,
} from '@solid-multiplatform/platform';

function Scrubber() {
  let bar;
  onCleanup(excludeSystemGestures(() => bar));
  return <view ref={bar} width={windowSize().width} height={48} />;
}
```

The rect sent is where the node is drawn, updated when the scene settles after a change and only when it moved. Android honours at most 200 dp along each side edge (the lowest 200 dp when more is asked), and the home swipe at the bottom (`insets('mandatorySystemGestures')`) is never the app's. Ask for the control, not the whole screen. It does nothing on iOS, where an app cannot take the home swipe, and on the web, TVs and desktop.

Which of these is tested where is in the [feature matrix](/features.md).
