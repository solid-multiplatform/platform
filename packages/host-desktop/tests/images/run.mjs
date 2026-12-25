// Bundles app.tsx, puts the image fixtures next to it and runs it in the
// runtime. Needs a display for the window; tests/run.sh gives it a virtual
// one. SOLID_DESKTOP_RUNTIME names another runtime than this checkout's
// build. Exits with the runtime's status.
//
//   xvfb-run -a node tests/images/run.mjs
import path from 'node:path';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { bundle, defaultRuntime } from '../../cli/bundle.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = mkdtempSync(path.join(tmpdir(), 'solid-desktop-images-'));
const fixtures = path.join(out, 'fixtures');
cpSync(path.resolve(here, '../../native/tests/fixtures'), fixtures, {
  recursive: true,
});
// A GIF 0 pixels wide, and a PNG cut short.
const empty = readFileSync(path.join(fixtures, 'two-frames.gif'));
empty.writeUInt16LE(0, 6);
writeFileSync(path.join(fixtures, 'empty.gif'), empty);
const whole = readFileSync(path.join(fixtures, 'quadrants.png'));
writeFileSync(path.join(fixtures, 'broken.png'), whole.subarray(0, 9000));

const script = await bundle({
  entry: path.join(here, 'app.tsx'),
  outfile: path.join(out, 'images.js'),
});
const result = spawnSync(
  process.env.SOLID_DESKTOP_RUNTIME ?? defaultRuntime,
  [script],
  {
    // Not the user's session: SDL and the host ask the buses for services.
    env: {
      ...process.env,
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/solid-desktop-test',
      DBUS_SYSTEM_BUS_ADDRESS: 'unix:path=/nonexistent/solid-desktop-test',
    },
    stdio: 'inherit',
    timeout: 60000,
  },
);
rmSync(out, { recursive: true });
process.exit(result.status ?? 1);
