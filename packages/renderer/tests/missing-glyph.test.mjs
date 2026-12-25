// A glyph the atlas lacks draws as the fallback, a space in production. A
// development build says so, once per font and code point, from the measure
// and layout loops (sdfFont.ts warnMissingGlyph); a production build does
// not warn and keeps no set. The flag is read when the renderer's modules
// load: this file sets `__DEV__` first, and runs the production half in a
// child process that does not.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

globalThis.__DEV__ = true;
const { parseSdfFont, measureText, measureRange } = await import(
  '../dist/webgl/src/core/text/sdfFont.js'
);
const { layoutText } = await import('../dist/webgl/src/core/text/TextLayout.js');

/** An atlas of three glyphs: the space, '?' and 'a'. */
const glyph = (id, width) => ({
  id,
  x: 0,
  y: 0,
  width,
  height: width,
  xoffset: 0,
  yoffset: 10,
  xadvance: 20,
});
const data = {
  pages: ['t.png'],
  chars: [glyph(32, 0), glyph(63, 16), glyph(97, 16)],
  kernings: [],
  info: { face: 't', size: 42 },
  common: { lineHeight: 50, base: 40, scaleW: 64, scaleH: 64 },
  distanceField: { fieldType: 'msdf', distanceRange: 4 },
  lightningMetrics: { ascender: 800, descender: -200, lineGap: 0, unitsPerEm: 1000 },
};

const props = (text) => ({
  text,
  fontSize: 42,
  fontStyle: 'normal',
  letterSpacing: 0,
  lineHeight: 0,
  maxWidth: 0,
  maxHeight: 0,
  maxLines: 0,
  textAlign: 'left',
  wordBreak: 'normal',
  overflowSuffix: '',
  rtl: false,
});

/** console.warn's messages while `run` runs. */
function warnings(run) {
  const seen = [];
  const warn = console.warn;
  console.warn = (message) => seen.push(String(message));
  try {
    run();
  } finally {
    console.warn = warn;
  }
  return seen;
}

test('a missing code point warns once per font, not once per layout', () => {
  const alpha = parseSdfFont('Alpha', data, undefined);
  const beta = parseSdfFont('Beta', data, undefined);
  const seen = warnings(() => {
    for (let i = 0; i < 5; i++) {
      for (const font of [alpha, beta]) {
        // The layout loop, the measuring loop and the one-character path.
        layoutText(props('a\u2014a'), font, 'optical');
        measureText('a\u2014', font, 0);
        measureRange('\u2014', 0, 1, font, 0);
      }
    }
  });
  assert.equal(seen.length, 2, seen.join('\n'));
  assert.match(seen[0], /^Font Alpha has no glyph for U\+2014 "\u2014"/);
  assert.match(seen[1], /^Font Beta has no glyph for U\+2014 "\u2014"/);
  // Each code point once: a second one is a second warning; an astral one
  // is named by its code point.
  const more = warnings(() => {
    for (let i = 0; i < 3; i++) {
      layoutText(props('\u00e9\u{1f600}\u2014'), alpha, 'optical');
    }
  });
  assert.equal(more.length, 2, more.join('\n'));
  assert.match(more[0], /U\+00E9 "\u00e9"/);
  assert.match(more[1], /U\+1F600 "\u{1f600}"/u);
});

test('a development build draws a missing glyph as ?', () => {
  const font = parseSdfFont('Gamma', data, undefined);
  warnings(() => {
    const layout = layoutText(props('a\u2014a'), font, 'optical');
    assert.equal(layout.glyphCount, 3);
  });
  // A glyph the atlas has never warns.
  assert.deepEqual(
    warnings(() => layoutText(props('a ?a'), font, 'optical')),
    [],
  );
});

test('a production build neither warns nor keeps a set', () => {
  const script = `
    const { parseSdfFont, measureText } = await import(${JSON.stringify(
      new URL('../dist/webgl/src/core/text/sdfFont.js', import.meta.url).href,
    )});
    const { layoutText } = await import(${JSON.stringify(
      new URL('../dist/webgl/src/core/text/TextLayout.js', import.meta.url).href,
    )});
    let warned = 0;
    console.warn = () => warned++;
    const data = ${JSON.stringify(data)};
    const font = parseSdfFont('Delta', data, undefined);
    const props = ${JSON.stringify(props('a\u2014a'))};
    const layout = layoutText(props, font, 'optical');
    measureText('\u2014', font, 0);
    process.stdout.write(JSON.stringify({ warned, missing: font.missing, glyphs: layout.glyphCount }));
  `;
  const out = JSON.parse(
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
    }),
  );
  // The fallback is a space: no quad for it.
  assert.deepEqual(out, { warned: 0, missing: null, glyphs: 2 });
});
