/**
 * Only glyphs the atlases have (design I9, test-apps-v04): a character
 * outside the shipped Roboto MSDF atlases draws as the fallback glyph on the
 * WebGL and Canvas targets, so the app's own text and all the text the
 * catalogue generates must come from them. Read from the atlases the app
 * ships, not from a list kept here.
 */
import * as v from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CATALOG_SIZE,
  GENRES,
  PEOPLE_SIZE,
  bundledCatalog,
  personAt,
  titleAt,
} from '../../src/data/catalog';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The characters both weights' atlases have. */
function atlasGlyphs(): Set<string> {
  const sets = ['Roboto-Regular', 'Roboto-Bold'].map((name) => {
    const atlas = JSON.parse(
      readFileSync(join(app, 'assets/fonts', name + '.msdf.json'), 'utf8'),
    ) as { chars: { id: number }[] };
    return new Set(atlas.chars.map((char) => String.fromCodePoint(char.id)));
  });
  return new Set([...sets[0]!].filter((char) => sets[1]!.has(char)));
}

const glyphs = atlasGlyphs();

/** The characters of `text` the atlases lack. */
const missing = (text: string) =>
  [...new Set(text)].filter(
    (char) => !glyphs.has(char) && !/[\n\r\t]/.test(char),
  );

v.test('the atlases hold printable ASCII and the typographic quotes', () => {
  for (let code = 0x20; code < 0x7f; code++)
    v.expect(
      glyphs.has(String.fromCharCode(code)),
      String.fromCharCode(code),
    ).toBe(true);
  for (const char of ['\u2019', '\u201c', '\u201d'])
    v.expect(glyphs.has(char)).toBe(true);
});

v.test('every string of the app’s source is drawable', () => {
  const src = join(app, 'src');
  const found: string[] = [];
  for (const name of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(name)) continue;
    const lack = missing(readFileSync(join(src, name), 'utf8'));
    if (lack.length > 0) found.push(name + ': ' + lack.join(' '));
  }
  v.expect(found).toEqual([]);
});

v.test(
  'every generated title, episode, person, genre and rail is drawable',
  async () => {
    const found = new Set<string>();
    const check = (where: string, text: string) => {
      for (const char of missing(text))
        found.add(where + ': ' + JSON.stringify(char));
    };
    for (let i = 0; i < CATALOG_SIZE; i++) {
      const title = titleAt(1, i);
      check(title.id, title.name);
      check(title.id, title.synopsis);
      check(title.id, title.rating);
      for (const season of title.seasons ?? [])
        for (const episode of season.episodes) check(episode.id, episode.name);
    }
    for (let i = 0; i < PEOPLE_SIZE; i++) {
      const person = personAt(1, i);
      check(person.id, person.name);
    }
    for (const genre of GENRES) check(genre.id, genre.name);
    for (const rail of await bundledCatalog(1).home())
      check(rail.id, rail.title);
    v.expect([...found]).toEqual([]);
  },
);
