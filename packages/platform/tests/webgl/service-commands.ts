/**
 * Vitest browser commands that drive the browser from outside the page, for
 * tests/webgl/services-web.test.tsx: what a page cannot do to itself (go
 * offline, change the system's colour scheme, grant a permission, answer a
 * request). They run in Node with the Playwright page and its context;
 * vitest.webgl.config.ts registers them.
 */
import type { BrowserCommand } from 'vitest/node';

/** A response `page.route` gives to requests matching a URL. */
export interface RoutedResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** Held this long before it is answered. */
  delayMs?: number;
}

/**
 * Takes the browser offline for `ms`, then online again, in one command: while
 * offline the page cannot answer Vitest, whose messages travel over the
 * network too, so the page only records what it sees until this returns.
 */
const blinkOffline: BrowserCommand<[ms: number]> = async (context, ms) => {
  await context.context.setOffline(true);
  try {
    await new Promise((resolve) => setTimeout(resolve, ms));
  } finally {
    await context.context.setOffline(false);
  }
};

const emulateMedia: BrowserCommand<
  [
    options: {
      colorScheme?: 'light' | 'dark' | null;
      reducedMotion?: 'reduce' | 'no-preference' | null;
      contrast?: 'more' | 'no-preference' | null;
    },
  ]
> = (context, options) => context.page.emulateMedia(options);

/**
 * Grants permissions to the page's origin. Resolves false where the engine
 * does not know a permission's name (Firefox and WebKit refuse the
 * clipboard's).
 */
const grantPermissions: BrowserCommand<[names: string[]], boolean> = async (
  context,
  names,
) => {
  try {
    await context.context.grantPermissions(names);
    return true;
  } catch {
    return false;
  }
};

const clearPermissions: BrowserCommand<[]> = (context) =>
  context.context.clearPermissions();

/** Answers every request to `url` with `response` until `unroute(url)`. */
const route: BrowserCommand<[url: string, response: RoutedResponse]> = (
  context,
  url,
  { delayMs, ...response },
) =>
  context.page.route(url, async (request) => {
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    // The page may have given up on the request (a deadline, an abort).
    await request.fulfill(response).catch(() => {});
  });

const unroute: BrowserCommand<[url: string]> = (context, url) =>
  context.page.unroute(url);

export const serviceCommands = {
  blinkOffline,
  emulateMedia,
  grantPermissions,
  clearPermissions,
  route,
  unroute,
};

declare module 'vitest/browser' {
  interface BrowserCommands {
    blinkOffline(ms: number): Promise<void>;
    emulateMedia(options: {
      colorScheme?: 'light' | 'dark' | null;
      reducedMotion?: 'reduce' | 'no-preference' | null;
      contrast?: 'more' | 'no-preference' | null;
    }): Promise<void>;
    grantPermissions(names: string[]): Promise<boolean>;
    clearPermissions(): Promise<void>;
    route(url: string, response: RoutedResponse): Promise<void>;
    unroute(url: string): Promise<void>;
  }
}
