/**
 * The catalogue and its art (design 8): titles are a pure function of the
 * seed and the index; the art URL is the smallest staged width that covers
 * the box at this screen's density; the committed media is what the
 * manifest says, in the app's table, within budget and with every key
 * colour at 3:1 on both themes.
 */
import * as v from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ART_KINDS,
  artPath,
  artSpecs,
  artUrl,
  contrast,
  densityOf,
  pickWidth,
  relativeLuminance,
} from '../../src/data/art';
import {
  CATALOG_SIZE,
  LONG_NAME_AT,
  LONG_NAME_EVERY,
  LONG_NAME_LENGTH,
  bundledCatalog,
  personAt,
  titleAt,
  titleIndex,
} from '../../src/data/catalog';
// @ts-expect-error: the generator is plain JavaScript, a dev tool
import * as generator from '../../tools/generate-media.mjs';

const media = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../assets/media',
);
const { BUDGET_BYTES, checkMedia, imageSize } = generator as {
  BUDGET_BYTES: number;
  checkMedia(dir: string): { files: number; bytes: number; problems: string[] };
  imageSize(bytes: Buffer): { format: string; width: number; height: number };
};

v.describe('catalogue', () => {
  v.test('titles for seed 1 are what they were', () => {
    v.expect(titleAt(1, 0)).toMatchObject({
      id: 't0000',
      kind: 'series',
      name: 'Night Ferry',
      year: 1973,
      rating: 'PG',
      genres: ['thriller'],
      art: { poster: 'poster-23', backdrop: 'backdrop-04', logo: 'logo-00' },
      synopsis:
        'A young lighthouse keeper returns after twenty years away in Odessa. The tide waits for no one.',
      cast: ['p0063', 'p0181', 'p0027', 'p0005'],
    });
    v.expect(titleAt(1, 42)).toMatchObject({
      id: 't0042',
      kind: 'movie',
      name: 'The Second Telegram',
      year: 2026,
      minutes: 116,
      genres: ['documentary', 'comedy'],
      art: { poster: 'poster-00', backdrop: 'backdrop-00' },
    });
    v.expect(titleAt(1, 777)).toMatchObject({
      name: 'A Lullaby in Montreal',
      year: 1961,
      rating: 'R',
      art: { poster: 'poster-12', backdrop: 'backdrop-09' },
    });
    v.expect(
      titleAt(1, 2399).seasons?.map((season) => season.episodes.length),
    ).toEqual([8, 10]);
    v.expect(personAt(1, 7)).toMatchObject({
      id: 'p0007',
      name: 'Bastian Eriksen',
      avatar: 'avatar-07',
    });
  });

  v.test('a title is pure: the same seed and index give the same title', () => {
    v.expect(titleAt(1, 1234)).toEqual(titleAt(1, 1234));
    v.expect(titleAt(2, 1234)).not.toEqual(titleAt(1, 1234));
    v.expect(() => titleAt(1, CATALOG_SIZE)).toThrow(RangeError);
    v.expect(titleIndex('t2399')).toBe(2399);
    v.expect(titleIndex('t2400')).toBeUndefined();
    v.expect(titleIndex('x0001')).toBeUndefined();
  });

  v.test('every title has its poster’s palette and art from the pool', () => {
    const ids = new Set(artSpecs().map((spec) => spec.id));
    const byId = new Map(artSpecs().map((spec) => [spec.id, spec]));
    for (let i = 0; i < CATALOG_SIZE; i++) {
      const title = titleAt(1, i);
      v.expect(ids.has(title.art.poster), title.id).toBe(true);
      v.expect(ids.has(title.art.backdrop), title.id).toBe(true);
      if (title.art.logo !== undefined)
        v.expect(ids.has(title.art.logo), title.id).toBe(true);
      v.expect(title.key).toBe(byId.get(title.art.poster)!.key);
    }
  });

  v.test('long names are exactly 120 characters at their fixed indices', () => {
    for (let i = LONG_NAME_AT; i < CATALOG_SIZE; i += LONG_NAME_EVERY) {
      const name = titleAt(1, i).name;
      v.expect(name.length, name).toBe(LONG_NAME_LENGTH);
      v.expect(name).toMatch(/[A-Za-z]$/);
    }
  });

  v.test(
    'the service answers in a microtask, pages, sorts and searches',
    async () => {
      const catalog = bundledCatalog(1);
      const rails = await catalog.home();
      v.expect(rails).toHaveLength(12);
      v.expect(rails.map((rail) => rail.id)).toContain('flaky');
      const top = await catalog.rail('top10', { offset: 0, limit: 20 });
      v.expect(top.total).toBe(10);
      v.expect(top.items.map((t) => t.id).slice(0, 3)).toEqual([
        't0000',
        't0001',
        't0002',
      ]);
      const az = await catalog.browse({ sort: 'az' }, { offset: 0, limit: 50 });
      v.expect(az.total).toBe(CATALOG_SIZE);
      const names = az.items.map((t) => t.name);
      v.expect(names).toEqual([...names].sort());
      const noir = await catalog.browse(
        { genre: 'noir', sort: 'year' },
        { offset: 10, limit: 10 },
      );
      v.expect(noir.offset).toBe(10);
      for (const title of noir.items) v.expect(title.genres).toContain('noir');
      const found = await catalog.search('night');
      v.expect(found[0]!.name).toBe('Night Ferry');
      for (const title of found)
        v.expect(title.name.toLowerCase()).toContain('night');
      v.expect(await catalog.search('  ')).toEqual([]);
    },
  );

  v.test(
    'the flaky rail fails its first load of the session only',
    async () => {
      const catalog = bundledCatalog(1);
      await v
        .expect(catalog.rail('flaky', { offset: 0, limit: 5 }))
        .rejects.toThrow("This row didn't load. Try again");
      const second = await catalog.rail('flaky', { offset: 0, limit: 5 });
      v.expect(second.items).toHaveLength(5);
      // A new session fails once again.
      await v
        .expect(bundledCatalog(1).rail('flaky', { offset: 0, limit: 5 }))
        .rejects.toThrow();
    },
  );

  v.test('a cancelled request rejects with an AbortError', async () => {
    const controller = new AbortController();
    const request = bundledCatalog(1).title('t0001', controller.signal);
    controller.abort();
    await v.expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await v
      .expect(bundledCatalog(1).title('t9999'))
      .rejects.toMatchObject({ name: 'NotFoundError' });
  });
});

v.describe('art URLs', () => {
  const at = (density: number) => ({ base: './media', density });

  v.test(
    'the smallest staged width that covers the box, else the largest',
    () => {
      const widths = ART_KINDS.poster.widths;
      v.expect(pickWidth(widths, 150, 1)).toBe(160);
      v.expect(pickWidth(widths, 160, 1)).toBe(160);
      v.expect(pickWidth(widths, 161, 1)).toBe(320);
      v.expect(pickWidth(widths, 900, 1)).toBe(640);
    },
  );

  v.test('at scale 1, 2 and 3', () => {
    // A 150-unit poster on a 390-wide phone.
    const phone = (scale: number) =>
      densityOf({ width: 390, height: 844, framebufferWidth: 390 * scale });
    v.expect(phone(1)).toBe(1);
    v.expect(artUrl('poster-03', 150, at(phone(1)))).toBe(
      './media/art/poster-03-160.jpg',
    );
    v.expect(artUrl('poster-03', 150, at(phone(2)))).toBe(
      './media/art/poster-03-320.jpg',
    );
    v.expect(artUrl('poster-03', 150, at(phone(3)))).toBe(
      './media/art/poster-03-640.jpg',
    );
  });

  v.test('a 1280x720 framebuffer under a 1920 design stage', () => {
    const design = { width: 1920, height: 1080 };
    // A browser TV: the viewport is the framebuffer, Screen scales by 2/3.
    const browser = densityOf(
      { width: 1280, height: 720, framebufferWidth: 1280 },
      design,
    );
    // A fixed scene (Roku): 1920 units at 2/3 of a pixel each.
    const fixed = densityOf(
      { width: 1920, height: 1080, framebufferWidth: 1280 },
      { width: 1920, height: 1080 },
    );
    v.expect(browser).toBeCloseTo(2 / 3);
    v.expect(fixed).toBeCloseTo(2 / 3);
    // A 300-unit poster covers 200 pixels: the 320 file, not the 640.
    v.expect(artUrl('poster-00', 300, at(browser))).toBe(
      './media/art/poster-00-320.jpg',
    );
    // A full-width backdrop on the same TV: 1280 pixels.
    v.expect(
      artUrl('backdrop-02', 1920, { base: 'pkg:/media', density: fixed }),
    ).toBe('pkg:/media/art/backdrop-02-1280.jpg');
    // At 4K under the same stage: two pixels per unit.
    const uhd = densityOf(
      { width: 3840, height: 2160, framebufferWidth: 3840 },
      design,
    );
    v.expect(uhd).toBe(2);
    v.expect(artUrl('backdrop-02', 1920, at(uhd))).toBe(
      './media/art/backdrop-02-1920.jpg',
    );
  });

  v.test('an unknown id is an error, not a broken URL', () => {
    v.expect(() => artUrl('poster-99', 100, at(1))).toThrow(/poster-99/);
  });
});

v.describe('committed media', () => {
  const manifest = JSON.parse(
    readFileSync(join(media, 'art.json'), 'utf8'),
  ) as {
    v: number;
    art: Record<
      string,
      {
        kind: string;
        aspect: number;
        widths: number[];
        format: string;
        key: number;
        ink: number;
      }
    >;
  };

  v.test('the manifest is the app’s table', () => {
    v.expect(manifest.v).toBe(1);
    v.expect(Object.keys(manifest.art)).toEqual(artSpecs().map((s) => s.id));
    for (const spec of artSpecs())
      v.expect(manifest.art[spec.id], spec.id).toEqual({
        kind: spec.kind,
        aspect: spec.aspect,
        widths: spec.widths,
        format: spec.format,
        key: spec.key,
        ink: spec.ink,
      });
  });

  v.test('every file is there at its dimensions', () => {
    for (const spec of artSpecs())
      for (const width of spec.widths) {
        const size = imageSize(readFileSync(join(media, artPath(spec, width))));
        v.expect(size, artPath(spec, width)).toEqual({
          format: spec.format,
          width,
          height: Math.round(width / spec.aspect),
        });
      }
  });

  v.test('every key colour has 3:1 against both themes', () => {
    for (const [id, entry] of Object.entries(manifest.art)) {
      const lum = relativeLuminance(entry.key);
      v.expect(lum, id).toBeGreaterThanOrEqual(0.12);
      v.expect(lum, id).toBeLessThanOrEqual(0.25);
      v.expect(contrast(entry.key, 0x0b0d10ff), id).toBeGreaterThanOrEqual(3);
      v.expect(contrast(entry.key, 0xeef0f3ff), id).toBeGreaterThanOrEqual(3);
    }
  });

  v.test(
    'the generator’s own check passes and the folder is within 2.5 MiB',
    () => {
      const result = checkMedia(media);
      v.expect(result.problems).toEqual([]);
      v.expect(BUDGET_BYTES).toBe(2.5 * 1024 * 1024);
      v.expect(result.bytes).toBeLessThanOrEqual(BUDGET_BYTES);
    },
  );
});
