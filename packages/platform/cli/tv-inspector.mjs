// @ts-check
// A client of a TV's web inspector: the Chrome DevTools protocol that
// Samsung's and LG's TV web engines serve for a developer-mode app (Tizen:
// `sdb shell 0 debug`; webOS: `ares-inspect`). It is the one channel both
// vendors give a developer for an app's console and a picture of its page:
// LG's CLI offers `ares-log` and `ares-device --capture-screen` only for the
// webOS OSE and Auto profiles, not for webOS TV (their help files in
// @webos-tools/cli: files/help/ares-log.help, ares-device.help).
// The page list comes over HTTP; the page itself over Node's WebSocket.
// Every step is bounded: by `replyTimeout`, and by the caller's signal
// (Ctrl+C, `--timeout`), which also closes the socket.

const replyTimeout = 10_000;

/**
 * Before Chromium 55 the console reaches a client as Console.messageAdded
 * (the first argument as `text`, all of them as `parameters`); from the V8
 * inspector on, as Runtime.consoleAPICalled, while Console.messageAdded
 * repeats only the first argument.
 */
const runtimeConsole = 55;

/** @param {string} url @param {AbortSignal} signal */
async function getJson(url, signal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(replyTimeout)]),
  });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
  return response.json();
}

/**
 * The WebSocket address of the app's page on the inspector at `origin`. The
 * address the page lists names the TV's own port; the connection goes to
 * `origin`, the end of the tunnel this machine reaches.
 * @param {string} origin `http://host:port`
 * @param {string} appId
 * @param {boolean} appOnly the inspector serves this app only
 * @param {AbortSignal} signal
 */
export async function pageSocketUrl(origin, appId, appOnly, signal) {
  /** @type {Array<Record<string, string | undefined>>} */
  let pages;
  try {
    pages = await getJson(origin + '/json/list', signal);
  } catch (error) {
    if (signal.aborted) throw error;
    pages = await getJson(origin + '/json', signal);
  }
  const candidates = pages.filter((p) => (p.type ?? 'page') === 'page');
  // webOS serves every web app's pages on one inspector, each under its
  // app id, and the app's is the one read, never another app's. Tizen's
  // debug mode serves the one app it started.
  const page =
    candidates.find((p) => String(p.url ?? '').includes(appId)) ??
    (appOnly && candidates.length === 1 ? candidates[0] : undefined);
  if (!page)
    throw new Error(
      candidates.length
        ? `The inspector at ${origin} lists no page of ${appId}; is the app still running?`
        : `The inspector at ${origin} lists no page.`,
    );
  // Without webSocketDebuggerUrl, an older engine names the socket only in
  // the front end's address (`...inspector.html?ws=host:port/devtools/page/1`).
  const frontEnd = /[?&]wss?=([^&]+)/.exec(page.devtoolsFrontendUrl ?? '')?.[1];
  const listed =
    page.webSocketDebuggerUrl ??
    (frontEnd && 'ws://' + decodeURIComponent(frontEnd));
  // A page lists neither while another client debugs it.
  if (!listed)
    throw new Error(
      `Another debugger is attached to ${page.url ?? 'the page'}; close it and try again.`,
    );
  const url = new URL(listed);
  const tunnel = new URL(origin);
  url.protocol = tunnel.protocol === 'https:' ? 'wss:' : 'ws:';
  url.host = tunnel.host;
  return url.href;
}

/**
 * One protocol session over a WebSocket. It is closed when `signal` aborts,
 * and given up when it does not open within `replyTimeout`.
 * @param {string} url
 * @param {AbortSignal} signal
 */
async function connect(url, signal) {
  signal.throwIfAborted();
  const socket = new WebSocket(url);
  const close = () => socket.close();
  signal.addEventListener('abort', close, { once: true });
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  try {
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener(
        'close',
        () =>
          reject(
            signal.aborted
              ? signal.reason
              : new Error(`Could not open the inspector at ${url}`),
          ),
        { once: true },
      );
      timer = setTimeout(() => {
        reject(new Error(`The inspector at ${url} did not open a session`));
        close();
      }, replyTimeout);
    });
  } catch (error) {
    signal.removeEventListener('abort', close);
    throw error;
  } finally {
    clearTimeout(timer);
  }
  let next = 0;
  /** @type {Map<number, (message: any) => void>} */
  const pending = new Map();
  /** @type {Map<string, (params: any) => void>} */
  const listeners = new Map();
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.id !== undefined) pending.get(message.id)?.(message);
    else listeners.get(message.method)?.(message.params ?? {});
  });
  /** @type {Promise<'closed'>} */
  const closed = new Promise((resolve) =>
    socket.addEventListener(
      'close',
      () => {
        for (const reply of pending.values())
          reply({ error: { message: 'the inspector closed the connection' } });
        resolve('closed');
      },
      { once: true },
    ),
  );
  return {
    closed,
    /** @param {string} method @param {(params: any) => void} listener */
    on(method, listener) {
      listeners.set(method, listener);
    },
    /**
     * @param {string} method
     * @param {object} [params]
     * @returns {Promise<any>}
     */
    send(method, params) {
      return new Promise((resolve, reject) => {
        const id = ++next;
        const timer = setTimeout(
          () => reply({ error: { message: 'no reply' } }),
          replyTimeout,
        );
        /** @param {any} message */
        const reply = (message) => {
          pending.delete(id);
          clearTimeout(timer);
          if (message.error)
            reject(new Error(`${method}: ${message.error.message}`));
          else resolve(message.result ?? {});
        };
        pending.set(id, reply);
        socket.send(JSON.stringify({ id, method, ...(params && { params }) }));
      });
    },
    close() {
      signal.removeEventListener('abort', close);
      socket.close();
    },
  };
}

/**
 * The text of a protocol value: a string as it is, a primitive as JavaScript
 * prints it, an object by the preview the engine sends (`{n: 2}`, `[1, 2]`)
 * or else its description.
 * @param {any} value a Runtime.RemoteObject
 */
function describe(value) {
  if (value?.type === 'string') return String(value.value);
  const preview = value?.preview;
  if (preview?.properties) {
    const array = preview.subtype === 'array';
    const items = preview.properties.map(
      (/** @type {{ name: string, value?: string }} */ p) =>
        array ? String(p.value) : `${p.name}: ${p.value}`,
    );
    if (preview.overflow) items.push('…');
    return array ? `[${items.join(', ')}]` : `{${items.join(', ')}}`;
  }
  if (value && 'value' in value)
    return typeof value.value === 'object' && value.value !== null
      ? JSON.stringify(value.value)
      : String(value.value);
  return String(
    value?.unserializableValue ?? value?.description ?? value?.type ?? value,
  );
}

/** @param {string} level @param {string[]} parts */
const line = (level, parts) => `${String(level).padEnd(7)} ${parts.join(' ')}`;

/**
 * Prints the app page's console (and on current engines its uncaught errors
 * and the engine's own log: failed loads, blocked requests) until `signal`
 * aborts or the page goes away. An abort while the page is being reached
 * is a stop too.
 * @type {import('./types.d.ts').TVInspectorModule['logs']}
 */
export async function logs(origin, { appId, appOnly, out, signal }) {
  /** @type {Awaited<ReturnType<typeof connect>>} */
  let session;
  let major;
  try {
    const version = await getJson(origin + '/json/version', signal).catch(
      () => ({}),
    );
    major = Number(
      /Chrome\/(\d+)/.exec(String(version?.Browser ?? ''))?.[1] ?? 0,
    );
    session = await connect(
      await pageSocketUrl(origin, appId, appOnly, signal),
      signal,
    );
  } catch (error) {
    if (signal.aborted) return 'stopped';
    throw error;
  }
  try {
    if (major >= runtimeConsole) {
      session.on('Runtime.consoleAPICalled', ({ type, args = [] }) =>
        out(line(type, args.map(describe))),
      );
      session.on('Runtime.exceptionThrown', ({ exceptionDetails: e }) =>
        out(line('error', [e?.exception?.description ?? e?.text ?? ''])),
      );
      session.on('Log.entryAdded', ({ entry }) =>
        out(line(entry.level, [entry.text, entry.url ?? ''].filter(Boolean))),
      );
      await session.send('Runtime.enable');
      await session.send('Log.enable').catch(() => {});
    } else {
      session.on('Console.messageAdded', ({ message }) =>
        out(
          line(message.level, [
            message.text,
            ...(message.parameters ?? []).slice(1).map(describe),
          ]),
        ),
      );
      await session.send('Console.enable');
    }
    /** @type {Promise<'stopped'>} */
    const stopped = new Promise((resolve) =>
      signal.aborted
        ? resolve('stopped')
        : signal.addEventListener('abort', () => resolve('stopped'), {
            once: true,
          }),
    );
    // An abort closes the socket too: the stop is what it reports.
    return await Promise.race([stopped, session.closed]).then((why) =>
      signal.aborted ? 'stopped' : why,
    );
  } catch (error) {
    if (signal.aborted) return 'stopped';
    throw error;
  } finally {
    session.close();
  }
}

/**
 * A PNG of the app's page.
 * @type {import('./types.d.ts').TVInspectorModule['screenshot']}
 */
export async function screenshot(origin, { appId, appOnly, signal }) {
  const session = await connect(
    await pageSocketUrl(origin, appId, appOnly, signal),
    signal,
  );
  try {
    const { data } = await session.send('Page.captureScreenshot');
    const png = Buffer.from(String(data ?? ''), 'base64');
    if (png.subarray(1, 4).toString('latin1') !== 'PNG')
      throw new Error('the inspector returned no PNG');
    return png;
  } finally {
    session.close();
  }
}
