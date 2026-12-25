# Text

All text goes in a `<text>` element.

```tsx
<text>Hello there</text>
```

A `<text>` takes the usual node props (`x`, `y`, `color`, `alpha`, states,
transitions) and the text props below.

## Text props

- `fontFamily`: the name you loaded the font under.
- `fontSize`: size in pixels.
- `fontWeight`: a number or a name. It is appended to the family name:
  `fontFamily="Roboto"` with `fontWeight={700}` uses the font you loaded as
  `Roboto700`. `Config.fontWeightAlias` maps names to that suffix: `bold` is
  `700`, `regular` adds nothing.
- `fontStyle`, `fontStretch`: accepted. An SDF font has no style axis, so the
  WebGL backend ignores `fontStyle`.
- `lineHeight`: a multiplier of the font's line height when 3 or less,
  otherwise pixels.
- `letterSpacing`: extra space between letters in pixels. Default `0`.
- `textAlign`: `'left'`, `'center'` or `'right'`. Centering and right
  alignment need a width to align in, so set `contain`.
- `verticalAlign`: `'top'`, `'middle'` or `'bottom'`.
- `contain`: `'none'` (default), `'width'` or `'both'`. It decides whether
  `maxWidth` and `maxHeight` bound the text.
- `maxWidth`, `maxHeight`: the bounds. With `contain` set and no `maxWidth`, the
  node's `width` is used, then the parent's remaining width.
- `maxLines`: the most lines to draw.
- `overflowSuffix`: appended when text is cut. Default `'...'`.
- `wordBreak`: how long words wrap. Default `'break-word'`.

```tsx
<text
  width={600}
  contain="width"
  maxLines={2}
  fontSize={32}
  lineHeight={40}
  textAlign="center"
>
  A long title that wraps onto a second line and is then cut off
</text>
```

Inside a flex container a `<text>` reports its size once it has loaded, and the
container lays out again.

## Keeping text inside its box

A `<text>` never paints outside the box its parent reserves for it. When it has
been measured and turns out wider or taller than the room left — the parent's
width or height, less the text's `x`/`y`, the parent's padding and the text's
margins — it is bounded to that room: it wraps (a long word is broken), and
when the remaining height has room for fewer lines the rest is cut with
`overflowSuffix`. Text that fits keeps no bound, and text the app bounds with
`contain` or `maxWidth` keeps the app's box instead. A glyph that overhangs its
advance by more than a pixel is clipped to the text's box.

This is what CSS, React Native, Flutter, Android and Roku do: content is
wrapped or cut at the container's edge, never silently painted past it.

## Selecting and copying text

Make text selectable with `selectable`. The app writes no selection code:

```tsx
<Text
  selectable
  width={600}
  contain="width"
  onSelectionChange={(text) => console.log(text)}
>
  Drag across this paragraph, or use Shift+Arrow and Ctrl/Cmd+C.
</Text>
```

- Dragging selects from the point the pointer went down at to the current
  point. A drag that leaves the box extends to the nearest end; releasing
  keeps the selection; a click without a drag clears it. A double click
  selects a word, and a double-click drag extends by words.
- On a host with keys, `Shift+Arrow` extends by character,
  `Shift+Ctrl`/`Shift+Cmd+Arrow` by word, `Ctrl`/`Cmd+C` copies, and `Escape`
  clears.
- The highlight is drawn in the scene behind the glyphs, one quad per line
  segment, in the theme's `colors.selection`. It follows wrapped and
  truncated lines and `letterSpacing` because the geometry comes from the
  backend that laid the glyphs out. Nothing runs while the scene is idle.
- Copy goes through the `clipboard` service (`writeClipboard`), never a
  browser API directly. A host without one logs a warning and copies
  nothing.
- `onSelectionChange(text | null)` reports the selected string, and
  `selectionColor` overrides the theme token. `<SelectableText>` is the same
  component without the `selectable` flag.

A target with no pointer cannot select: on Roku and a TV remote this is a
no-op, and the Roku backend does not draw the highlight yet. Selection is
shipped for WebGL hosts (web, desktop, PS4) once its tests pass there.

## Defaults for all text

`Config.fontSettings` holds the defaults for every `<text>`. Set it once at
start-up, before anything renders. The built-in default is
`{ fontFamily: 'Ubuntu', fontSize: 100 }`, so you will want your own.

```ts
import { Config } from '@solid-multiplatform/platform';

Config.fontSettings = {
  fontFamily: 'Lato',
  fontSize: 32,
  color: 0xffffffff,
};
```

## Loading fonts

The WebGL backend draws SDF text. A font is an atlas image plus a JSON file of
glyph data. Convert a `.ttf` with an MSDF generator and ship both files with
your app. An app made by `solid-platform init` has `Lato` in `assets/fonts`.

With `startApp`, pass the fonts in the options:

```tsx
import { startApp } from '@solid-multiplatform/platform/host';
import { webHost } from '@solid-multiplatform/platform/host/web';

startApp(webHost(), App, {
  fonts: [
    {
      type: 'msdf',
      fontFamily: 'Lato',
      atlasUrl: './fonts/Lato-Regular.msdf.png',
      atlasDataUrl: './fonts/Lato-Regular.msdf.json',
    },
  ],
});
```

Without `startApp`, call `loadFonts` yourself:

```ts
import { createRenderer, loadFonts } from '@solid-multiplatform/platform';

const fonts = loadFonts([
  {
    type: 'msdf',
    fontFamily: 'Lato',
    atlasUrl: './fonts/Lato-Regular.msdf.png',
    atlasDataUrl: './fonts/Lato-Regular.msdf.json',
  },
]);
const { render } = createRenderer();
void fonts.catch((error) => console.error('Font load failed', error));
```

Call `loadFonts` before `createRenderer` so the download overlaps renderer
start-up. Its promise settles only after the renderer exists, so do not `await`
it first.

Then use the family name:

```tsx
<text fontFamily="Lato">Set in Lato</text>
```

The DOM backend used by unit tests takes web fonts instead:
`{ fontFamily, fontUrl }`.

## Characters a font lacks

An atlas holds the characters it was made with. In a browser and on browser TVs
the WebGL backend draws any other character with a system font, so a Japanese or
Russian title needs no atlas of its own:

- The character is drawn once, in the renderer's `fallbackFontFamily` (a CSS
  font list, `'sans-serif'` by default) and the weight of the font it stands in
  for. It then scales, clips and takes `color` like any other glyph.
- A frame draws a few new characters at most (16, or about 3 ms). A text with
  more has its size and its lines at once, and the characters still to come
  appear over the next frames. Nothing runs once they are drawn.
- A font in the list that the page loads itself must be loaded before the text
  is laid out.
- Characters are drawn one by one, left to right. Arabic letters are not joined,
  Hebrew and Arabic are not reordered, and scripts whose letters combine, such
  as Devanagari, are not shaped.
- Colour emoji are blank and keep their room. A development build warns once for
  each character it cannot draw.

```tsx
startApp(webHost(), App, {
  renderer: { fallbackFontFamily: "'Noto Sans JP', sans-serif" },
});
```

`renderer.capabilities.textFallback` says whether the backend does this. It is
false on Android, iOS, tvOS and desktop, where such a character is blank, and on
Roku, where text is drawn with the app's own font files. Put the characters
those targets need in the atlas or the font file.

## Rich text with measured wrapping

Use `RichText` when one paragraph needs several fonts or colours. Give it a width in scene units. The component measures the spans, wraps them together, then draws the resulting runs. The container defaults to the measured height. Set `maxLines` and `ellipsis` for a compact preview, or use `onLayout` to place another control below the result.

```tsx
import { RichText } from '@solid-multiplatform/platform/primitives';

<RichText
  width={320}
  fontSize={22}
  maxLines={2}
  ellipsis
  spans={[
    { text: 'Now playing ', color: 0xb3b9c4ff },
    { text: 'Northern Lights', color: 0xffffffff },
  ]}
/>;
```

A span can specify `fontFamily`, `fontSize` or `letterSpacing`. Load each chosen font in the app's font settings. For tests, `measure` accepts a deterministic text measurer. Use `onRunPress` for an action associated with an individual run. [Text and font settings](/app-api.md#text)
