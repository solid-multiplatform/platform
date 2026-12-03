# System bars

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

### iOS

On iPhone, `statusBar.content` selects the glyph colour and `statusBar.hidden` controls visibility. `navigationBar.hidden` asks UIKit to auto-hide the home indicator. UIKit chooses its colour and can reveal it during interaction. Draw bar backgrounds in the scene.
