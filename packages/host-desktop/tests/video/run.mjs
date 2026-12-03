// Linux: xvfb-run -a node packages/host-desktop/tests/video/run.mjs
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '../../cli/bundle.mjs';
import { builtRuntime } from '../../cli/runtime.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const runtime = process.env.SOLID_DESKTOP_RUNTIME ?? builtRuntime;
const scratch = mkdtempSync(path.join(tmpdir(), 'solid-libmpv-'));
const env = { ...process.env, SOLID_DESKTOP_TEST: '1' };
try {
  const media = path.resolve(here, '../../../video/tests/media/green.webm');
  const nativeTest = path.resolve(here, '../../native/tests/mpv.js');
  execFileSync(runtime, ['--headless', nativeTest, media], {
    env,
    stdio: 'inherit',
    timeout: 30_000,
  });
  const script = path.join(scratch, 'app.js');
  copyFileSync(media, path.join(scratch, 'green.webm'));
  await bundle({ entry: path.join(here, 'app.tsx'), outfile: script });
  execFileSync(runtime, [script], { env, stdio: 'inherit', timeout: 30_000 });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
