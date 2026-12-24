/**
 * The streaming fixtures over HTTP: in the browser tests as a Vite plugin,
 * and for a device on its own:
 *
 *   node packages/video/tests/media/server.mjs --port 8090
 *
 * Every URL is under `/__video/`:
 *
 * - `/__video/<file>`: a file of this directory (`stream/master.m3u8`,
 *   `audio.webm`), with its content type and byte ranges.
 * - `/__video/hls`: the VOD master at a URL without an extension.
 * - `/__video/sibling/main/master.m3u8`: the VOD master whose audio
 *   playlists sit in a sibling directory, list segments in a third one, and
 *   whose video playlist URL answers 302.
 * - `/__video/live/master.m3u8?session=<id>[&window=<n>]`: a live stream
 *   over the VOD segments, a window of 4 (or `n`, up to 60) one-second
 *   segments that moves with the clock from the session's first request,
 *   with no end.
 * - `/__video/stats?session=<id>`: the playlist and segment requests of a
 *   session so far.
 * - `/__video/status/<code>[/<anything>]`: an empty response with that HTTP
 *   status (`/__video/status/404/master.m3u8`).
 * - `/__video/outage?session=<id>&fail=<n|all|0>`: the session's next `n`
 *   segment requests, or all of them until `fail=0` heals it, answer 503.
 *
 * A playlist asked for with `?session=<id>` carries it on to every URL it
 * lists, so that each request of a session is counted.
 */
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PREFIX = '/__video/';
const WINDOW = 4;
// The VOD segments the live window cycles through: one second each.
const LOOP = 60;
const TYPES = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.mpd': 'application/dash+xml',
  '.m4s': 'video/iso.segment',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.vtt': 'text/vtt',
};
const LIVE = ['video', 'audio-en', 'audio-fr'];

const text = (file) => readFileSync(join(ROOT, file), 'utf8');

// A media playlist's init segment and segments, in order.
function parse(file) {
  const lines = text(file).split('\n');
  const map = /URI="([^"]+)"/.exec(
    lines.find((line) => line.startsWith('#EXT-X-MAP')) ?? '',
  )?.[1];
  const segments = [];
  lines.forEach((line, i) => {
    if (line.startsWith('#EXTINF:'))
      segments.push({ duration: line.slice(8), uri: lines[i + 1] });
  });
  return { map, segments: segments.slice(0, LOOP) };
}

// Every URI of a playlist through `to`: the lines that are URIs, and the
// URI attributes of tags.
function rewrite(playlist, to) {
  return playlist
    .split('\n')
    .map((line) =>
      line.startsWith('#')
        ? line.replace(/URI="([^"]+)"/g, (_, uri) => `URI="${to(uri)}"`)
        : line.trim()
          ? to(line)
          : line,
    )
    .join('\n');
}

const withSession = (uri, session) =>
  session ? uri + (uri.includes('?') ? '&' : '?') + 'session=' + session : uri;

function livePlaylist(name, session, elapsed, window = WINDOW) {
  const { map, segments } = parse(`stream/${name}.m3u8`);
  const head = Math.floor(elapsed);
  const at = (uri) => withSession('/__video/stream/' + uri, session);
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-TARGETDURATION:1',
    '#EXT-X-MEDIA-SEQUENCE:' + head,
    // Each pass over the VOD segments starts their timestamps again.
    '#EXT-X-DISCONTINUITY-SEQUENCE:' + Math.floor(head / LOOP),
    `#EXT-X-MAP:URI="${at(map)}"`,
  ];
  for (let i = head; i < head + window; i++) {
    if (i > head && i % LOOP === 0) lines.push('#EXT-X-DISCONTINUITY');
    const segment = segments[i % LOOP];
    lines.push('#EXTINF:' + segment.duration, at(segment.uri));
  }
  return lines.join('\n') + '\n';
}

function liveMaster(session) {
  const at = (uri) => withSession(uri, session);
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="1",URI="${at('audio-en.m3u8')}"`,
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Français",LANGUAGE="fr",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="1",URI="${at('audio-fr.m3u8')}"`,
    '#EXT-X-STREAM-INF:BANDWIDTH=21000,RESOLUTION=160x90,FRAME-RATE=10.000,CODECS="vp09.00.10.08,opus",AUDIO="audio"',
    at('video.m3u8'),
    '',
  ].join('\n');
}

/** The request handler, for `node:http` or a Connect middleware stack. */
export function createHandler() {
  const sessions = new Map();
  const session = (id) => {
    let entry = sessions.get(id);
    if (!entry)
      sessions.set(
        id,
        (entry = {
          start: Date.now(),
          playlists: 0,
          segments: 0,
          // Segment requests still to fail: a count, or Infinity.
          outage: 0,
          failed: 0,
          // The live window, in segments.
          window: WINDOW,
          log: [],
        }),
      );
    return entry;
  };

  return function handle(req, res, next) {
    const url = new URL(req.url ?? '/', 'http://fixtures.invalid');
    if (!url.pathname.startsWith(PREFIX)) {
      if (next) return next();
      return send(res, 404, 'text/plain', 'Not found');
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD');
      res.statusCode = 204;
      return res.end();
    }
    const path = url.pathname.slice(PREFIX.length);
    const id = url.searchParams.get('session');

    if (path === 'stats') {
      const entry = id && sessions.get(id);
      return send(
        res,
        200,
        'application/json',
        JSON.stringify(
          entry ?? { playlists: 0, segments: 0, failed: 0, log: [] },
        ),
      );
    }
    const status = /^status\/(\d{3})(\/|$)/.exec(path);
    if (status) return send(res, Number(status[1]), 'text/plain', '');
    if (path === 'outage' && id) {
      const fail = url.searchParams.get('fail');
      session(id).outage = fail === 'all' ? Infinity : Number(fail) || 0;
      return send(res, 204, 'text/plain', '');
    }

    let elapsed = 0;
    if (id) {
      const entry = session(id);
      elapsed = (Date.now() - entry.start) / 1000;
      const kind =
        path.endsWith('.m3u8') || path === 'hls' ? 'playlists' : 'segments';
      entry[kind]++;
      entry.log.push({
        at: Math.round(elapsed * 1000),
        path,
        token: req.headers['x-fixture-token'] ?? null,
      });
      if (kind === 'segments' && entry.outage > 0) {
        entry.outage--;
        entry.failed++;
        return send(res, 503, 'text/plain', 'Service unavailable');
      }
    }
    const playlist = (body) =>
      send(
        res,
        200,
        TYPES['.m3u8'],
        id ? rewrite(body, (uri) => withSession(uri, id)) : body,
      );

    if (path === 'hls')
      return playlist(
        rewrite(text('stream/master.m3u8'), (uri) => '/__video/stream/' + uri),
      );
    if (path === 'sibling/main/master.m3u8')
      return playlist(
        rewrite(text('stream/master.m3u8'), (uri) =>
          uri.startsWith('audio-')
            ? '../audio/' + uri.slice('audio-'.length)
            : uri === 'video.m3u8'
              ? '../video/index.m3u8'
              : '/__video/stream/' + uri,
        ),
      );
    const sibling = /^sibling\/audio\/(en|fr)\.m3u8$/.exec(path);
    if (sibling)
      return playlist(
        rewrite(
          text(`stream/audio-${sibling[1]}.m3u8`),
          (uri) => '../../stream/' + uri,
        ),
      );
    if (path === 'sibling/video/index.m3u8') {
      res.statusCode = 302;
      res.setHeader('Location', withSession('/__video/stream/video.m3u8', id));
      return res.end();
    }
    if (path === 'live/master.m3u8') {
      const window = Number(url.searchParams.get('window'));
      if (id && window > 0) session(id).window = Math.min(window, LOOP);
      return send(res, 200, TYPES['.m3u8'], liveMaster(id));
    }
    const live = /^live\/([a-z-]+)\.m3u8$/.exec(path);
    if (live && LIVE.includes(live[1]))
      return send(
        res,
        200,
        TYPES['.m3u8'],
        livePlaylist(live[1], id, elapsed, id ? session(id).window : WINDOW),
      );

    const file = join(ROOT, path);
    if (relative(ROOT, file).split(sep).includes('..'))
      return send(res, 403, 'text/plain', 'Forbidden');
    let stat;
    try {
      stat = statSync(file);
    } catch {
      return send(res, 404, 'text/plain', 'Not found');
    }
    if (!stat.isFile()) return send(res, 404, 'text/plain', 'Not found');
    if (extname(file) === '.m3u8') return playlist(readFileSync(file, 'utf8'));
    const type =
      extname(file) === '.webm' && path.startsWith('audio')
        ? 'audio/webm'
        : (TYPES[extname(file)] ?? 'application/octet-stream');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', type);
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    let start = 0;
    let end = stat.size - 1;
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(end, Number(range[2]));
      } else start = Math.max(0, stat.size - Number(range[2]));
      if (start > end) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${stat.size}`);
        return res.end();
      }
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    } else res.statusCode = 200;
    res.setHeader('Content-Length', end - start + 1);
    if (req.method === 'HEAD') return res.end();
    createReadStream(file, { start, end }).pipe(res);
  };
}

function send(res, status, type, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

/** The fixtures in a Vite (or Vitest) dev server. */
export function videoFixtures() {
  return {
    name: 'video-fixtures',
    configureServer(server) {
      server.middlewares.use(createHandler());
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const option = (name, fallback) => {
    const at = process.argv.indexOf('--' + name);
    return at > 0 ? process.argv[at + 1] : fallback;
  };
  const port = Number(option('port', 8090));
  const host = option('host', '127.0.0.1');
  const handle = createHandler();
  createServer((req, res) => handle(req, res)).listen(port, host, () =>
    console.log(`video fixtures on http://${host}:${port}${PREFIX}`),
  );
}
