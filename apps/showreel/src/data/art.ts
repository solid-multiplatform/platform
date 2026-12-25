/**
 * The generated art (design 8.2): which pictures exist, at which widths, in
 * which colours, and the URL of the right width for a box on this screen.
 *
 * This module is pure and imports nothing, so the media generator
 * (tools/generate-media.mjs, Node with type stripping) draws from the same
 * table the app reads: the pool, the widths and each picture's two-tone
 * palette are defined once, here. assets/media/art.json is the generator's
 * record of what it wrote; tests/unit/data.test.ts holds the two equal.
 */

export type ArtKind =
  | 'poster'
  | 'backdrop'
  | 'logo'
  | 'avatar'
  | 'numeral'
  | 'wordmark';

export interface ArtKindDef {
  /** How many pictures of the kind the pool holds. */
  count: number;
  /** The widths each is drawn at, ascending. */
  widths: readonly number[];
  /** Width over height. */
  aspect: number;
  /** JPEG for opaque pictures, PNG for those drawn over the scene. */
  format: 'jpg' | 'png';
}

/**
 * The pool. Several widths of each picture on purpose: the request is sized
 * to the box on screen (`pickWidth`), the decode to the display (the
 * renderer's job). Over the media budget the pool shrinks, never the widths:
 * the design's 36 posters and 12 backdrops came to 2.8 MiB with the clips,
 * so there are 30 and 10 (five runs of the six poster motifs).
 */
export const ART_KINDS: Readonly<Record<ArtKind, ArtKindDef>> = {
  poster: { count: 30, widths: [160, 320, 640], aspect: 2 / 3, format: 'jpg' },
  backdrop: {
    count: 10,
    widths: [640, 1280, 1920],
    aspect: 16 / 9,
    format: 'jpg',
  },
  logo: { count: 12, widths: [320, 640], aspect: 5 / 2, format: 'png' },
  avatar: { count: 12, widths: [128, 256], aspect: 1, format: 'jpg' },
  numeral: { count: 10, widths: [120, 240], aspect: 1 / 2, format: 'png' },
  wordmark: { count: 1, widths: [320, 640], aspect: 5, format: 'png' },
};

/** The one motif each poster and backdrop is built on (design 5). */
export const MOTIFS = [
  'disc',
  'bars',
  'arcs',
  'split',
  'dots',
  'stripes',
] as const;
export type Motif = (typeof MOTIFS)[number];

/**
 * The titles whose title treatment (a logo image) the pool draws: the
 * catalogue gives these names to its first titles. Only atlas glyphs (I9).
 */
export const FEATURED_TITLES: readonly string[] = [
  'Night Ferry',
  'Paper Moons',
  'The Long Quiet',
  'Saltwater Hymn',
  'Glasshouse',
  'Copper Sky',
  'Last Train to Orly',
  'Undertow',
  'Kite Season',
  'The Cartographer',
  'Northern Lines',
  'Small Hours',
];

/** One picture of the pool, with what it is drawn from. */
export interface ArtSpec {
  id: string;
  kind: ArtKind;
  /** Its place in its kind: 0-based (a numeral's number is `index + 1`). */
  index: number;
  aspect: number;
  widths: readonly number[];
  format: 'jpg' | 'png';
  /** 0xRRGGBBAA, relative luminance 0.12-0.25: 3:1 on both themes. */
  key: number;
  /** 0xRRGGBBAA, the light second tone. */
  ink: number;
  /** 0xRRGGBBAA, the key's shadow: drawn, not recorded in the manifest. */
  deep: number;
  motif: Motif;
  /** What a logo or the wordmark spells, or a numeral's digits. */
  text?: string;
}

const pad2 = (n: number) => (n < 10 ? '0' + n : String(n));

/** `poster-07`, `numeral-01` (the number 1), `wordmark`. */
export function artId(kind: ArtKind, index: number): string {
  if (kind === 'wordmark') return 'wordmark';
  return kind + '-' + pad2(kind === 'numeral' ? index + 1 : index);
}

/** FNV-1a: a stable 32-bit hash of a string. */
export function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Mulberry32: a small seeded generator of numbers in [0, 1). */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const channel = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};

/** WCAG relative luminance of 0xRRGGBBAA (alpha ignored). */
export function relativeLuminance(rgba: number): number {
  const r = (rgba >>> 24) & 0xff;
  const g = (rgba >>> 16) & 0xff;
  const b = (rgba >>> 8) & 0xff;
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio of two colours. */
export function contrast(a: number, b: number): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function hsl(h: number, s: number, l: number): number {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) =>
    l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const byte = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  return (
    ((byte(f(0)) << 24) | (byte(f(8)) << 16) | (byte(f(4)) << 8) | 0xff) >>> 0
  );
}

/** The colour of hue `h` and saturation `s` whose luminance is `target`. */
function atLuminance(h: number, s: number, target: number): number {
  let low = 0;
  let high = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (relativeLuminance(hsl(h, s, mid)) < target) low = mid;
    else high = mid;
  }
  return hsl(h, s, (low + high) / 2);
}

// Each kind starts its hues elsewhere on the wheel; within a kind they step
// by the golden angle, so neighbours in the pool never share a hue.
const HUE_START: Record<ArtKind, number> = {
  poster: 8,
  backdrop: 52,
  logo: 200,
  avatar: 140,
  numeral: 330,
  wordmark: 18,
};

/** A picture's palette: deterministic in its id. */
export function paletteOf(
  kind: ArtKind,
  index: number,
): { key: number; ink: number; deep: number } {
  const next = random(hash(artId(kind, index)));
  const h = (HUE_START[kind] + index * 137.508) % 360;
  // Luminance 0.14-0.22: inside 0.12-0.25 after rounding to bytes.
  const key = atLuminance(h, 0.5 + next() * 0.3, 0.14 + next() * 0.08);
  // A pale tint of a neighbouring hue: the light field and the motif.
  const ink = atLuminance(
    (h + 20 + next() * 40) % 360,
    0.3 + next() * 0.3,
    0.74 + next() * 0.1,
  );
  const deep = atLuminance(h, 0.45, 0.018 + next() * 0.01);
  return { key, ink, deep };
}

/**
 * Each run of six pictures of a kind uses every motif once, in an order
 * shuffled per run: as many of each, and no fixed rotation along a rail.
 */
function motifOf(kind: ArtKind, index: number): Motif {
  const order = [...MOTIFS];
  const next = random(hash(kind + Math.floor(index / MOTIFS.length)));
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order[index % MOTIFS.length]!;
}

let pool: readonly ArtSpec[] | undefined;

/** Every picture of the pool, in a stable order. */
export function artSpecs(): readonly ArtSpec[] {
  if (pool !== undefined) return pool;
  const out: ArtSpec[] = [];
  for (const kind of Object.keys(ART_KINDS) as ArtKind[]) {
    const def = ART_KINDS[kind];
    for (let index = 0; index < def.count; index++) {
      const text =
        kind === 'logo'
          ? FEATURED_TITLES[index]
          : kind === 'numeral'
            ? String(index + 1)
            : kind === 'wordmark'
              ? 'Showreel'
              : undefined;
      out.push({
        id: artId(kind, index),
        kind,
        index,
        aspect: def.aspect,
        widths: def.widths,
        format: def.format,
        ...paletteOf(kind, index),
        motif: motifOf(kind, index),
        ...(text !== undefined && { text }),
      });
    }
  }
  pool = out;
  return out;
}

let byId: Map<string, ArtSpec> | undefined;

export function artSpec(id: string): ArtSpec | undefined {
  byId ??= new Map(artSpecs().map((spec) => [spec.id, spec]));
  return byId.get(id);
}

/** The height of a picture drawn `width` wide. */
export const heightAt = (spec: { aspect: number }, width: number): number =>
  Math.round(width / spec.aspect);

/** Where a picture of the pool is, under the media base. */
export const artPath = (spec: ArtSpec, width: number): string =>
  'art/' + spec.id + '-' + width + '.' + spec.format;

/**
 * The width to request for a box `displayWidth` scene units wide on a
 * screen of `density` device pixels per unit: the smallest that covers it,
 * else the largest.
 */
export function pickWidth(
  widths: readonly number[],
  displayWidth: number,
  density: number,
): number {
  const need = displayWidth * density;
  for (const width of widths) if (width >= need - 1e-6) return width;
  return widths[widths.length - 1]!;
}

/** Device pixels per scene unit, what `pickWidth` sizes for. */
export interface ArtDensity {
  /** The media base the build staged (`./media`, `pkg:/media`, ...). */
  base: string;
  density: number;
}

/**
 * Device pixels per unit of a screen: the viewport's framebuffer over its
 * width, times the design scale a TV's `Screen` applies (a 1920 design on a
 * 1280 framebuffer is 2/3 of a pixel per unit).
 */
export function densityOf(
  viewport: { width: number; height: number; framebufferWidth: number },
  designSize?: { width: number; height: number },
): number {
  if (!(viewport.width > 0)) return 1;
  const own = viewport.framebufferWidth / viewport.width;
  if (designSize === undefined) return own;
  return (
    own *
    Math.min(
      viewport.width / designSize.width,
      viewport.height / designSize.height,
    )
  );
}

/** The URL of picture `id` for a box `displayWidth` units wide. */
export function artUrl(
  id: string,
  displayWidth: number,
  at: ArtDensity,
): string {
  const spec = artSpec(id);
  if (spec === undefined) throw new Error('No art with id ' + id);
  return (
    at.base +
    '/' +
    artPath(spec, pickWidth(spec.widths, displayWidth, at.density))
  );
}
