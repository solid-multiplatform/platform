// The renderer archive init copies into a new app (cli/renderer-archive.mjs):
// packed again from a source checkout's renderer; in an installed platform,
// whose renderer sits beside it in node_modules, the release's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chmodSync, readFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { scratch } from './helpers.mjs';

const shipped = 'solid-multiplatform-renderer-1.0.0.tgz';

/**
 * The platform (with this module and a release archive) and the renderer
 * side by side under `parent`; returns rendererArchive({ refresh: true })
 * as init calls it, and the platform's vendor/.
 */
function packages(t, parent) {
  const root = scratch(t, {
    [`${parent}/platform/package.json`]: '{ "version": "1.0.0" }',
    [`${parent}/platform/cli/renderer-archive.mjs`]: readFileSync(
      new URL('../../../cli/renderer-archive.mjs', import.meta.url),
    ),
    [`${parent}/platform/vendor/${shipped}`]: 'the release archive',
    [`${parent}/renderer/package.json`]: JSON.stringify({
      name: '@solid-multiplatform/renderer',
      version: '1.0.1',
    }),
    [`${parent}/renderer/dist/webgl/exports/index.js`]: 'export {};\n',
  });
  const platform = path.join(root, parent, 'platform');
  return {
    vendor: path.join(platform, 'vendor'),
    archive: async () => {
      const { rendererArchive } = await import(
        pathToFileURL(path.join(platform, 'cli/renderer-archive.mjs')).href
      );
      return rendererArchive({ refresh: true });
    },
  };
}

test('an installed platform keeps its release archive and writes nothing', { skip: process.platform === 'win32' && 'POSIX modes' }, async (t) => {
  const { vendor, archive } = packages(t, 'node_modules/@solid-multiplatform');
  const before = statSync(path.join(vendor, shipped)).ino;
  // A global install the user cannot write to.
  chmodSync(vendor, 0o555);
  try {
    assert.equal((await archive()).name, shipped);
  } finally {
    chmodSync(vendor, 0o755);
  }
  assert.equal(statSync(path.join(vendor, shipped)).ino, before);
  assert.equal(
    readFileSync(path.join(vendor, shipped), 'utf8'),
    'the release archive',
  );
});

test('a source checkout packs its renderer again', async (t) => {
  const { archive } = packages(t, 'packages');
  assert.equal(
    (await archive()).name,
    'solid-multiplatform-renderer-1.0.1.tgz',
  );
});
