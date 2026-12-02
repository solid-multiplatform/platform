# Icons

`IconImage` draws a small raster icon by name. The framework ships five, and an
app adds its own.

```tsx
import {
  ChevronIcon,
  CloseIcon,
  IconImage,
} from '@solid-multiplatform/platform/primitives';

<CloseIcon size={18} color={theme.colors.text} />
<ChevronIcon size={16} color={theme.colors.text} direction="right" />
<IconImage name="check" size={24} color={theme.colors.primary} />
<IconImage name="library" size={24} color={theme.colors.text} />
```

- `name`: `check`, `chevron-down`, `chevron-left`, `chevron-right` or `close`
  from the framework, or the file name of one of the app's own icons.
- `size`: width and height in scene units.
- `color`: the artwork is white and the node's colour tints it, so one file
  serves every theme. Defaults to white.
- `x`, `y`: position, when the parent is not a flex container.

`CloseIcon` and `ChevronIcon` are `IconImage` with the name filled in.
`ChevronIcon` points `down` unless `direction` says `left` or `right`.

## Why PNG

A PNG goes through the image path every backend has. The `Icon` and `Svg`
primitives draw an SVG through the host's image decoder, which a browser and
the desktop have and the other targets do not. Use `IconImage` for an icon
that has to appear on every target.

What has been checked: both browser backends (WebGL and Canvas 2D) load an
icon and tint it, in `packages/platform/tests/webgl/icons.test.tsx`; the files
are in the built output of the web, browser TV and Roku targets
(`tests/cli/projects-smoke.sh`), and staged for every target
(`tests/cli/unit/icons.test.mjs`). An icon has not been looked at on an
Android, Apple, Roku or desktop device.

The sources are SVG, in `packages/platform/assets/icons`, and
`node packages/platform/scripts/icons.mjs` rasterises them to 96 by 96 PNGs in
`assets/icons/png` (it needs `rsvg-convert` or `resvg`). The PNGs are committed,
so a build needs neither tool.

## An app's own icons

Put 96 by 96 PNGs, white on transparent, in the project's `assets/icons/png`:

```
my-app/
  assets/
    icons/
      library.svg        the source, if you keep one
      png/
        library.png      <IconImage name="library" />
```

`rsvg-convert -w 96 -h 96 -o assets/icons/png/library.png assets/icons/library.svg`
makes one from an SVG.

A build stages the framework's set and the app's together. A file with the
name of a framework icon replaces that icon for the app; every other file is
added.

## Where a build puts them

`solid-platform build` copies the icons beside the fonts of each target and
tells the app where they are, in the `icons` setting of the entry it
generates:

| Target                           | Staged in `targets/<target>/` | The scene loads from |
| -------------------------------- | ----------------------------- | -------------------- |
| `web`, `tizen`, `webos`, `vizio` | `public/icons`                | `./icons`            |
| `ps4`                            | `public/icons`                | `./icons`            |
| `desktop`                        | `work/icons`                  | `./icons`            |
| `roku`                           | `work/assets/icons`           | `pkg:/icons`         |
| `android`, `android-tv`          | `work/icons`                  | `file:///app/icons`  |
| `ios`, `apple-tv`                | `work/icons`                  | `file:///app/icons`  |

An app that starts itself with `startApp` instead of a generated entry serves
the PNGs at `./icons`, or passes `icons` in the settings it gives `appEntry`.
An app written before the component API (one that exports `mount`) has no
settings object, so its scene always looks in `./icons`.

An app scaffolded before the icons existed needs no change to its targets:
the build stages the files, and on the NativeScript targets the copy into the
bundle is done by `chainSolidTV`, which every target's `webpack.config.js`
already calls. Update the package and build.
