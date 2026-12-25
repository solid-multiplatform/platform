# Theming

A `style` object is applied once, when the element is created. It is meant to
be shared between instances, so you do not swap it to change theme. There are
three ways to theme instead.

## Design tokens with `ThemeProvider`

`@solid-multiplatform/platform/theme` has a `Theme` type with colors, spacing,
radii, type sizes and control sizes. `useThemeAccessor()` returns the current
one as an accessor: call it where the component is created, and read `theme()`
in JSX. Timings are motion tokens, not theme values: see
[Transitions](/essentials/transitions.md#motion-tokens).

```tsx
import {
  ThemeProvider,
  useThemeAccessor,
} from '@solid-multiplatform/platform/theme';

function Title(props: { text: string }) {
  const theme = useThemeAccessor();
  return (
    <text
      x={theme().spacing(6)}
      y={theme().spacing(4)}
      fontSize={theme().typography.title}
      color={theme().colors.text}
    >
      {props.text}
    </text>
  );
}

function App() {
  return (
    <ThemeProvider>
      <Title text="Home" />
    </ThemeProvider>
  );
}
```

- Without a `theme` prop, `ThemeProvider` follows the host's color scheme and
  high-contrast preference. The built-in themes are `lightTheme`, `darkTheme`,
  `highContrastLightTheme` and `highContrastDarkTheme`. A provider inside
  another one, without a `theme`, keeps the outer one's.
- Pass `theme` (a `Theme` or an accessor of one) to use your own.
- `useColorScheme()` returns `'light'` or `'dark'`. `setColorScheme(scheme)`
  sets it.
- `useTheme()` returns the theme as a value, for a read in JSX or a memo. A
  value kept in a variable does not change with the theme.
- Both work without a provider and return the platform default.

A prop that reads `theme()` in JSX updates when the theme changes: a new
theme, the color scheme, the UI family or the text scale. A `style` does not
(see above): the colors in it, `$focus` and the other states included, stay
those of the theme the element was created with. The framework's controls
follow the same rule.

## Sizes per UI family

The type and control sizes depend on who the interface is for.
`useUiFamily()` returns the family the theme is sized for:

| Family    | Chosen when                                                                 |
| --------- | --------------------------------------------------------------------------- |
| `tv`      | the host has a remote (Roku, Android TV, tvOS, browser TVs), and on the PS4 |
| `phone`   | iOS or Android, and the window's short side is under 600                    |
| `tablet`  | iOS or Android, and the window's short side is 600 or more                  |
| `desktop` | anything else: desktop windows and the web                                  |

| Sizes                   | iOS | Android | Desktop | TV  |
| ----------------------- | --- | ------- | ------- | --- |
| `typography.body`       | 17  | 16      | 14      | 29  |
| `typography.label`      | 15  | 14      | 12      | 25  |
| `typography.title`      | 22  | 22      | 20      | 38  |
| `typography.headline`   | 34  | 28      | 28      | 57  |
| `metrics.minTarget`     | 44  | 48      | 0       | 0   |
| `metrics.controlHeight` | 44  | 48      | 32      | 72  |
| `metrics.menuWidth`     | 250 | 280     | 280     | 420 |
| `metrics.focusRing`     | 2   | 2       | 2       | 4   |
| `metrics.gutter`        | 16  | 16      | 24      | 80  |

A tablet has the sizes of its platform's phone, with a gutter of 24. The TV
sizes are for a 1920x1080 design: give the app that `designSize` and a
`Screen` scales them to the screen. `metrics.rowHeight` (a menu or list row)
is the same as `controlHeight`, and `metrics.dialogWidth` is an alert's width.

- Every type size is multiplied by the OS text scale, and the control sizes
  grow with the type. `ThemeProvider` resolves the theme again when the scale
  or the family changes.
- `<ThemeProvider family="tv">` sizes a part of the scene for another family.
- A theme's own type sizes (`defineTheme({ typography: { title: 40 } })`)
  replace the family's, and are scaled the same way.
- A surface a `Portal` draws (`Modal`, `Menu`, `Toast`, `Tooltip`) is outside
  the `Screen`'s design scale. Inside it, the theme's sizes are in window
  units, so an overlay is as large as the screen it covers.
  `useThemeAccessor('window')` gives the same sizes to a component drawn at
  the window's origin without a portal.

`useUiFamily()` and `useBreakpoint()` are the two layout classes. The family
says how the interface is used, from the device and its input; the breakpoint
says how wide the window is. A phone in landscape is still a `phone`, and a
narrow desktop window is still `desktop`. Both are reactive when read in JSX:

```tsx
import {
  Show,
  Text,
  useBreakpoint,
  useUiFamily,
} from '@solid-multiplatform/platform/app';

function Library() {
  return (
    <>
      <Show when={useBreakpoint() === 'expanded'}>
        <Sidebar />
      </Show>
      <Text muted>
        {useUiFamily() === 'tv' ? 'Press OK to play' : 'Choose a title to play'}
      </Text>
    </>
  );
}
```

## Spreading props

Pick a set of props and spread it.

```tsx
const dark = { color: 0x000000ff };
const light = { color: 0xffffffff };

<view width={400} height={200} {...(props.mode === 'dark' ? dark : light)} />;
```

## States

Put each theme in a state and switch the state. See
[States](/essentials/states.md).

```tsx
import type { NodeStyles } from '@solid-multiplatform/platform';

const panel: NodeStyles = {
  width: 400,
  height: 200,
  color: 0xffffffff,
  $dark: { color: 0x000000ff },
};

<view style={panel} states={{ $dark: props.mode === 'dark' }} />;
```
