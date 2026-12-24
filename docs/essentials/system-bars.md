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

`statusBar` and `navigationBar` take the same three fields. A field left out is left as it is.

| Field     | Values                | Meaning                                                                                                                                                                              |
| --------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `content` | `'light'` or `'dark'` | The colour of what the bar draws over the app: its icons and text. `'light'` is light glyphs, for a dark background. `'dark'` is dark glyphs, for a light background.                |
| `color`   | a scene colour        | The bar's own background, `0xRRGGBBAA` as everywhere else. Only where the host paints the bar (see the table below). Elsewhere the bar is transparent and the scene shows behind it. |
| `hidden`  | `true` or `false`     | Hide the bar. The system shows it again for a moment when the user swipes from that edge.                                                                                            |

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

## What each target does

| Target             | `content`     | `color`                                       | `hidden`                                |
| ------------------ | ------------- | --------------------------------------------- | --------------------------------------- |
| Android phone      | both bars     | both bars, below Android 15 only              | both bars                               |
| Web                | not available | `statusBar.color` as the page's `theme-color` | not available                           |
| iOS                | status bar    | drawn by the scene                            | status bar and home indicator auto-hide |
| TVs, desktop, Roku | no bars       | no bars                                       | no bars                                 |

On Android a bar the app has not styled follows the system: dark glyphs in light mode, light glyphs in dark mode. A `content` the app applied stays when the user switches between the two.

From Android 15 an app is drawn edge to edge and both bars are transparent: draw the colour you want behind a bar in the scene. Where the bars are, per edge, is in `useViewport().insets.systemBars`.

A generated phone app with a fixed theme uses light glyphs for a dark theme and dark glyphs for a light theme. A screen can override either bar with `applySystemBarStyle`. The default system theme follows the device.

### iOS

On iPhone, `statusBar.content` selects the glyph colour and `statusBar.hidden` controls visibility. `navigationBar.hidden` asks UIKit to auto-hide the home indicator. UIKit chooses its colour and can reveal it during interaction. Draw bar backgrounds in the scene.

## Where the bars are: insets

A phone app is drawn edge to edge: the scene covers the whole window, behind the status bar, the navigation bar and the camera cutout. `useViewport().insets` (the `viewport()` signal) says how much of each edge they take, in the scene's units. It is the one place to ask.

| Inset           | What it is                                                                             |
| --------------- | -------------------------------------------------------------------------------------- |
| `safeArea`      | Keep content inside this. The bars and the cutout together, per edge.                  |
| `systemBars`    | The status and navigation bars alone.                                                  |
| `displayCutout` | The camera housing alone.                                                              |
| `ime`           | The software keyboard, measured from the bottom of the window. Zero when it is closed. |

Each has `top`, `right`, `bottom` and `left`, and each is reactive.

```tsx
import { useViewport } from '@solid-multiplatform/platform/app';

function Header() {
  const viewport = useViewport();
  // The colour runs behind the status bar; the title starts below it.
  return (
    <view
      width={viewport().width}
      height={viewport().insets.safeArea.top + 56}
      color={0x101826ff}
    >
      <text y={viewport().insets.safeArea.top + 12} x={16}>
        Library
      </text>
    </view>
  );
}
```

`<SafeArea>` and `<Screen>` apply `safeArea` for you; reach for the numbers when a surface should run behind a bar and only its content should clear it.

Three things to know:

- **The edges move.** In landscape the cutout is on the left or the right, depending on which way the phone was turned. With three-button navigation the navigation bar moves to the other side; with gesture navigation it stays at the bottom. Never assume the top and bottom are the only insets.
- **The keyboard includes the navigation bar it covers.** `ime.bottom` is measured from the bottom of the window. The room to keep clear at the bottom is `Math.max(safeArea.bottom, ime.bottom)`, not their sum. `<Screen>` does this.
- **The window does not shrink for the keyboard.** `viewport().height` stays the window's height while the keyboard is open; only `ime` changes.

| Target        | `safeArea`                                               | `systemBars`, `displayCutout`                 | `ime`                 |
| ------------- | -------------------------------------------------------- | --------------------------------------------- | --------------------- |
| Android phone | bars and cutout, every Android version the host supports | each on its own                               | the keyboard          |
| iOS           | UIKit's safe area                                        | derived from the safe area and the status bar | the keyboard          |
| Web           | `env(safe-area-inset-*)`                                 | not separated: zero                           | from `visualViewport` |
| Desktop       | the scene's own title bar, at the top                    | the same, at the top                          | none                  |

Which of these is tested where is in the [feature matrix](/features.md).
