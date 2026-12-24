// The web host's history in a real browser: one call per traversal, with the
// number of entries moved.
//
// Back between two entries with the same hash raises `popstate` and no
// `hashchange`; Back between two hashes raises both, the `hashchange` as a
// later task. A history that listened to `hashchange` alone missed the first
// (the router's stack fell out of step with the browser's and the next Back
// skipped a screen); one that listened to both without telling them apart
// heard the second twice, the repeat with a delta of 0. Two Backs in one task
// can raise both popstate events before either hashchange, so the first
// hashchange arrives for a location already left.
import { afterEach, beforeEach, expect, test } from 'vitest';
import { server } from 'vitest/browser';
import { createBrowserHistory } from '../../src/hosts/web-history.js';
import { links } from '../../src/hosts/web-services/device.js';

/** Moves `delta` entries and waits for the browser's events to be over. */
async function go(delta: number): Promise<void> {
  const landed = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no popstate')), 2000);
    window.addEventListener(
      'popstate',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
  history.go(delta);
  await landed;
  position += delta;
  // A `hashchange` follows its `popstate` as a task of its own.
  for (let i = 0; i < 2; i++)
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
}

let start: string;
/** Entries ahead of the one the test started on. */
let position = 0;

beforeEach(() => {
  start = location.href;
  position = 0;
});

afterEach(async () => {
  // Leave the tester frame on the entry it started on.
  if (position > 0) await go(-position);
  history.replaceState(null, '', start);
});

test('Back and Forward between same-hash and new-hash entries: one call each', async () => {
  const source = createBrowserHistory();
  const deltas: number[] = [];
  const stop = source.subscribe!((delta) => deltas.push(delta));
  try {
    // Two entries with one hash, then a new hash.
    source.push('/detail', { id: 'a' });
    source.push('/detail', { id: 'b' });
    source.push('/other', { id: 'c' });
    position = 3;
    expect(deltas).toEqual([]);

    // Back across the hash change: popstate and hashchange, one call.
    await go(-1);
    expect(deltas).toEqual([-1]);
    expect(source.read().path).toBe('/detail');

    // Back between the same-hash entries: popstate only, one call.
    await go(-1);
    expect(deltas).toEqual([-1, -1]);
    expect(source.read().state).toMatchObject({ id: 'a' });

    // Forward the same two steps.
    await go(1);
    expect(deltas).toEqual([-1, -1, 1]);
    expect(source.read().state).toMatchObject({ id: 'b' });
    await go(1);
    expect(deltas).toEqual([-1, -1, 1, 1]);
    expect(source.read().path).toBe('/other');
  } finally {
    stop();
  }
});

test('two Backs in one task: one call and one link per move', async () => {
  const source = createBrowserHistory();
  const deltas: number[] = [];
  const seen: string[] = [];
  const stop = source.subscribe!((delta) => deltas.push(delta));
  const stopLinks = links.subscribe((link) => seen.push(link));
  try {
    source.push('/a', {});
    source.push('/b', {});
    source.push('/c', {});
    position = 3;
    // Chromium and Firefox raise both popstate events before either
    // hashchange; the first hashchange names #/b, already left.
    history.back();
    history.back();
    const end = performance.now() + 1000;
    while (location.hash !== '#/a' && performance.now() < end)
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    for (let i = 0; i < 3; i++)
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    const at = ['#/a', '#/b', '#/c'].indexOf(location.hash) + 1;
    expect(at).toBeGreaterThan(0);
    position = at;
    // However the engine makes the moves (two of -1, one of -2), each is
    // heard once and reaches where the page is.
    expect(deltas.reduce((sum, delta) => sum + delta, 0)).toBe(at - 3);
    expect(deltas).not.toContain(0);
    expect(seen).toHaveLength(deltas.length);
    expect(seen.at(-1)).toBe(location.href);
    if (server.browser !== 'webkit') expect(deltas).toEqual([-1, -1]);
  } finally {
    stop();
    stopLinks();
  }
});

test('an entry pushed without state, and listeners only while subscribed', async () => {
  const source = createBrowserHistory();
  const deltas: number[] = [];
  source.subscribe!((delta) => deltas.push(delta))();
  source.push('/a');
  source.push('/b');
  position = 2;
  await go(-1);
  expect(deltas).toEqual([]);
  expect(source.read().path).toBe('/a');
});

test('links: a hash Back is one link', async () => {
  const seen: string[] = [];
  const stop = links.subscribe((link) => seen.push(link));
  try {
    const source = createBrowserHistory();
    source.push('/one', {});
    source.push('/two', {});
    position = 2;
    await go(-1);
    expect(seen).toEqual([location.href]);
    expect(location.hash).toBe('#/one');
  } finally {
    stop();
  }
});
