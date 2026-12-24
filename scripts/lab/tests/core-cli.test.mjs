// Option parsing, and lab.mjs end to end without touching a device: help,
// usage errors, unsupported verbs, leases from the command line, and a busy
// device failing fast.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  exec,
  formatHuman,
  integer,
  integers,
  must,
  number,
  options,
  parseDuration,
  run,
} from '../lib/cli.mjs';
import { toolEnv } from '../lib/env.mjs';

const lab = fileURLToPath(new URL('../lab.mjs', import.meta.url));

test('durations', () => {
  assert.equal(parseDuration('20m'), 1_200_000);
  assert.equal(parseDuration('1.5s'), 1500);
  assert.equal(parseDuration('250ms'), 250);
  assert.equal(parseDuration('2h'), 7_200_000);
  assert.equal(parseDuration('30'), 30_000);
  assert.throws(
    () => parseDuration('soon'),
    (e) => e.exitCode === 2,
  );
});

test('options', () => {
  const { opts, rest } = options(
    [
      'a',
      '--seconds',
      '5',
      '--arg=k=v',
      '--arg',
      'x=y',
      '--overflow',
      'b',
      '--',
      '--raw',
    ],
    { seconds: 'number', arg: 'list', overflow: 'boolean' },
  );
  assert.deepEqual(opts, { seconds: 5, arg: ['k=v', 'x=y'], overflow: true });
  assert.deepEqual(rest, ['a', 'b', '--raw']);
  assert.throws(
    () => options(['--nope'], {}),
    (e) => e.exitCode === 2,
  );
  assert.throws(
    () => options(['--seconds'], { seconds: 'number' }),
    (e) => e.exitCode === 2,
  );
  assert.throws(
    () => options(['--seconds', 'x'], { seconds: 'number' }),
    (e) => e.exitCode === 2,
  );
  assert.throws(
    () => options(['--seconds', ''], { seconds: 'number' }),
    (e) => e.exitCode === 2,
  );
  // A negative number is a positional (wheel 10 10 -3), not an option.
  assert.deepEqual(options(['10', '-3'], {}).rest, ['10', '-3']);
});

test('numbers from arguments are usage errors, never NaN', () => {
  assert.equal(integer('-4', 'dy'), -4);
  for (const bad of ['4.5', 'x', '', undefined])
    assert.throws(
      () => integer(bad, 'x'),
      (e) => e.exitCode === 2 && /x must be a whole number/.test(e.message),
    );
  assert.deepEqual(
    integers(['1', '2', '3', '4'], ['x1', 'y1', 'x2', 'y2', 'ms'], {
      ms: '300',
    }),
    [1, 2, 3, 4, 300],
  );
  // swipe 1 2 3: y2 is missing.
  assert.throws(
    () => integers(['1', '2', '3'], ['x1', 'y1', 'x2', 'y2']),
    (e) => e.exitCode === 2 && /y2/.test(e.message),
  );
  assert.throws(
    () => integers(['1', '2', '3'], ['x', 'y']),
    (e) => e.exitCode === 2,
  );
  assert.equal(number('0.5', 'seconds', 0.001), 0.5);
  for (const bad of ['abc', '0', '-1', 'Infinity', undefined])
    assert.throws(
      () => number(bad, 'seconds', 0.001, 600),
      (e) => e.exitCode === 2,
    );
});

test('exec waits without blocking; must fails with the output', async () => {
  assert.equal((await exec('/nonexistent/program')).code, 127);
  const echoed = await exec('cat', [], { input: 'through stdin' });
  assert.deepEqual([echoed.code, echoed.stdout], [0, 'through stdin']);
  const bytes = await exec('printf', ['\\x89PNG'], { binary: true });
  assert.ok(Buffer.isBuffer(bytes.stdout) && bytes.stdout[0] === 0x89);
  assert.equal((await exec('sleep', ['5'], { timeout: 100 })).code, 124);
  await assert.rejects(
    must('sh', ['-c', 'echo bad >&2; exit 3']),
    (e) => e.exitCode === 1 && /bad/.test(e.message),
  );
});

test('child processes get the tools and none of the device file', () => {
  const env = toolEnv(
    { PATH: '/usr/bin', ANDROID_SERIAL: 'x', HOME: '/h' },
    '/h',
  );
  assert.equal(env.ANDROID_SERIAL, undefined);
  assert.match(env.PATH, /\/usr\/bin$/);
  assert.equal(env.JAVA_HOME, '/usr/lib/jvm/java-21-openjdk');
  assert.equal(env.ANDROID_HOME, '/h/Android/Sdk');
});

test('human output and child processes', () => {
  assert.equal(
    formatHuman({ a: 1, b: 'x', c: { d: [1, 2] }, skip: undefined }),
    'a: 1\nb: x\nc: {"d":[1,2]}',
  );
  assert.match(
    formatHuman({ long: { text: 'y'.repeat(120) } }),
    /^long:\n {2}\{\n/,
  );
  const echo = run('sh', ['-c', 'echo out; echo err >&2; exit 3']);
  assert.deepEqual(echo, { code: 3, stdout: 'out\n', stderr: 'err\n' });
  assert.equal(run('/nonexistent/tool').code, 127);
});

function labRun(home, args, agent = 'test-agent') {
  const result = spawnSync(process.execPath, [lab, ...args], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LAB_HOME: home,
      LAB_AGENT: agent,
      SMP_DEVICE_ENV: path.join(home, 'no-device-file'),
    },
  });
  return {
    code: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    json: () => JSON.parse(result.stdout),
  };
}

test('lab.mjs commands and exit codes', (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'lab-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const help = labRun(home, ['help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Targets: roku, phone, tv, desktop, windows/);
  assert.match(labRun(home, ['roku', 'help']).stdout, /tap\s+unsupported/);
  // A target's own verbs are listed after the shared ones.
  const phoneHelp = labRun(home, ['phone', 'help']).stdout;
  for (const verb of [
    'rotate',
    'cutout',
    'nav',
    'ime',
    'insets',
    'fontscale',
    'dark',
  ])
    assert.match(phoneHelp, new RegExp(`\\n  ${verb}\\b`), `phone ${verb}`);
  assert.match(labRun(home, ['tv', 'help']).stdout, /rotate\s+unsupported/);
  const desktopHelp = labRun(home, ['desktop', 'help'], 'agent-d').stdout;
  assert.match(desktopHelp, /device desktop-agent-d/);
  assert.match(desktopHelp, /\n {2}resize /);
  assert.match(desktopHelp, /\n {2}wheel /);
  assert.equal(labRun(home, ['nosuch']).code, 2);
  assert.equal(labRun(home, ['roku', 'frobnicate']).code, 2);

  const tap = labRun(home, ['roku', 'tap', '10', '20', '--json']);
  assert.equal(tap.code, 3);
  assert.deepEqual(tap.json(), {
    unsupported: true,
    target: 'roku',
    verb: 'tap',
  });

  const build = labRun(home, ['roku', 'build', path.join(home, 'no-app')]);
  assert.equal(build.code, 2);
  assert.match(build.stderr, /has no solid-platform config/);

  // No device file: the verb fails before any network request.
  const status = labRun(home, ['roku', 'status']);
  assert.equal(status.code, 1);
  assert.match(status.stderr, /ROKU_DEV_IP/);

  const held = labRun(
    home,
    ['lease', 'acquire', 'roku', '--ttl', '5m', '--json'],
    'holder',
  );
  assert.equal(held.code, 0, held.stderr);
  assert.equal(held.json().agent, 'holder');
  const busy = labRun(
    home,
    ['roku', 'status', '--wait', '0', '--json'],
    'other',
  );
  assert.equal(busy.code, 4);
  assert.equal(busy.json().holder.agent, 'holder');
  assert.match(busy.stderr, /roku is busy: held by holder/);

  const devices = labRun(home, ['devices', '--json']);
  const roku = devices.json().devices.find((d) => d.target === 'roku');
  assert.equal(roku.available, true);
  assert.equal(roku.holder.agent, 'holder');
  const leases = labRun(home, ['lease', 'status', '--json']).json().leases;
  assert.equal(leases.roku.holder.agent, 'holder');

  assert.equal(
    labRun(home, ['lease', 'release', 'roku', '--json'], 'other').json()
      .released,
    false,
  );
  assert.equal(labRun(home, ['lease', 'renew', 'roku'], 'other').code, 1);
  assert.equal(labRun(home, ['lease', 'renew', 'roku'], 'holder').code, 0);
  assert.equal(
    labRun(home, ['lease', 'release', 'roku', '--json'], 'holder').json()
      .released,
    true,
  );
  assert.equal(
    labRun(home, ['lease', 'status', 'roku', '--json']).json().leases.roku
      .holder,
    null,
  );
});

test("doctor checks every target's toolchain", (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'lab-doctor-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const doctor = labRun(home, ['doctor', '--no-devices', '--json']).json();
  const byTarget = Object.fromEntries(
    doctor.targets.map((entry) => [entry.target, entry]),
  );
  const names = (target) => byTarget[target].checks.map((c) => c.name);
  assert.deepEqual(Object.keys(byTarget), [
    'roku',
    'phone',
    'tv',
    'desktop',
    'windows',
  ]);
  // No device file here: the Roku is not ready.
  assert.equal(byTarget.roku.ready, false);
  for (const name of ['adb', 'emulator', 'system image', 'kvm', 'jdk 21'])
    assert.ok(names('phone').includes(name), `phone ${name}`);
  for (const name of ['Xvfb', 'openbox', 'xdotool', 'cargo', 'hermes source'])
    assert.ok(names('desktop').includes(name), `desktop ${name}`);
  for (const name of ['virsh', 'domain', 'ssh', 'gh'])
    assert.ok(names('windows').includes(name), `windows ${name}`);
});
