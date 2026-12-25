// `package roku`, the build's size warning, the signing variable in doctor
// and `certify roku`, against a faked Roku. No device is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { cliMain, config, machine, scratch } from './helpers.mjs';

const budget = 4 * 1024 * 1024;
const dist = '/app/targets/roku/dist-roku';
const manifest =
  'title=demo-app\nmajor_version=1\nminor_version=2\nbuild_version=00003\nui_resolutions=fhd\n';
const signed = Buffer.from('PKG-signed-bytes');

function rokuMachine({ size = 300_000, sign, ...extra } = {}) {
  const device = [];
  const written = [];
  const m = machine({
    env: {
      ROKU_DEV_IP: '192.0.2.44',
      ROKU_DEV_PASSWORD: 'sentinel-dev-password',
      ROKU_SIGNING_PASSWORD: 'sentinel-signing',
    },
    dirs: { [dist]: ['bundle', 'pkg-dir', 'solid-multiplatform.zip'] },
    readFile: (file) => {
      assert.equal(file, dist + '/pkg-dir/manifest');
      return manifest;
    },
    fileSize: (file) =>
      file === dist + '/solid-multiplatform.zip' ? size : undefined,
    writeFile: (file, data) => written.push([file, data]),
    rokuDevice: {
      rokuDevice: (env) => {
        if (!env.ROKU_DEV_IP || !env.ROKU_DEV_PASSWORD)
          throw new Error(
            'Set ROKU_DEV_IP and ROKU_DEV_PASSWORD to reach a Roku in developer mode.',
          );
        return { ip: env.ROKU_DEV_IP };
      },
      sideload: async (_, zip) => void device.push(['sideload', zip]),
      signPackage: async (_, options) => {
        device.push(['sign', options]);
        return sign ? sign(options) : signed;
      },
    },
    ...extra,
  });
  return Object.assign(m, { device, written });
}

test('package roku builds, sideloads, signs on the device and writes the .pkg', async () => {
  const m = rokuMachine();
  assert.equal(await m.cli('package', 'roku'), 0);
  assert.deepEqual(m.calls, [['build', 'roku', { dev: false }]]);
  assert.deepEqual(m.device, [
    ['sideload', dist + '/solid-multiplatform.zip'],
    ['sign', { appName: 'demo-app-1.2.3', password: 'sentinel-signing' }],
  ]);
  assert.deepEqual(m.written, [
    ['/app/targets/roku/dist-package/demo-app-1.2.3.pkg', signed],
  ]);
  assert.deepEqual(m.out, [
    `Signed package: targets/roku/dist-package/demo-app-1.2.3.pkg (version 1.2.3, ${signed.length} bytes)`,
  ]);
  // It says, before it does, that the developer slot is replaced.
  assert.deepEqual(m.err, [
    'Packaging installs this build in the Roku developer slot, replacing the app that is there.',
  ]);
  assert.doesNotMatch(m.text(), /sentinel|192\.0\.2\.44/);
});

test('the signing password never appears, also when the device echoes it', async () => {
  // A variable whose name the output filter does not know as a secret.
  const m = rokuMachine({
    config: config({ signing: { roku: { passwordEnv: 'MY_ROKU_KEY' } } }),
    env: {
      ROKU_DEV_IP: '192.0.2.44',
      ROKU_DEV_PASSWORD: 'sentinel-dev-password',
      MY_ROKU_KEY: 'hunter2-roku',
    },
    sign: ({ password }) => {
      throw new Error(`The Roku reported: key rejected for ${password}`);
    },
  });
  assert.equal(await m.cli('package', 'roku'), 1);
  assert.equal(m.device[1][1].password, 'hunter2-roku');
  assert.deepEqual(
    m.err.at(-1),
    'Signing failed: The Roku reported: key rejected for [hidden]',
  );
  assert.doesNotMatch(m.text(), /hunter2-roku/);
  assert.deepEqual(m.written, []);
});

test('package roku without the signing password stops before building', async () => {
  const m = rokuMachine({
    env: {
      ROKU_DEV_IP: '192.0.2.44',
      ROKU_DEV_PASSWORD: 'sentinel-dev-password',
    },
  });
  assert.equal(await m.cli('package', 'roku'), 1);
  assert.deepEqual(m.err, [
    "Set ROKU_SIGNING_PASSWORD to the password of the Roku's signing key to package roku.",
  ]);
  assert.deepEqual(m.calls, []);
  assert.deepEqual(m.device, []);

  // An empty `passwordEnv` is unset: the default variable is named.
  const empty = rokuMachine({
    config: config({ signing: { roku: { passwordEnv: '' } } }),
    env: {
      ROKU_DEV_IP: '192.0.2.44',
      ROKU_DEV_PASSWORD: 'sentinel-dev-password',
    },
  });
  assert.equal(await empty.cli('package', 'roku'), 1);
  assert.deepEqual(empty.err, m.err);

  const noDevice = rokuMachine({
    env: { ROKU_SIGNING_PASSWORD: 'sentinel-signing' },
  });
  assert.equal(await noDevice.cli('package', 'roku'), 1);
  assert.match(noDevice.err[0], /^Set ROKU_DEV_IP and ROKU_DEV_PASSWORD/);
  assert.deepEqual(noDevice.calls, []);
});

test('an over-budget ZIP fails package and only warns in build', async () => {
  const over = rokuMachine({ size: budget + 1 });
  assert.equal(await over.cli('package', 'roku'), 1);
  assert.deepEqual(over.err, [
    `Not packaged: targets/roku/dist-roku/solid-multiplatform.zip is ${budget + 1} bytes (4.00 MiB), over the Roku package budget of ${budget} bytes (4.00 MiB).`,
  ]);
  assert.deepEqual(over.device, []);
  assert.deepEqual(over.written, []);

  const built = rokuMachine({ size: budget + 1 });
  assert.equal(await built.cli('build', 'roku'), 0);
  assert.deepEqual(built.calls, [['build', 'roku', { dev: false }]]);
  assert.deepEqual(built.err, [
    `Warning: targets/roku/dist-roku/solid-multiplatform.zip is ${budget + 1} bytes (4.00 MiB), over the Roku package budget of ${budget} bytes (4.00 MiB); \`solid-platform package roku\` refuses it.`,
  ]);

  const atBudget = rokuMachine({ size: budget });
  assert.equal(await atBudget.cli('build', 'roku'), 0);
  assert.deepEqual(atBudget.err, []);
  assert.equal(await atBudget.cli('package', 'roku'), 0);
});

test('doctor says whether the signing variable is set, never its value', async () => {
  const set = machine({
    tools: ['corepack', 'python3'],
    env: { ROKU_SIGNING_PASSWORD: 'sentinel-signing' },
  });
  assert.equal(await set.cli('doctor', 'roku'), 0);
  assert.ok(
    set.out.some((line) => /^ok +roku +ROKU_SIGNING_PASSWORD +set$/.test(line)),
    set.out.join('\n'),
  );
  assert.doesNotMatch(set.text(), /sentinel/);

  const named = machine({
    tools: ['corepack', 'python3'],
    config: config({ signing: { roku: { passwordEnv: 'MY_ROKU_KEY' } } }),
  });
  assert.equal(await named.cli('doctor', 'roku'), 0);
  assert.ok(
    named.out.some((line) =>
      /^missing +roku +MY_ROKU_KEY +not set; package needs/.test(line),
    ),
    named.out.join('\n'),
  );
});

test('certify roku fails a metrics file that measures nothing', (t) => {
  const dir = scratch(t, {
    'empty.json': '{}',
    'good.json': JSON.stringify({
      launchMs: 9000,
      sceneSwitchMs: 800,
      keyResponseMs: 120,
      packageBytes: 300_000,
    }),
  });
  const certify = (file) =>
    spawnSync(
      process.execPath,
      [cliMain, 'certify', 'roku', path.join(dir, file)],
      {
        cwd: dir,
        encoding: 'utf8',
      },
    );
  const empty = certify('empty.json');
  assert.equal(empty.status, 1, empty.stderr);
  const result = JSON.parse(empty.stdout);
  assert.equal(result.pass, false);
  assert.deepEqual(
    result.failures.map((failure) => [failure.metric, failure.reason]),
    [
      ['launchMs', 'missing'],
      ['sceneSwitchMs', 'missing'],
      ['keyResponseMs', 'missing'],
      ['packageBytes', 'missing'],
    ],
  );
  const good = certify('good.json');
  assert.equal(good.status, 0, good.stderr);
  assert.equal(JSON.parse(good.stdout).pass, true);
});
