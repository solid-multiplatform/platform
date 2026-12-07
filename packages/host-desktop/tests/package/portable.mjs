import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { packageDesktop } from '../../cli/package.mjs';
import { builtRuntime } from '../../cli/runtime.mjs';
import { angleEnvironment } from '../../native/tests/windowed.mjs';

const mac = process.platform === 'darwin';
const windows = process.platform === 'win32';
const runtime = process.env.SOLID_DESKTOP_RUNTIME ?? builtRuntime;
const scratch = mkdtempSync(path.join(tmpdir(), 'solid-portable-'));
const name = 'solid-packaged';

try {
  const entry = path.join(scratch, 'app.js');
  const asset = path.join(scratch, 'fact.txt');
  writeFileSync(asset, 'relocated');
  writeFileSync(
    entry,
    `
    __solid.readText(__solid.appDir + '/fact.txt', (error, text) => {
      if (error) { console.error(error); __solid.exit(1); return; }
      requestAnimationFrame(() => {
        const gl = __solid.gl;
        gl.clearColor(1, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const pixel = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        print('PORTABLE ' + JSON.stringify({ text, pixel: Array.from(pixel), appDir: __solid.appDir }));
        __solid.exit(0);
      });
    });
  `,
  );
  const outDir = path.join(scratch, 'built here');
  const result = await packageDesktop({
    entry,
    appId: 'solid.test.packaged',
    name,
    version: '1.2.3',
    title: 'Test & <Packaged>',
    runtime,
    outDir,
    assets: [asset],
  });
  const root = mac ? `${name}.app` : name;
  const executable = mac
    ? path.join('Contents', 'MacOS', name)
    : path.join('bin', name + (windows ? '.exe' : ''));
  const resources = mac ? path.join('Contents', 'Resources') : 'resources';
  assert.equal(result.directory, path.join(outDir, root));
  assert.equal(result.executable, path.join(result.directory, executable));
  assert.ok(existsSync(path.join(result.directory, resources, 'app.hbc')));
  assert.ok(!existsSync(path.join(result.directory, resources, 'app.js')));
  if (mac) {
    const plist = path.join(result.directory, 'Contents/Info.plist');
    execFileSync('plutil', ['-lint', plist]);
    assert.match(readFileSync(plist, 'utf8'), /Test &amp; &lt;Packaged&gt;/);
  }
  const moved = path.join(scratch, 'another place');
  mkdirSync(moved);
  execFileSync(
    'tar',
    ['-xzf', path.join('..', 'built here', path.basename(result.archive))],
    { cwd: moved },
  );
  rmSync(outDir, { recursive: true });

  const env = mac || windows ? angleEnvironment(process.argv[2]) : process.env;
  const output = execFileSync(path.join(moved, root, executable), [], {
    cwd: scratch,
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });
  const line = output
    .split(/\r?\n/)
    .find((value) => value.startsWith('PORTABLE '));
  assert.ok(line, output);
  const report = JSON.parse(line.slice('PORTABLE '.length));
  assert.deepEqual(report.pixel, [255, 0, 0, 255]);
  assert.equal(report.text, 'relocated');
  // Compare filesystem identities even when TEMP uses a Windows 8.3 alias.
  assert.equal(
    realpathSync.native(report.appDir),
    realpathSync.native(path.join(moved, root, resources)),
  );
  console.log(
    `Packaged ${process.platform} app found its relocated resources and drew its first frame.`,
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
