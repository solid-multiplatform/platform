// @ts-check
// The static file server of `solid-platform run` for web, vizio and ps4. It
// listens on localhost unless `--host` asks for a network, and does nothing
// between requests.
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  // Firefox drops a WebVTT track served under another type.
  '.vtt': 'text/vtt; charset=utf-8',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.mpd': 'application/dash+xml',
};

/**
 * Serves `dir` on `host`. Unknown paths without an extension return
 * index.html so client-side routes load.
 * @param {string} dir
 * @param {number} [port] 0 picks a free port
 * @param {string} [host] 127.0.0.1 by default; 0.0.0.0 is every IPv4 network
 * @returns {Promise<{ url: string, port: number, close(): Promise<void> }>}
 */
export function serve(dir, port = 0, host = '127.0.0.1') {
  const base = path.resolve(dir);
  const server = createServer((request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(
        new URL(request.url ?? '/', 'http://localhost').pathname,
      );
    } catch {
      response.writeHead(400).end();
      return;
    }
    let file = path.join(base, pathname);
    if (file !== base && !file.startsWith(base + path.sep)) {
      response.writeHead(403).end();
      return;
    }
    if (existsSync(file) && statSync(file).isDirectory())
      file = path.join(file, 'index.html');
    if (!existsSync(file)) {
      if (path.extname(pathname)) {
        response.writeHead(404).end('Not found');
        return;
      }
      file = path.join(base, 'index.html');
    }
    if (!existsSync(file)) {
      response.writeHead(404).end('Not found');
      return;
    }
    response.writeHead(200, {
      'content-type':
        /** @type {Record<string, string>} */ (types)[
          path.extname(file).toLowerCase()
        ] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    createReadStream(file).pipe(response);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = /** @type {import('node:net').AddressInfo} */ (
        server.address()
      );
      // A server on every network answers on localhost too.
      const shown = ['127.0.0.1', '0.0.0.0', '::'].includes(host)
        ? 'localhost'
        : host.includes(':')
          ? `[${host}]`
          : host;
      resolve({
        url: `http://${shown}:${address.port}/`,
        port: address.port,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
