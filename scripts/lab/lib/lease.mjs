// Per-device leases shared by every agent on this machine.
//
// <home>/locks/<device>.json holds { holder, queue }. Every read-modify-write
// happens under flock(1) on <home>/locks/<device>.flock, held by a child
// process that exits (and so drops the lock) when this process ends, however
// it ends. Waiters join the queue and are served first come, first served. A
// holder is reclaimed when its TTL has passed or its process is gone (the
// pid and its start time from /proc, so a reused pid does not count). A
// one-shot lease (one verb) has no TTL: it lives exactly as long as the lab
// process that runs the verb.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  watch,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { EXIT, fail } from './cli.mjs';

const locks = (home) => path.join(home, 'locks');
const stateFile = (home, device) => path.join(locks(home), `${device}.json`);

/** The start time of `pid` (clock ticks since boot), or undefined if it is gone. */
export function processStart(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    // A zombie has exited; only its parent has not collected it yet.
    if (fields[0] === 'Z' || fields[0] === 'X') return undefined;
    return fields[19];
  } catch {
    return undefined;
  }
}

/** Whether the process `pid` that started at `start` still runs. */
export function processAlive(pid, start) {
  const now = processStart(pid);
  return now !== undefined && (start === undefined || now === start);
}

/** Writes JSON through a temporary file and a rename, so readers never see half. */
export function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n');
  renameSync(temporary, file);
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

const empty = () => ({ holder: null, queue: [] });

/**
 * Drops a holder whose lease expired or whose process is gone, and waiters
 * whose process is gone. Returns the holders it dropped.
 */
export function clean(state, now = Date.now()) {
  const reclaimed = [];
  const holder = state.holder;
  if (holder) {
    const expired = holder.expires !== null && holder.expires <= now;
    const gone = holder.pid && !processAlive(holder.pid, holder.pidStart);
    if (expired || gone) {
      reclaimed.push({ ...holder, reason: expired ? 'expired' : 'exited' });
      state.holder = null;
    }
  }
  state.queue = state.queue.filter((ticket) =>
    processAlive(ticket.pid, ticket.pidStart),
  );
  return reclaimed;
}

/** Runs `fn` (synchronous) with the device's flock held. */
async function locked(home, device, fn) {
  mkdirSync(locks(home), { recursive: true });
  const child = spawn(
    'flock',
    [
      '-x',
      path.join(locks(home), `${device}.flock`),
      '-c',
      'echo; exec cat >/dev/null',
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const exited = new Promise((resolve) => child.once('close', resolve));
  await new Promise((resolve, reject) => {
    child.once('error', (error) =>
      reject(
        new Error('flock(1) from util-linux is required: ' + error.message),
      ),
    );
    child.stdout.once('data', resolve);
    void exited.then((code) => reject(new Error(`flock exited with ${code}`)));
  });
  try {
    return fn();
  } finally {
    child.stdin.end();
    await exited;
  }
}

/** Resolves when the device's lease file changes, or after `ms`. */
function changed(home, device, ms) {
  return new Promise((resolve) => {
    let watcher;
    const done = () => {
      clearTimeout(timer);
      watcher?.close();
      resolve();
    };
    const timer = setTimeout(done, Math.max(10, ms));
    try {
      watcher = watch(locks(home), (_event, name) => {
        if (!name || name === `${device}.json`) done();
      });
    } catch {
      // Without a watcher the timer alone wakes the waiter.
    }
  });
}

const describe = (holder) =>
  `${holder.agent} (${holder.oneShot ? 'one verb' : 'lease'}: ${holder.command || 'no command'}, since ${new Date(holder.since).toISOString()}${holder.expires ? ', expires ' + new Date(holder.expires).toISOString() : ''})`;

/**
 * Takes the device for `agent`, waiting in line up to `waitMs`.
 *
 * `oneShot` leases (one verb) belong to this process. Others belong to
 * `pid` (null: none, the TTL alone ends them) and last `ttlMs`. A one-shot
 * request from the agent that holds a lease runs inside it (`reentrant`).
 * Resolves with the holder record; throws with exit code 4 on timeout.
 */
export async function acquire(home, device, request) {
  const {
    agent,
    oneShot = false,
    ttlMs = null,
    waitMs = Infinity,
    command = '',
    pid = process.pid,
    onWait,
  } = request;
  const ticket = {
    id: randomUUID(),
    agent,
    pid: process.pid,
    pidStart: processStart(process.pid),
    since: Date.now(),
    command,
  };
  const deadline = Date.now() + waitMs;
  let announced = false;
  for (;;) {
    const outcome = await locked(home, device, () => {
      const file = stateFile(home, device);
      const state = readJson(file, empty());
      const reclaimed = clean(state);
      const now = Date.now();
      const held = state.holder;
      const mine = held && held.agent === agent && !held.oneShot;
      let granted;
      if (mine && oneShot) {
        // A verb inside the agent's own lease keeps it alive while it runs.
        if (held.expires !== null)
          held.expires = Math.max(held.expires, now + 10 * 60_000);
        granted = { ...held, reentrant: true };
      } else if (mine) {
        held.expires = ttlMs === null ? null : now + ttlMs;
        granted = { ...held, renewed: true };
      } else if (
        !held &&
        (state.queue.length === 0 || state.queue[0].id === ticket.id)
      ) {
        state.holder = {
          device,
          agent,
          token: randomUUID(),
          pid: oneShot ? process.pid : pid,
          pidStart: processStart(oneShot ? process.pid : pid),
          since: now,
          expires: oneShot || ttlMs === null ? null : now + ttlMs,
          command,
          oneShot,
        };
        granted = state.holder;
      }
      if (granted) state.queue = state.queue.filter((t) => t.id !== ticket.id);
      else if (!state.queue.some((t) => t.id === ticket.id))
        state.queue.push(ticket);
      writeJson(file, state);
      return {
        granted,
        reclaimed,
        holder: state.holder,
        position: state.queue.findIndex((t) => t.id === ticket.id) + 1,
      };
    });
    if (outcome.granted)
      return { ...outcome.granted, reclaimed: outcome.reclaimed };
    const now = Date.now();
    if (now >= deadline) {
      await locked(home, device, () => {
        const file = stateFile(home, device);
        const state = readJson(file, empty());
        state.queue = state.queue.filter((t) => t.id !== ticket.id);
        writeJson(file, state);
      });
      const holder = outcome.holder && {
        // Not the token: it is the holder's to release with.
        agent: outcome.holder.agent,
        command: outcome.holder.command,
        oneShot: outcome.holder.oneShot,
        since: outcome.holder.since,
        expires: outcome.holder.expires,
      };
      throw fail(
        `${device} is busy` +
          (outcome.holder ? `: held by ${describe(outcome.holder)}` : ''),
        EXIT.busy,
        { device, busy: true, holder },
      );
    }
    if (!announced) {
      announced = true;
      onWait?.({ device, holder: outcome.holder, position: outcome.position });
    }
    const wake = Math.min(
      deadline,
      outcome.holder?.expires ?? Infinity,
      now + 2000,
    );
    await changed(home, device, wake - now);
  }
}

/**
 * Ends the agent's lease (or the one with `token`). Resolves true if it did.
 * By agent it ends only a lease from `lease acquire`: a one-shot lease
 * belongs to the verb running under it, which ends it itself.
 */
export function release(home, device, { agent, token }) {
  return locked(home, device, () => {
    const file = stateFile(home, device);
    const state = readJson(file, empty());
    clean(state);
    const held = state.holder;
    const match =
      held &&
      (token ? held.token === token : held.agent === agent && !held.oneShot);
    if (match) state.holder = null;
    writeJson(file, state);
    return Boolean(match);
  });
}

/**
 * Extends the agent's lease: to `ttlMs` from now, and/or to at least
 * `atLeastMs` from now. Resolves with the holder, or null if it holds none.
 */
export function renew(home, device, { agent, token, ttlMs, atLeastMs }) {
  return locked(home, device, () => {
    const file = stateFile(home, device);
    const state = readJson(file, empty());
    clean(state);
    const held = state.holder;
    if (
      !held ||
      (token ? held.token !== token : held.agent !== agent || held.oneShot)
    )
      return null;
    const now = Date.now();
    if (ttlMs !== undefined) held.expires = now + ttlMs;
    if (atLeastMs !== undefined && held.expires !== null)
      held.expires = Math.max(held.expires, now + atLeastMs);
    writeJson(file, state);
    return held;
  });
}

/** Holder and queue of every device with a lease file (stale entries hidden). */
export function inspect(home, device) {
  let names;
  try {
    names = device
      ? [device]
      : readdirSync(locks(home))
          .filter((name) => name.endsWith('.json'))
          .map((name) => name.slice(0, -5));
  } catch {
    names = device ? [device] : [];
  }
  return Object.fromEntries(
    names.map((name) => {
      const state = readJson(stateFile(home, name), empty());
      clean(state);
      return [name, state];
    }),
  );
}

/** Persistent per-device facts (power state, dev slot), under <home>/state. */
export function deviceState(home, device) {
  const file = path.join(home, 'state', `${device}.json`);
  return {
    file,
    read: () => readJson(file, {}),
    write: (value) => writeJson(file, value),
  };
}
