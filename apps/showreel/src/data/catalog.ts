/**
 * The catalogue (design 8.1): 2,400 films and series, each a pure function
 * of the seed and its index, so the bundle carries word lists instead of a
 * catalogue file and a stress wall can ask for any number of titles. Titles
 * share a pool of generated art (data/art.ts); their palette is their
 * poster's. The first twelve are the featured titles the pool has logos for.
 *
 * `bundledCatalog(seed)` serves it the way a network service would: every
 * call resolves in a microtask, takes an AbortSignal, and the `flaky` rail
 * rejects its first load of the session, so the app's retry path is real.
 */
import {
  FEATURED_TITLES,
  artId,
  artSpec,
  ART_KINDS,
  hash,
  random,
} from './art';
import {
  ADJECTIVES,
  EPISODE_WORDS,
  EVENTS,
  FIRST_NAMES,
  LAST_NAMES,
  NOUNS,
  PEOPLE,
  PLACES,
  TURNS,
} from './words';

export const CATALOG_SIZE = 2400;
export const PEOPLE_SIZE = 240;
/** Every title at these indices has a 120-character name. */
export const LONG_NAME_EVERY = 400;
export const LONG_NAME_AT = 123;
export const LONG_NAME_LENGTH = 120;

export type GenreId =
  | 'drama'
  | 'comedy'
  | 'noir'
  | 'scifi'
  | 'documentary'
  | 'animation'
  | 'thriller'
  | 'romance'
  | 'western'
  | 'musical';

export const GENRES: readonly { id: GenreId; name: string }[] = [
  { id: 'drama', name: 'Drama' },
  { id: 'comedy', name: 'Comedy' },
  { id: 'noir', name: 'Noir' },
  { id: 'scifi', name: 'Science fiction' },
  { id: 'documentary', name: 'Documentary' },
  { id: 'animation', name: 'Animation' },
  { id: 'thriller', name: 'Thriller' },
  { id: 'romance', name: 'Romance' },
  { id: 'western', name: 'Western' },
  { id: 'musical', name: 'Musical' },
];

export type Rating = 'G' | 'PG' | 'PG-13' | 'R';
const RATINGS: readonly Rating[] = ['G', 'PG', 'PG-13', 'R'];

export interface Episode {
  id: string;
  number: number;
  name: string;
  minutes: number;
}

export interface Season {
  number: number;
  episodes: Episode[];
}

export interface Title {
  /** 't' and the zero-padded index: `t0042`. */
  id: string;
  index: number;
  kind: 'movie' | 'series';
  name: string;
  year: number;
  /** A film's running time. */
  minutes?: number;
  rating: Rating;
  genres: GenreId[];
  /** 0-1: what the top 10 and the popular sort order by. */
  popularity: number;
  synopsis: string;
  /** Person ids. */
  cast: string[];
  /** Art ids of data/art.ts. */
  art: { poster: string; backdrop: string; logo?: string };
  /** The poster's palette, 0xRRGGBBAA. */
  key: number;
  ink: number;
  seasons?: Season[];
}

export interface Person {
  /** 'p' and the zero-padded index: `p0007`. */
  id: string;
  index: number;
  name: string;
  avatar: string;
  key: number;
}

const pick = <T>(list: readonly T[], next: () => number): T =>
  list[Math.floor(next() * list.length)]!;

const pad4 = (n: number) => String(n).padStart(4, '0');

export const titleId = (index: number): string => 't' + pad4(index);
export const personId = (index: number): string => 'p' + pad4(index);

/** The index of `t0042`, or undefined for anything that is not a title id. */
export function titleIndex(id: string): number | undefined {
  if (!/^t\d{4}$/.test(id)) return undefined;
  const index = Number(id.slice(1));
  return index < CATALOG_SIZE ? index : undefined;
}

export function personIndex(id: string): number | undefined {
  if (!/^p\d{4}$/.test(id)) return undefined;
  const index = Number(id.slice(1));
  return index < PEOPLE_SIZE ? index : undefined;
}

function nameFrom(next: () => number): string {
  const adjective = pick(ADJECTIVES, next);
  const noun = pick(NOUNS, next);
  const other = pick(NOUNS, next);
  const place = pick(PLACES, next);
  const first = pick(FIRST_NAMES, next);
  switch (Math.floor(next() * 8)) {
    case 0:
      return 'The ' + adjective + ' ' + noun;
    case 1:
      return noun + ' of ' + place;
    case 2:
      return adjective + ' ' + noun;
    case 3:
      return first + "'s " + noun;
    case 4:
      return 'A ' + noun + ' in ' + place;
    case 5:
      return noun === other ? 'The ' + noun : noun + ' and ' + other;
    case 6:
      return 'The Last ' + noun;
    default:
      return adjective + ' ' + noun + ' ' + first;
  }
}

/** A name exactly `LONG_NAME_LENGTH` characters long, ending in a letter. */
function longName(next: () => number): string {
  let text = 'The';
  while (text.length < LONG_NAME_LENGTH)
    text +=
      ' ' +
      pick(next() < 0.5 ? ADJECTIVES : NOUNS, next) +
      (next() < 0.2 ? ' of ' + pick(PLACES, next) : '');
  text = text.slice(0, LONG_NAME_LENGTH);
  return text.endsWith(' ') ? text.slice(0, -1) + 's' : text;
}

/**
 * The fields browsing, sorting and search need, drawn first from the
 * title's generator so `titleAt` and the browse index agree.
 */
interface Summary {
  index: number;
  kind: 'movie' | 'series';
  name: string;
  year: number;
  genres: GenreId[];
  popularity: number;
}

function summaryFrom(index: number, next: () => number): Summary {
  const kind = next() < 0.25 ? 'series' : 'movie';
  let name = nameFrom(next);
  if (index < FEATURED_TITLES.length) name = FEATURED_TITLES[index]!;
  else if (index % LONG_NAME_EVERY === LONG_NAME_AT) name = longName(next);
  // Skewed towards recent years, back to 1952.
  const year = 2026 - Math.floor(Math.pow(next(), 2.2) * 75);
  const genres: GenreId[] = [];
  const count = 1 + Math.floor(next() * 3);
  while (genres.length < count) {
    const genre = pick(GENRES, next).id;
    if (!genres.includes(genre)) genres.push(genre);
  }
  // The featured titles lead the popular order, in their own order.
  const popularity =
    index < FEATURED_TITLES.length
      ? 1 - index / 1000
      : Math.pow(next(), 3) * 0.95;
  return { index, kind, name, year, genres, popularity };
}

const generatorFor = (seed: number, index: number) =>
  random(hash('title:' + seed + ':' + index));

function summaryAt(seed: number, index: number): Summary {
  return summaryFrom(index, generatorFor(seed, index));
}

/** Title `index` of the catalogue for `seed`: pure, nothing cached. */
export function titleAt(seed: number, index: number): Title {
  if (!(index >= 0 && index < CATALOG_SIZE && Number.isInteger(index)))
    throw new RangeError('No title at ' + index);
  const next = generatorFor(seed, index);
  const summary = summaryFrom(index, next);
  const rating = pick(RATINGS, next);
  const synopsis =
    capitalise(pick(PEOPLE, next)) +
    ' ' +
    pick(EVENTS, next) +
    ' in ' +
    pick(PLACES, next) +
    '. ' +
    pick(TURNS, next);
  const cast: string[] = [];
  const castSize = 4 + Math.floor(next() * 3);
  while (cast.length < castSize) {
    const id = personId(Math.floor(next() * PEOPLE_SIZE));
    if (!cast.includes(id)) cast.push(id);
  }
  const poster = artId('poster', Math.floor(next() * ART_KINDS.poster.count));
  const backdrop = artId(
    'backdrop',
    Math.floor(next() * ART_KINDS.backdrop.count),
  );
  const palette = artSpec(poster)!;
  const title: Title = {
    id: titleId(index),
    index,
    kind: summary.kind,
    name: summary.name,
    year: summary.year,
    rating,
    genres: summary.genres,
    popularity: summary.popularity,
    synopsis,
    cast,
    art: {
      poster,
      backdrop,
      ...(index < ART_KINDS.logo.count && { logo: artId('logo', index) }),
    },
    key: palette.key,
    ink: palette.ink,
  };
  if (summary.kind === 'movie') title.minutes = 78 + Math.floor(next() * 90);
  else {
    const seasons: Season[] = [];
    const seasonCount = 1 + Math.floor(next() * 4);
    for (let s = 1; s <= seasonCount; s++) {
      const episodes: Episode[] = [];
      const episodeCount = 6 + Math.floor(next() * 5);
      for (let e = 1; e <= episodeCount; e++)
        episodes.push({
          id: title.id + '.s' + s + 'e' + e,
          number: e,
          name: pick(EPISODE_WORDS, next),
          minutes: 22 + Math.floor(next() * 37),
        });
      seasons.push({ number: s, episodes });
    }
    title.seasons = seasons;
  }
  return title;
}

const capitalise = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** Person `index` for `seed`: pure. */
export function personAt(seed: number, index: number): Person {
  if (!(index >= 0 && index < PEOPLE_SIZE && Number.isInteger(index)))
    throw new RangeError('No person at ' + index);
  const next = random(hash('person:' + seed + ':' + index));
  const avatar = artId('avatar', index % ART_KINDS.avatar.count);
  return {
    id: personId(index),
    index,
    name: pick(FIRST_NAMES, next) + ' ' + pick(LAST_NAMES, next),
    avatar,
    key: artSpec(avatar)!.key,
  };
}

export interface Rail {
  id: string;
  title: string;
  /** How the row shows its items: 16:9 with progress, ranked, faces, posters. */
  kind: 'continue' | 'top10' | 'people' | 'titles';
  /** How many items the rail has; a paged rail loads them as it scrolls. */
  total: number;
}

export interface Page<T> {
  items: T[];
  offset: number;
  total: number;
}

export interface PageRequest {
  offset: number;
  limit: number;
}

export type BrowseSort = 'popular' | 'az' | 'year';

export interface Catalog {
  readonly seed: number;
  /** The rails of Home, in order. */
  home(signal?: AbortSignal): Promise<Rail[]>;
  rail(
    id: string,
    page: PageRequest,
    signal?: AbortSignal,
  ): Promise<Page<Title>>;
  people(page: PageRequest, signal?: AbortSignal): Promise<Page<Person>>;
  title(id: string, signal?: AbortSignal): Promise<Title>;
  person(id: string, signal?: AbortSignal): Promise<Person>;
  browse(
    query: { genre?: GenreId; sort: BrowseSort },
    page: PageRequest,
    signal?: AbortSignal,
  ): Promise<Page<Title>>;
  /** Titles whose name contains `text`, names that start with it first. */
  search(text: string, signal?: AbortSignal): Promise<Title[]>;
}

/** Rail ids and what they hold. */
const GENRE_RAILS: readonly { id: string; title: string; genre: GenreId }[] = [
  { id: 'genre.noir', title: 'After dark', genre: 'noir' },
  { id: 'genre.comedy', title: 'Laugh lines', genre: 'comedy' },
  { id: 'genre.scifi', title: 'Far out', genre: 'scifi' },
  { id: 'genre.documentary', title: 'True stories', genre: 'documentary' },
  { id: 'genre.animation', title: 'Drawn and quartered', genre: 'animation' },
  { id: 'genre.romance', title: 'Hearts on sleeves', genre: 'romance' },
];
const CONTINUE_SIZE = 8;
const TOP_SIZE = 10;
const RAIL_SIZE = 40;
const PEOPLE_RAIL_SIZE = 24;

export class AbortError extends Error {
  override name = 'AbortError';
  constructor() {
    super('The request was cancelled');
  }
}

export class NotFoundError extends Error {
  override name = 'NotFoundError';
}

export function bundledCatalog(seed: number): Catalog {
  let summaries: Summary[] | undefined;
  const all = () =>
    (summaries ??= Array.from({ length: CATALOG_SIZE }, (_, i) =>
      summaryAt(seed, i),
    ));
  const sorted = new Map<string, number[]>();
  const order = (key: string, make: () => number[]) => {
    let found = sorted.get(key);
    if (found === undefined) sorted.set(key, (found = make()));
    return found;
  };
  const byPopularity = () =>
    order('popular', () =>
      all()
        .slice()
        .sort((a, b) => b.popularity - a.popularity || a.index - b.index)
        .map((s) => s.index),
    );
  const browseOrder = (genre: GenreId | undefined, sort: BrowseSort) =>
    order((genre ?? '*') + ':' + sort, () => {
      const list = all().filter(
        (s) => genre === undefined || s.genres.includes(genre),
      );
      if (sort === 'popular')
        list.sort((a, b) => b.popularity - a.popularity || a.index - b.index);
      else if (sort === 'az')
        list.sort((a, b) =>
          a.name < b.name ? -1 : a.name > b.name ? 1 : a.index - b.index,
        );
      else list.sort((a, b) => b.year - a.year || a.index - b.index);
      return list.map((s) => s.index);
    });
  const railOrder = (id: string): number[] | undefined => {
    if (id === 'continue')
      // Until the user store (app-u05): a fixed handful, as if half seen.
      return order('continue', () => {
        const next = random(hash('continue:' + seed));
        const picked: number[] = [];
        while (picked.length < CONTINUE_SIZE) {
          const index = Math.floor(next() * CATALOG_SIZE);
          if (!picked.includes(index)) picked.push(index);
        }
        return picked;
      });
    if (id === 'top10') return byPopularity().slice(0, TOP_SIZE);
    if (id === 'new') return browseOrder(undefined, 'year').slice(0, RAIL_SIZE);
    if (id === 'paged') return browseOrder(undefined, 'az');
    if (id === 'flaky')
      return byPopularity().slice(TOP_SIZE, TOP_SIZE + RAIL_SIZE);
    const genre = GENRE_RAILS.find((rail) => rail.id === id);
    return genre && browseOrder(genre.genre, 'popular').slice(0, RAIL_SIZE);
  };
  let flakyFailed = false;

  // Resolves in a microtask, as a cached network answer would; cancelled
  // requests reject with an AbortError.
  const answer = <T>(signal: AbortSignal | undefined, make: () => T) =>
    Promise.resolve().then(() => {
      if (signal?.aborted) throw new AbortError();
      return make();
    });
  const page = <T>(
    indices: readonly number[],
    request: PageRequest,
    item: (index: number) => T,
  ): Page<T> => ({
    items: indices
      .slice(request.offset, request.offset + request.limit)
      .map(item),
    offset: request.offset,
    total: indices.length,
  });
  const title = (index: number) => titleAt(seed, index);

  return {
    seed,
    home: (signal) =>
      answer(signal, () => [
        {
          id: 'continue',
          title: 'Continue watching',
          kind: 'continue',
          total: CONTINUE_SIZE,
        },
        { id: 'top10', title: 'Top 10 today', kind: 'top10', total: TOP_SIZE },
        {
          id: 'new',
          title: 'New on Showreel',
          kind: 'titles',
          total: RAIL_SIZE,
        },
        {
          id: 'people',
          title: 'Faces of the season',
          kind: 'people',
          total: PEOPLE_RAIL_SIZE,
        },
        ...GENRE_RAILS.slice(0, 3).map(
          (rail): Rail => ({
            id: rail.id,
            title: rail.title,
            kind: 'titles',
            total: RAIL_SIZE,
          }),
        ),
        { id: 'flaky', title: 'Late shows', kind: 'titles', total: RAIL_SIZE },
        ...GENRE_RAILS.slice(3).map(
          (rail): Rail => ({
            id: rail.id,
            title: rail.title,
            kind: 'titles',
            total: RAIL_SIZE,
          }),
        ),
        {
          id: 'paged',
          title: 'Every title, A to Z',
          kind: 'titles',
          total: CATALOG_SIZE,
        },
      ]),
    rail: (id, request, signal) =>
      answer(signal, () => {
        if (id === 'flaky' && !flakyFailed) {
          flakyFailed = true;
          throw new Error("This row didn't load. Try again");
        }
        const indices = railOrder(id);
        if (indices === undefined) throw new NotFoundError('No rail ' + id);
        return page(indices, request, title);
      }),
    people: (request, signal) =>
      answer(signal, () =>
        page(
          Array.from({ length: PEOPLE_RAIL_SIZE }, (_, i) => i),
          request,
          (i) => personAt(seed, i),
        ),
      ),
    title: (id, signal) =>
      answer(signal, () => {
        const index = titleIndex(id);
        if (index === undefined) throw new NotFoundError('No title ' + id);
        return title(index);
      }),
    person: (id, signal) =>
      answer(signal, () => {
        const index = personIndex(id);
        if (index === undefined) throw new NotFoundError('No person ' + id);
        return personAt(seed, index);
      }),
    browse: (query, request, signal) =>
      answer(signal, () =>
        page(browseOrder(query.genre, query.sort), request, title),
      ),
    search: (text, signal) =>
      answer(signal, () => {
        const needle = text.trim().toLowerCase();
        if (needle === '') return [];
        const starts: Summary[] = [];
        const contains: Summary[] = [];
        for (const summary of all()) {
          const name = summary.name.toLowerCase();
          const at = name.indexOf(needle);
          if (at === 0) starts.push(summary);
          else if (at > 0) contains.push(summary);
        }
        const rank = (a: Summary, b: Summary) =>
          b.popularity - a.popularity || a.index - b.index;
        return [...starts.sort(rank), ...contains.sort(rank)]
          .slice(0, 40)
          .map((s) => title(s.index));
      }),
  };
}
