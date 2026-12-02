import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('./release.mjs', import.meta.url));

// An archive laid out as `pnpm pack` writes one: package/package.json.
function archive(dir, file, manifest) {
  const staging = mkdtempSync(path.join(tmpdir(), 'release-pkg-'));
  mkdirSync(path.join(staging, 'package'));
  writeFileSync(
    path.join(staging, 'package/package.json'),
    JSON.stringify(manifest),
  );
  execFileSync('tar', ['-czf', path.join(dir, file), '-C', staging, 'package']);
  rmSync(staging, { recursive: true, force: true });
}

test('publishable lists the packed archives that are not private', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  archive(dir, 'a-host-1.0.0.tgz', { name: 'host', private: true });
  archive(dir, 'b-platform-1.0.0.tgz', { name: 'platform' });
  archive(dir, 'c-video-1.0.0.tgz', { name: 'video', private: false });
  writeFileSync(path.join(dir, 'SHA256SUMS'), '');
  const result = spawnSync(process.execPath, [script, 'publishable', dir], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n'), [
    path.join(dir, 'b-platform-1.0.0.tgz'),
    path.join(dir, 'c-video-1.0.0.tgz'),
  ]);
});
