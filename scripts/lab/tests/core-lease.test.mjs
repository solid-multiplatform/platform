// Leases across real processes: waiting, FIFO order, reclaiming from a dead
// holder and after a TTL, failing fast, and verbs inside an agent's lease.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  acquire,
  clean,
  inspect,
  processAlive,
  processStart,
  release,
  renew,
} from '../lib/lease.mjs';

const child = fileURLToPath(new URL('core-lease-child.mjs', import.meta.url));

function home(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lab-lease-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A lease client process; `next(event)` resolves with its next such event. */
function client(t, dir, agent, hold, wait) {
  const args = [child, dir, 'dev', agent, String(hold)];
  if (wait !== undefined) args.push(String(wait));
  const proc = spawn(process.execPath, args, {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => proc.kill('SIGKILL'));
  const events = [];
  const waiters = [];
  let pending = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    pending += chunk;
    let end;
    while ((end = pending.indexOf('\n')) !== -1) {
      const event = JSON.parse(pending.slice(0, end));
      pending = pending.slice(end + 1);
      events.push(event);
      for (const waiter of waiters.splice(0))
        if (!waiter(event)) waiters.push(waiter);
    }
  });
  const next = (name, ms = 10_000) =>
    new Promise((resolve, reject) => {
      const seen = events.find((event) => event.event === name);
      if (seen) return resolve(seen);
      const timer = setTimeout(
        () => reject(new Error(`${agent}: no ${name} within ${ms} ms`)),
        ms,
      );
      waiters.push((event) => {
        if (event.event !== name) return false;
        clearTimeout(timer);
        resolve(event);
        return true;
      });
    });
  return { proc, next, events };
}

test('a second process waits until the first releases', async (t) => {
  const dir = home(t);
  const a = client(t, dir, 'a', 800);
  await a.next('granted');
  const b = client(t, dir, 'b', 0);
  await b.next('waiting');
  const released = await a.next('released');
  const granted = await b.next('granted');
  assert.ok(granted.t >= released.t, 'b got the device after a let it go');
});

test('waiters are served first come, first served', async (t) => {
  const dir = home(t);
  const holder = client(t, dir, 'holder', 'stdin');
  await holder.next('granted');
  const waiters = [];
  for (const name of ['w1', 'w2', 'w3']) {
    const waiter = client(t, dir, name, 150);
    await waiter.next('waiting');
    waiters.push(waiter);
  }
  assert.deepEqual(
    inspect(dir, 'dev').dev.queue.map((ticket) => ticket.agent),
    ['w1', 'w2', 'w3'],
  );
  holder.proc.stdin.end();
  const grants = await Promise.all(waiters.map((w) => w.next('granted')));
  const order = grants
    .toSorted((x, y) => x.t - y.t)
    .map((event) => event.agent);
  assert.deepEqual(order, ['w1', 'w2', 'w3']);
});

test('the lease of a killed holder is reclaimed', async (t) => {
  const dir = home(t);
  const a = client(t, dir, 'a', 'stdin');
  await a.next('granted');
  const b = client(t, dir, 'b', 0);
  await b.next('waiting');
  const killed = Date.now();
  a.proc.kill('SIGKILL');
  const granted = await b.next('granted');
  assert.deepEqual(granted.reclaimed, ['exited']);
  assert.ok(granted.t - killed < 3000, 'reclaimed within one recheck');
});

test('an expired lease is handed over', async (t) => {
  const dir = home(t);
  await acquire(dir, 'dev', {
    agent: 'gone',
    ttlMs: 400,
    pid: null,
    command: 'lease',
  });
  const b = client(t, dir, 'b', 0);
  await b.next('waiting');
  const granted = await b.next('granted');
  assert.deepEqual(granted.reclaimed, ['expired']);
});

test('--wait 0 fails at once and names the holder', async (t) => {
  const dir = home(t);
  const a = client(t, dir, 'holder-a', 'stdin');
  await a.next('granted');
  const started = Date.now();
  await assert.rejects(
    acquire(dir, 'dev', { agent: 'me', oneShot: true, waitMs: 0 }),
    (error) =>
      error.exitCode === 4 &&
      /holder-a/.test(error.message) &&
      error.result.holder.agent === 'holder-a' &&
      !('token' in error.result.holder),
  );
  assert.ok(Date.now() - started < 2000);
  assert.equal(inspect(dir, 'dev').dev.queue.length, 0, 'ticket withdrawn');
});

test("a verb inside the agent's own lease does not wait", async (t) => {
  const dir = home(t);
  const held = await acquire(dir, 'dev', {
    agent: 'x',
    ttlMs: 60_000,
    pid: null,
  });
  const inner = await acquire(dir, 'dev', {
    agent: 'x',
    oneShot: true,
    waitMs: 0,
  });
  assert.equal(inner.reentrant, true);
  assert.equal(inner.token, held.token);
  const other = client(t, dir, 'y', 0, 300);
  const busy = await other.next('busy');
  assert.equal(busy.code, 4);
  const renewed = await renew(dir, 'dev', { agent: 'x', ttlMs: 5000 });
  assert.ok(renewed.expires <= Date.now() + 5000);
  assert.equal(await release(dir, 'dev', { agent: 'y' }), false);
  assert.equal(await release(dir, 'dev', { agent: 'x' }), true);
  assert.equal(inspect(dir, 'dev').dev.holder, null);
});

test("releasing by agent leaves a running verb's lease alone", async (t) => {
  const dir = home(t);
  const verb = client(t, dir, 'x', 'stdin');
  await verb.next('granted');
  assert.equal(await release(dir, 'dev', { agent: 'x' }), false);
  assert.equal(await renew(dir, 'dev', { agent: 'x', ttlMs: 1000 }), null);
  assert.equal(inspect(dir, 'dev').dev.holder.agent, 'x');
  verb.proc.stdin.end();
  await verb.next('released');
  assert.equal(inspect(dir, 'dev').dev.holder, null);
});

test('process identity uses the start time, so a reused pid is not alive', () => {
  const start = processStart(process.pid);
  assert.ok(start);
  assert.equal(processAlive(process.pid, start), true);
  assert.equal(processAlive(process.pid, 'not-' + start), false);
  assert.equal(processStart(2 ** 22 + 7), undefined);
  const state = {
    holder: { agent: 'old', pid: 2 ** 22 + 7, expires: null },
    queue: [{ id: 'q', pid: 2 ** 22 + 9 }],
  };
  assert.deepEqual(
    clean(state).map((old) => old.reason),
    ['exited'],
  );
  assert.equal(state.holder, null);
  assert.equal(state.queue.length, 0);
});
