/**
 * The desktop runtime binds every GL call the renderer makes. A call it
 * does not bind throws, and only where the renderer reaches it: with
 * `generateMipmap` missing, every image drawn at under half its size
 * failed on desktop, and nothing before the desktop build said so.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';

const read = (path: string) =>
  readFileSync(resolve(import.meta.dirname, '../..', path), 'utf8');

test('no GL call of the renderer is unimplemented in the desktop runtime', () => {
  const table = read('host-desktop/native/src/gl/table.rs');
  const bound = new Set(
    Array.from(
      table.matchAll(/^\s+(?:#\[draws\] )?fn (\w+) = /gm),
      (m) => m[1]!,
    ),
  );
  expect(bound.has('texImage2D')).toBe(true);
  // GlContext is the only file that touches the context (table.rs).
  const calls = new Set(
    Array.from(
      read('renderer/webgl/src/core/gl/GlContext.ts').matchAll(
        /\bgl\.([a-z]\w*)\(/g,
      ),
      (m) => m[1]!,
    ),
  );
  expect(calls.has('texImage2D')).toBe(true);
  expect([...calls].filter((name) => !bound.has(name))).toEqual([]);
});
