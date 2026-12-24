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
import { formatHuman, options, parseDuration, run } from '../lib/cli.mjs';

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
