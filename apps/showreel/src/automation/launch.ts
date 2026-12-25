/**
 * Launch parameters (design 7.1), read once at start from the host's initial
 * link (`loadService('links').initial()`), the same way on every target:
 *
 * - web and browser TVs: the page URL's query (`?route=%2Fbrowse&automation=1`);
 * - Android and iOS: the launch link (`showreel://open?route=...`);
 * - desktop: a link among the arguments (`-- showreel://open?route=...`):
 *   the host's `initial()` is the first argument that looks like a URL, so
 *   every parameter goes in that link's query;
 * - Roku: the deep link the firmware passed
 *   (`roku://deeplink?contentId=showreel&mediaType=special&route=...`);
 * - a host that already has key/value pairs: the record itself.
 *
 * Unknown keys are ignored and a value that does not parse keeps the
 * default, so a stray parameter never stops the app.
 */
import { loadService } from '@solid-multiplatform/platform/app';

export interface LaunchParams {
  /** The path to open, query included: `/title/t0042?focus=title.play`. */
  route?: string;
  /** A scripted tour to run: a name in `tours` (tour.ts). */
  tour?: string;
  /** Install the inbound command channel (`globalThis.__showreel`, `?op=` links). */
  automation: boolean;
  /** Run the services probe once (labs/services/probe.ts). */
  probe: boolean;
  /** The catalogue's seed. */
  seed: number;
  /** Show the performance HUD (app-u04). */
  hud: boolean;
  motion?: 'reduce';
  theme?: 'dark' | 'light';
  /** A run id echoed on every protocol line. */
  run?: string;
  /** How long a tour holds still after asking for a screenshot, in ms. */
  shotHoldMs: number;
}

export type LaunchInput =
  | string
  | readonly string[]
  | Readonly<Record<string, unknown>>
  | null
  | undefined;

export const defaultLaunch: Readonly<LaunchParams> = Object.freeze({
  automation: false,
  probe: false,
  seed: 1,
  hud: false,
  shotHoldMs: 1500,
});

const decode = (text: string): string => {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return text;
  }
};

/** The query of a URL of any scheme: what follows `?`, up to a `#`. */
function queryPairs(url: string, into: Record<string, unknown>): void {
  const at = url.indexOf('?');
  if (at < 0) return;
  const hash = url.indexOf('#', at);
  const query = url.slice(at + 1, hash < 0 ? undefined : hash);
  for (const part of query.split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    if (eq < 0) into[decode(part)] = true;
    else into[decode(part.slice(0, eq))] = decode(part.slice(eq + 1));
  }
}

/** An argument: a link (`scheme://...?...`), `--key=value`, `--flag` or `key=value`. */
function argumentPair(arg: string, into: Record<string, unknown>): void {
  if (arg === '--' || arg === '') return;
  if (/^[a-z][a-z0-9+.-]*:/i.test(arg) || arg.startsWith('?')) {
    queryPairs(arg, into);
    return;
  }
  const text = arg.replace(/^-+/, '');
  const eq = text.indexOf('=');
  if (eq < 0) into[text] = true;
  else into[text.slice(0, eq)] = text.slice(eq + 1);
}

function pairs(input: LaunchInput): Record<string, unknown> {
  const found: Record<string, unknown> = {};
  if (input === undefined || input === null) return found;
  if (typeof input === 'string') queryPairs(input, found);
  else if (Array.isArray(input))
    for (const arg of input as readonly string[])
      argumentPair(String(arg), found);
  else Object.assign(found, input);
  return found;
}

const flag = (value: unknown): boolean =>
  value !== undefined &&
  value !== null &&
  value !== false &&
  !['0', 'false', 'no', 'off'].includes(String(value).toLowerCase());

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const number = (value: unknown, fallback: number, min: number): number => {
  const parsed = typeof value === 'number' ? value : Number(text(value));
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
};

export function parseLaunch(input: LaunchInput): LaunchParams {
  const found = pairs(input);
  const params: LaunchParams = { ...defaultLaunch };
  const route = text(found['route']);
  if (route !== undefined && route.startsWith('/')) params.route = route;
  const tour = text(found['tour']);
  if (tour !== undefined) params.tour = tour;
  params.automation = flag(found['automation']);
  params.probe = flag(found['probe']);
  params.hud = flag(found['hud']);
  params.seed = Math.floor(number(found['seed'], defaultLaunch.seed, 0));
  params.shotHoldMs = number(found['shotHoldMs'], defaultLaunch.shotHoldMs, 0);
  if (found['motion'] === 'reduce') params.motion = 'reduce';
  if (found['theme'] === 'dark' || found['theme'] === 'light')
    params.theme = found['theme'];
  const run = text(found['run']);
  if (run !== undefined) params.run = run;
  return params;
}

/** The parameters this launch was started with. Never rejects. */
export function readLaunch(): Promise<LaunchParams> {
  return loadService('links').then(
    (links) => parseLaunch(links.initial()),
    () => parseLaunch(null),
  );
}
