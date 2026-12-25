# Bench fonts

`Roboto-Regular.msdf.{json,png}` and `Roboto-Bold.msdf.{json,png}` are MSDF
atlases of **Roboto** (Christian Robertson, Google). The benchmark app loads
them as the families `Roboto` and `Roboto700` (`bench/src/main.tsx`), and the
gallery copies them for every target but Roku.

## Charset

- Printable ASCII and `’ “ ”`: multi-channel glyphs, the same as
  solid-demo-app's `public/fonts` (msdf-bmfont-xml, size 42, distance range
  4), with their kerning pairs.
- Latin-1 Supplement, Latin Extended-A (U+00A0 to U+017F), general
  punctuation (U+2010 to U+2027, U+2030 to U+203A: dashes, quotes, `•`, `…`,
  `‰`, `‹ ›`), `€` and `™`: single-channel SDF glyphs added by
  `scripts/sdf-atlas.mjs` from `tests/roku-device/fonts/Roboto-Regular.ttf`
  and `Roboto-Bold.ttf`. They draw with the same shader and distance range.
  They have no kerning pairs. Roboto has no glyph for the rest of the
  script's charset: U+2012, U+2016, U+201F, U+2023, U+2024, U+2031,
  U+2034 to U+2038, the arrows U+2190 to U+2193, `✓` and `✕`.

The atlases are 512 by 681 (Regular) and 512 by 704 (Bold) pixels, one page
each. The ASCII glyphs and their pixels are unchanged by the additions.

The Bold TTF is Roboto 3.015, a later version than the one the ASCII glyphs
were made from: its advances differ from theirs by up to 0.27 px at size 42.
The added glyphs follow 3.015.

## Regenerating

The script adds the charset's missing glyphs and keeps everything else; run
it again after changing its charset (`--charset`). It needs the renderer's
build and Playwright's Chromium.

```sh
corepack pnpm build
node packages/platform/scripts/sdf-atlas.mjs \
  --font packages/platform/tests/roku-device/fonts/Roboto-Regular.ttf \
  --atlas packages/platform/bench/public/fonts/Roboto-Regular.msdf.json
node packages/platform/scripts/sdf-atlas.mjs \
  --font packages/platform/tests/roku-device/fonts/Roboto-Bold.ttf \
  --atlas packages/platform/bench/public/fonts/Roboto-Bold.msdf.json
```

`--verify` regenerates `A g . ,` and prints how far their metrics are from the
atlas's (at most 1 px for these fonts). `packages/renderer/tests/atlas-coverage.test.mjs`
checks the charset and that the earlier glyphs are byte-identical.

## License

Roboto: Copyright 2011 Google Inc. Licensed under the Apache License, Version
2.0 (https://www.apache.org/licenses/LICENSE-2.0). Source:
https://github.com/googlefonts/roboto and
https://fonts.google.com/specimen/Roboto.

The glyphs added to the Bold atlas come from Roboto 3.015, Copyright 2011 The
Roboto Project Authors, licensed under the SIL Open Font License, Version 1.1
(`tests/roku-device/fonts/Roboto-Bold-OFL.txt`).
