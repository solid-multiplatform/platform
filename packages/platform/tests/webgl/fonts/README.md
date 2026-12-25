# Test fonts

`Lato-Regular.msdf.{json,png}` is an MSDF atlas of **Lato** (Łukasz Dziedzic).
The WebGL tests load it as `Lato` and `LatoLate` (`tests/webgl/setup.ts`), and
`solid-platform init` copies it into every new app (`cli/init.mjs`).

## Charset

- Printable ASCII, `’ “ ” – • …` and 22 Latin-1 characters (Portuguese and
  Spanish letters, `¡ º`, the soft hyphen): multi-channel glyphs, the same as
  solid-demo-app's `public/fonts` (msdf-bmfont-xml, size 42, distance range
  4), with their kerning pairs.
- The rest of Latin-1 Supplement and Latin Extended-A (U+00A0 to U+017F),
  general punctuation (U+2010 to U+2027, U+2030 to U+203A), `€` and `™`, as
  far as the font has them: single-channel SDF glyphs added by
  `scripts/sdf-atlas.mjs` from `cli/templates/roku/fonts/Lato-Regular.ttf`.
  They draw with the same shader and distance range. They have no kerning
  pairs.

That TTF is Lato 1.104, "Western+Polish": it has Latin-1 and the Polish
letters but 130 of the charset's code points it lacks, so the atlas lacks
them too. Among them are most of Latin Extended-A (Czech `č ě ř ů`, Turkish
`ğ ş İ`, Romanian `ă ţ`, Hungarian `ő ű`, Latvian and Lithuanian letters),
the hyphens U+2010 and U+2011, `′ ″`, the arrows U+2190 to U+2193, `✓` and
`✕`. Lato 2 has them: replacing the TTF and running the script again adds
them.

The atlas is 512 by 449 pixels, one page. The earlier glyphs and their pixels
are unchanged by the additions.

## Regenerating

The script adds the charset's missing glyphs and keeps everything else. It
needs the renderer's build and Playwright's Chromium.

```sh
corepack pnpm build
node packages/platform/scripts/sdf-atlas.mjs \
  --font packages/platform/cli/templates/roku/fonts/Lato-Regular.ttf \
  --atlas packages/platform/tests/webgl/fonts/Lato-Regular.msdf.json
```

`--verify` regenerates `A g . ,` and prints how far their metrics are from the
atlas's. `packages/renderer/tests/atlas-coverage.test.mjs` checks the charset
and that the earlier glyphs are byte-identical.

## License

Lato: Copyright (c) 2010-2015 by tyPoland Łukasz Dziedzic, with Reserved Font
Name "Lato". Licensed under the SIL Open Font License, Version 1.1
(https://openfontlicense.org). Source: https://www.latofonts.com and
https://fonts.google.com/specimen/Lato.
