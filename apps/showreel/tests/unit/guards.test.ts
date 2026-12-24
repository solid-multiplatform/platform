/**
 * The app's own rules (design 4.1, 4.4), checked in its source: screens
 * place things by layout, never by numbers or by platform; one container is
 * told not to scroll; nothing is named after a framework component.
 */
import * as v from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../../src');

function files(dir: string): string[] {
  return readdirSync(join(src, dir), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => join(src, dir, name));
}

interface Hit {
  file: string;
  line: number;
  text: string;
}

function scan(dirs: readonly string[], pattern: RegExp): Hit[] {
  const hits: Hit[] = [];
  for (const dir of dirs)
    for (const file of files(dir))
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((text, i) => {
          if (pattern.test(text))
            hits.push({
              file: relative(src, file),
              line: i + 1,
              text: text.trim(),
            });
        });
  return hits;
}

/**
 * Literal positions and sizes the design allows, as `file:line` (none yet).
 * Each entry says why where it is added.
 */
const literalAllowed: readonly string[] = [];

v.test('no literal position or size in the shell, screens or labs', () => {
  const hits = scan(
    ['shell', 'screens', 'labs'],
    /\b(x|y|width|height)=\{?-?[0-9]/,
  );
  v.expect(
    hits.filter((hit) => !literalAllowed.includes(hit.file + ':' + hit.line)),
  ).toEqual([]);
});

v.test('screens and shell read neither the viewport nor the platform', () => {
  const targets =
    /(['"])(roku|ios|android|android-tv|apple-tv|tizen|webos|vizio|ps4|desktop|web|linux|windows|macos)\1/;
  v.expect(scan(['screens', 'shell'], /\bviewport\(|\bsupports\(/)).toEqual([]);
  v.expect(scan(['screens', 'shell'], targets)).toEqual([]);
  v.expect(
    scan(['screens', 'shell'], /\.target\b|\bgetCapabilities\b/),
  ).toEqual([]);
});

v.test('only the shell turns scrolling off', () => {
  // The Screen and the frame inside it hold the chrome and the outlet, both
  // sized to fit; everything a route shows scrolls (RouteScroller).
  const hits = scan(['.'], /scroll=["{']*none/);
  v.expect(hits.map((hit) => hit.file).sort()).toEqual([
    'shell/Frame.tsx',
    'shell/Frame.tsx',
    'shell/Shell.tsx',
  ]);
});

v.test('no file is named after a framework component', () => {
  const named = files('.').filter((file) =>
    /^(Button|Screen)/.test(basename(file)),
  );
  v.expect(named).toEqual([]);
});

v.test('the source uses only glyphs the font atlases have', () => {
  // Printable ASCII and ’ “ ” (design I9): a character outside the atlas
  // draws as nothing on the MSDF targets.
  v.expect(scan(['.'], /[^\t\r\x20-\x7e\u2019\u201c\u201d]/)).toEqual([]);
});
