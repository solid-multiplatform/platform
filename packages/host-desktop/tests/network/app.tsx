// The network test's app, run by the desktop runtime and judged by run.mjs,
// which serves it and counts what reaches the server. `__solid.args` is the
// phase and the server's address; every phase prints `NETWORK <json>` (what
// JavaScript saw, and the problems it found) and exits.
//
// - `stall` (no window, test limits 2000,2000,1500): six requests whose
//   bodies never come hold every request thread; a seventh, aborted while
//   it waits for one, an eighth that completes once they time out, and a
//   stored response that does not wait for them at all.
// - `assets` (no window, 5000,5000,5000,5000,1000): image loads through the
//   renderer's platform: six whose bodies never come run four at a time
//   and fail with a timeout after the 1 s an exchange has here; the app's
//   own request meanwhile is not queued behind them, nor is a trickle that
//   takes longer than that cut; one cancelled while it waits for a thread
//   and one cancelled during its body.
// - `read` (no window, 2000,2000,3000,1000): the limit on one read, the
//   limit on the whole body, and an upload the server stops reading.
// - `cache` (a window; the host's HTTP cache): posters through the renderer
//   and the asset loader, then `fetch`'s cache modes, revalidation, Vary,
//   redirects, credentials and invalidation; then the settled scene with a
//   warm cache: no frame, no present, at most one wakeup. `IDLE` tells the
//   driver to watch the worker threads meanwhile.
// - `disk` (a window, a new process, the same app): the same requests come
//   from the disk; then `clearHttpCache()` empties it (`CLEARED` for the
//   driver to look at the directory).
// - `budget` (no window): 30 responses of 100 KB into a 1 MB disk tier and
//   no memory tier; which are still there.
import { startApp } from '@solid-multiplatform/platform/host';
import { clearHttpCache, desktopHost } from '@solid-multiplatform/host-desktop';
import { DesktopPlatform } from '../../src/platform';

const [phase = '', server = ''] = __solid.args;
const problems: string[] = [];
const report: Record<string, unknown> = { problems };
const check = (name: string, ok: boolean, detail?: unknown): void => {
  if (!ok)
    problems.push(
      detail === undefined ? name : `${name}: ${JSON.stringify(detail)}`,
    );
};
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
const url = (path: string): string => `${server}${path}`;

/** The text of a GET, or the error it rejected with. */
async function text(path: string, init?: RequestInit): Promise<string> {
  const response = await fetch(url(path), init);
  return response.text();
}

/** What a promise settled with: its value, or `!` and its error. */
const outcome = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    (value) => String(value),
    (error: Error) => `!${error.name}: ${error.message}`,
  );

/** Until the cache has written everything to disk. */
async function written(): Promise<void> {
  for (let waited = 0; __solid.http.cache.stats().writing > 0; waited += 20) {
    if (waited > 10000) {
      problems.push('disk writes did not finish in 10 s');
      return;
    }
    await sleep(20);
  }
}

async function stall(): Promise<void> {
  // Without `configure` nothing is cached: the driver counts two.
  await text('/max-age/unconfigured');
  await text('/max-age/unconfigured');
  // No cache, so nothing is cached: a network error, and nothing sent.
  const unconfigured = await outcome(
    text('/max-age/unconfigured', { cache: 'only-if-cached' }),
  );
  check(
    'only-if-cached without a cache rejects',
    unconfigured.startsWith('!TypeError'),
    unconfigured,
  );
  __solid.http.cache.configure('solid.test.stall');
  const warm = await text('/max-age/warm');

  const start = performance.now();
  let firstStallEnded = Infinity;
  const stalls = Array.from({ length: 6 }, (_, i) =>
    outcome(fetch(url(`/stall/${i}`))).then((result) => {
      firstStallEnded = Math.min(firstStallEnded, performance.now());
      return result;
    }),
  );
  // Aborted while all six threads are taken: it must never connect.
  const controller = new AbortController();
  const seen = outcome(
    fetch(url('/seen'), { signal: controller.signal as never }),
  );
  controller.abort();
  const ok = fetch(url('/ok')).then(async (response) => ({
    status: response.status,
    text: await response.text(),
    ms: performance.now() - start,
  }));
  // Stored: answered while the six still hold every request thread (they
  // reached the server long before the 300 ms are up), as the seventh and
  // the eighth wait for one.
  await sleep(300);
  const stored = await text('/max-age/warm');
  const storedAt = performance.now();
  report.storedMs = storedAt - start;
  check(
    'a stored response does not wait for a request thread',
    stored === warm && storedAt < firstStallEnded,
    { storedMs: report.storedMs, firstStallMs: firstStallEnded - start },
  );
  report.seen = await seen;
  report.ok = await ok;
  report.stalls = await Promise.all(stalls);
  check(
    'the aborted request rejects',
    String(report.seen).startsWith('!Abort'),
  );
  const { ms, status } = report.ok as { ms: number; status: number };
  check(
    'a request behind six stalled ones completes within 3 s',
    status === 200 && ms < 3000,
    report.ok,
  );
  check(
    'the stalled requests fail with a timeout',
    (report.stalls as string[]).every((result) =>
      /^!TypeError: .*timeout/.test(result),
    ),
    report.stalls,
  );
}

/** A cancellation token as the renderer makes one. */
const loadSignal = (): { aborted: boolean; onabort: (() => void) | null } => ({
  aborted: false,
  onabort: null,
});

/** How a load ended: `loaded`, or its error's reason (else name), and when. */
const ended = (
  promise: Promise<unknown>,
  start: number,
): Promise<[string, number]> =>
  promise.then(
    () => ['loaded', performance.now() - start],
    (error: Error & { reason?: string }) => [
      error.reason ?? error.name,
      performance.now() - start,
    ],
  );

async function assets(): Promise<void> {
  const platform = new DesktopPlatform();
  const start = performance.now();
  const stalls = Array.from({ length: 6 }, (_, i) =>
    ended(platform.fetch(url(`/stall/asset-${i}.png`), 'blob'), start),
  );
  // Behind them in the queue, and cancelled there.
  const waiting = loadSignal();
  const queued = ended(
    platform.fetch(url('/seen-asset.png'), 'blob', { signal: waiting }),
    start,
  );
  waiting.onabort!();
  waiting.aborted = true;
  const ok = fetch(url('/ok')).then(async (response) => ({
    status: response.status,
    text: await response.text(),
    ms: performance.now() - start,
  }));
  // Longer than an image load's limit, and not one.
  const trickle = text('/trickle/short').then((body) => ({
    body,
    ms: performance.now() - start,
  }));
  report.ok = await ok;
  report.queued = await queued;
  report.stalls = await Promise.all(stalls);
  report.trickle = await trickle;
  const { ms, status } = report.ok as { ms: number; status: number };
  check(
    "the app's request does not wait for image loads",
    status === 200 && ms < 800,
    report.ok,
  );
  check(
    'a cancelled load rejects with an AbortError',
    (report.queued as [string])[0] === 'AbortError',
    report.queued,
  );
  const stalled = report.stalls as [string, number][];
  check(
    'stalled image loads fail with a timeout',
    stalled.every(([reason]) => reason === 'timeout'),
    stalled,
  );
  const times = stalled.map(([, at]) => at).sort((a, b) => a - b);
  check(
    'four at a time',
    times[3]! < 1800 && times[4]! - times[3]! > 700,
    times,
  );
  check(
    'a slow body of another request is not cut at the image limit',
    (report.trickle as { body: string }).body === 'xxxxxx',
    report.trickle,
  );

  // Cancelled during its body: the connection closes, before the body ends.
  const reading = loadSignal();
  const cancelled = ended(
    platform.fetch(url('/trickle/asset-long'), 'arraybuffer', {
      signal: reading,
    }),
    start,
  );
  await sleep(600);
  reading.onabort!();
  reading.aborted = true;
  report.cancelled = await cancelled;
  check(
    'a load cancelled during its body rejects with an AbortError',
    (report.cancelled as [string])[0] === 'AbortError',
    report.cancelled,
  );
  // The next byte comes within 250 ms; then the thread lets go.
  await sleep(500);
  report.cut = await text('/cut?path=/trickle/asset-long');
  check('the cancelled body is not read on', report.cut === 'yes', report.cut);
}

async function read(): Promise<void> {
  const timed = async (path: string): Promise<[string, number]> => {
    const start = performance.now();
    const result = await outcome(text(path));
    return [result, Math.round(performance.now() - start)];
  };
  const [stalled, stalledMs] = await timed('/stall/read');
  const [short, shortMs] = await timed('/trickle/short');
  const [long, longMs] = await timed('/trickle/long');
  // An upload the server never reads: the client's writes block once the
  // socket's buffers are full.
  const start = performance.now();
  const upload = await outcome(
    fetch(url('/sink'), { method: 'POST', body: new Uint8Array(64 << 20) }),
  );
  const uploadMs = Math.round(performance.now() - start);
  report.read = {
    stalled,
    stalledMs,
    short,
    shortMs,
    long,
    longMs,
    upload,
    uploadMs,
  };
  check(
    'one read waits 1 s at most',
    /timeout: per read/.test(stalled) && stalledMs < 2500,
    report.read,
  );
  check('a body that keeps coming is not cut', short === 'xxxxxx', report.read);
  check(
    'the whole body has 3 s',
    /timeout: receive body/.test(long) && longMs < 5000,
    report.read,
  );
  check(
    'an upload the server stops reading fails at a limit',
    /^!TypeError: .*timeout/.test(upload) && uploadMs < 5000,
    report.read,
  );
}

const posters = [0, 1, 2, 3].map((i) => url(`/poster/${i}.png`));

/** Shows the posters and resolves once the renderer has them all. */
function showPosters(): Promise<void> {
  let left = posters.length;
  let done: () => void;
  const loaded = new Promise<void>((resolve) => (done = resolve));
  const settle = (failed?: string): void => {
    if (failed !== undefined) problems.push(`poster ${failed} failed to load`);
    if (--left === 0) done();
  };
  startApp(
    desktopHost({ id: 'solid.test.network', title: 'Solid network test' }),
    () =>
      posters.map((src, i) => (
        <view
          x={20 + i * 110}
          y={20}
          width={100}
          height={100}
          src={src}
          onEvent={{ loaded: () => settle(), failed: () => settle(src) }}
        />
      )),
  );
  return Promise.race([
    loaded,
    sleep(10000).then(
      () => void problems.push('the posters did not load in 10 s'),
    ),
  ]);
}

/** The asset loader's bytes for a URL, as the renderer reads an image. */
const asset = (src: string): Promise<number> =>
  (
    new DesktopPlatform().fetch(src, 'arraybuffer') as Promise<ArrayBuffer>
  ).then((bytes) => bytes.byteLength);

async function cache(): Promise<void> {
  await showPosters();
  report.assets = await Promise.all(posters.map(asset));

  const first = await text('/max-age/a');
  check(
    'max-age: the second GET is the first',
    (await text('/max-age/a')) === first,
  );
  const reloaded = await text('/max-age/a', { cache: 'reload' });
  check('reload asks the server', reloaded !== first, [first, reloaded]);
  check('reload stores the answer', (await text('/max-age/a')) === reloaded);
  const unstored = await text('/max-age/a', { cache: 'no-store' });
  check('no-store asks the server', unstored !== reloaded);
  check(
    'no-store changes nothing stored',
    (await text('/max-age/a')) === reloaded,
  );
  report.maxAge = reloaded;

  // Revalidated with a 304: the stored bytes, as a 200, with the 304's fields.
  const tagged = await fetch(url('/etag/a'));
  const tagBody = await tagged.text();
  const again = await fetch(url('/etag/a'));
  check(
    'a 304 reaches JavaScript as the stored 200',
    again.status === 200 && (await again.text()) === tagBody,
    again.status,
  );
  check(
    "the 304's fields replace the stored ones",
    again.headers.get('x-revalidated') === 'yes',
  );
  report.etag = tagBody;
  // Fresh with a validator: no-cache revalidates it.
  const fresh = await text('/etag-fresh/a');
  check('fresh: from the cache', (await text('/etag-fresh/a')) === fresh);
  check(
    'no-cache: revalidated',
    (await text('/etag-fresh/a', { cache: 'no-cache' })) === fresh,
  );

  check(
    'no-store responses are not stored',
    (await text('/no-store/a')) !== (await text('/no-store/a')),
  );
  check(
    'only-if-cached on a miss rejects',
    (
      await outcome(text('/max-age/miss', { cache: 'only-if-cached' }))
    ).startsWith('!TypeError'),
  );
  const stale = await text('/stale/a');
  check(
    'force-cache takes a stale response',
    (await text('/stale/a', { cache: 'force-cache' })) === stale,
  );
  check(
    'only-if-cached takes a stale response',
    (await text('/stale/a', { cache: 'only-if-cached' })) === stale,
  );

  const lang = (value: string): Promise<string> =>
    text('/vary', { headers: { 'x-lang': value } });
  const english = await lang('en');
  check('Vary: the same value matches', (await lang('en')) === english);
  const french = await lang('fr');
  check(
    'Vary: another value does not',
    french !== english && french.startsWith('fr'),
    french,
  );
  check('Vary: one variant is kept', (await lang('fr')) === french);

  const hop = await fetch(url('/hop'));
  const hopBody = await hop.text();
  const hopAgain = await fetch(url('/hop'));
  check(
    'a redirect is followed through the cache',
    hop.redirected &&
      hopAgain.redirected &&
      hopAgain.url === url('/max-age/hop-target') &&
      (await hopAgain.text()) === hopBody,
    [hop.redirected, hopAgain.url],
  );
  await text('/moved');
  await text('/moved');

  const auth = { headers: { authorization: 'Bearer token' } };
  await text('/max-age/auth', auth);
  await text('/max-age/auth', auth);
  await text('/public/auth', auth);
  await text('/public/auth', auth);

  await text('/max-age/inv');
  await fetch(url('/max-age/inv'), { method: 'POST', body: 'x' });
  await text('/max-age/inv');
  // Only a GET is answered from the cache: anything else only-if-cached is
  // a network error, and nothing is sent.
  const posted = await outcome(
    fetch(url('/max-age/inv'), {
      method: 'POST',
      body: 'x',
      cache: 'only-if-cached',
    }),
  );
  check(
    'a POST only-if-cached rejects',
    posted.startsWith('!TypeError'),
    posted,
  );

  // The app's own condition passes through.
  await text('/etag/own');
  const own = await fetch(url('/etag/own'), {
    headers: { 'if-none-match': '"v1"' },
  });
  check(
    "the app's own If-None-Match gets the server's 304",
    own.status === 304,
    own.status,
  );

  // A warm cache, a settled scene: nothing runs.
  await written();
  for (let quiet = -1; quiet !== __solid.stats().frames; ) {
    quiet = __solid.stats().frames;
    await sleep(150);
  }
  const before = __solid.stats();
  console.log('IDLE');
  await sleep(2500);
  const after = __solid.stats();
  report.idle = {
    ms: 2500,
    frames: after.frames - before.frames,
    presents: after.presents - before.presents,
    wakeups: after.wakeups - before.wakeups,
  };
  const idle = report.idle as {
    frames: number;
    presents: number;
    wakeups: number;
  };
  check(
    'idle: no frames, no presents, at most one wakeup',
    idle.frames === 0 && idle.presents === 0 && idle.wakeups <= 1,
    idle,
  );
  report.stats = __solid.http.cache.stats();
}

async function disk(): Promise<void> {
  await showPosters();
  report.assets = await Promise.all(posters.map(asset));
  report.maxAge = await text('/max-age/a');
  report.etag = await text('/etag/a');
  const hop = await fetch(url('/hop'));
  check(
    'the redirect target comes from the disk',
    hop.redirected && hop.status === 200,
  );
  await text('/moved');
  await clearHttpCache();
  report.cleared = __solid.http.cache.stats();
  console.log('CLEARED');
  await sleep(300);
  report.afterClear = await text('/max-age/a');
  check('cleared: asked again', report.afterClear !== report.maxAge);
}

async function budget(): Promise<void> {
  __solid.http.cache.configure('solid.test.budget', {
    memoryBytes: 0,
    diskBytes: 1_000_000,
  });
  for (let i = 0; i < 30; i++) await text(`/big/${i}`);
  await written();
  const kept: number[] = [];
  for (let i = 0; i < 30; i++) {
    if (
      !(
        await outcome(text(`/big/${i}`, { cache: 'only-if-cached' }))
      ).startsWith('!')
    )
      kept.push(i);
  }
  report.kept = kept;
  report.stats = __solid.http.cache.stats();
}

const phases: Record<string, () => Promise<void>> = {
  stall,
  assets,
  read,
  cache,
  disk,
  budget,
};
const run = phases[phase];
if (run === undefined) throw new Error(`no phase "${phase}"`);
run()
  .catch((error: Error) => problems.push(`threw: ${error.stack ?? error}`))
  .finally(() => {
    console.log('NETWORK ' + JSON.stringify(report));
    __solid.exit(problems.length === 0 ? 0 : 1);
  });
