// The build lock (cli/build.mjs): one build per target at a time, a lock
// whose process is gone is taken over, and Ctrl+C releases it.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { runCli } from '../../../cli/cli.mjs';
import { cliMain, stubbedApp } from './helpers.mjs';

const posix = process.platform === 'win32' && 'needs a POSIX shell';
const lockOf = (root) => path.join(root, 'targets/web/.solid-build.lock');

/** A lock in targets/web as another process left it. */
function leaveLock(root, pid) {
  mkdirSync(lockOf(root), { recursive: true });
  if (pid !== undefined) writeFileSync(path.join(lockOf(root), 'pid'), pid);
}

test('a lock whose process has exited is taken over with one line', { skip: posix }, (t) => {
  const app = stubbedApp(t);
  // The id of a process that has run and exited.
  const exited = spawnSync(process.execPath, ['-e', '']).pid;
  leaveLock(app.root, String(exited));
  const result = app.run('build', 'web');
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trim().split('\n');
  assert.deepEqual(
    lines.filter((line) => line.includes('.solid-build.lock')),
    [
      `Removed targets/web/.solid-build.lock: pid ${exited} is no longer running.`,
    ],
  );
  assert.equal(existsSync(lockOf(app.root)), false);
});

test('a lock a running process holds stops the build, naming the process', async (t) => {
  const app = stubbedApp(t);
  leaveLock(app.root, String(process.pid));
  const err = [];
  const code = await runCli(['build', 'web'], {
    root: app.root,
    err: (line) => err.push(line),
  });
  assert.equal(code, 1);
  assert.deepEqual(err, [
    `Build already active (pid ${process.pid}): targets/web/.solid-build.lock. Wait for it to end, or stop it.`,
  ]);
  // Still the other process's lock.
  assert.ok(existsSync(path.join(lockOf(app.root), 'pid')));
});

test('a lock without a process id is taken over only once it is old', { skip: posix }, (t) => {
  const app = stubbedApp(t);
  // Just made: its process is about to write its id.
  leaveLock(app.root);
  const young = app.run('build', 'web');
  assert.equal(young.status, 1);
  assert.match(young.stderr, /^Build already active: targets\/web\/\.solid-build\.lock\./);
  // Left by a CLI from before the id, or by a process killed in between.
  const minuteAgo = new Date(Date.now() - 60_000);
  utimesSync(lockOf(app.root), minuteAgo, minuteAgo);
  const old = app.run('build', 'web');
  assert.equal(old.status, 0, old.stderr);
  assert.match(
    old.stdout,
    /^Removed targets\/web\/\.solid-build\.lock: an interrupted build left it\.$/m,
  );
  assert.equal(existsSync(lockOf(app.root)), false);
});

test('Ctrl+C on dev web stops the server, releases the lock and exits 130', { skip: posix, timeout: 30_000 }, async (t) => {
  const app = stubbedApp(t);
  // Its own process group, as a terminal's foreground job is: Ctrl+C
  // signals the whole group, the CLI and the server it waits for.
  const child = spawn(process.execPath, [cliMain, 'dev', 'web'], {
    cwd: app.root,
    env: app.env,
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (data) => (stderr += data));
  const exited = new Promise((resolve) =>
    child.once('exit', (code, signal) => resolve({ code, signal })),
  );
  while (!existsSync(app.env.STUB_DEV))
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(existsSync(path.join(lockOf(app.root), 'pid')));
  process.kill(-child.pid, 'SIGINT');
  assert.deepEqual(await exited, { code: 130, signal: null });
  assert.equal(stderr.trim(), 'Stopped (SIGINT).');
  assert.equal(existsSync(lockOf(app.root)), false);
});

test('a second Ctrl+C ends a dev session that does not stop', { skip: posix, timeout: 30_000 }, async (t) => {
  const app = stubbedApp(t, {
    'solid-platform.config.json': JSON.stringify({
      id: 'com.example.demo',
      name: 'demo-app',
      targets: ['android'],
    }),
  });
  assert.equal(app.run('add', 'target', 'android').status, 0);
  // A NativeScript that ignores the stop the dev session sends it.
  const started = path.join(app.root, 'ns-started');
  const ns = path.join(app.root, 'targets/android/node_modules/nativescript');
  mkdirSync(path.join(ns, 'bin'), { recursive: true });
  writeFileSync(path.join(ns, 'package.json'), '{ "name": "nativescript" }');
  writeFileSync(
    path.join(ns, 'bin/tns'),
    `for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => {});\nrequire('fs').writeFileSync(${JSON.stringify(started)}, '');\nsetTimeout(() => {}, 60_000);\n`,
  );
  const child = spawn(process.execPath, [cliMain, 'dev', 'android'], {
    cwd: app.root,
    env: app.env,
    detached: true,
    stdio: 'ignore',
  });
  t.after(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // The group has ended.
    }
  });
  const exited = new Promise((resolve) =>
    child.once('exit', (code, signal) => resolve({ code, signal })),
  );
  while (!existsSync(started))
    await new Promise((resolve) => setTimeout(resolve, 20));
  process.kill(-child.pid, 'SIGINT');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(child.exitCode, null);
  process.kill(child.pid, 'SIGINT');
  assert.deepEqual(await exited, { code: null, signal: 'SIGINT' });
});
