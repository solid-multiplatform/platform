#!/usr/bin/env node
// The device lab: one command to put an app on a device and observe it.
// Every verb runs under a per-device lease, so agents queue for a device
// instead of colliding. See scripts/lab/README.md.
//
//   node scripts/lab/lab.mjs <target> <verb> [args] [--json]
//   node scripts/lab/lab.mjs doctor | devices | lease <acquire|release|renew|status> ...
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  EXIT,
  fail,
  formatHuman,
  options,
  parseDuration,
  run,
} from './lib/cli.mjs';
import { addSecret, labHome, loadEnv, redact, redactDeep } from './lib/env.mjs';
import { acquire, deviceState, inspect, release, renew } from './lib/lease.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

export const TARGETS = ['roku', 'phone', 'tv', 'desktop', 'windows'];
export const VERBS = [
  'up',
  'down',
  'status',
  'build',
  'install',
  'launch',
  'stop',
  'key',
  'tap',
  'swipe',
  'text',
  'shot',
  'tree',
  'perf',
  'idle',
  'mem',
  'logs',
  'record',
];
const DEFAULT_WAIT = 30 * 60_000;
const DEFAULT_TTL = 20 * 60_000;

const USAGE = `Usage:
  node scripts/lab/lab.mjs <target> <verb> [args] [--json] [--agent <id>] [--wait <time>]
  node scripts/lab/lab.mjs <target> help
  node scripts/lab/lab.mjs doctor [--no-devices] [--json]
  node scripts/lab/lab.mjs devices [--json]
  node scripts/lab/lab.mjs lease acquire <device> [--ttl 20m]
  node scripts/lab/lab.mjs lease release|renew <device> [--ttl 20m]
  node scripts/lab/lab.mjs lease status [<device>]

Targets: ${TARGETS.join(', ')}
Verbs:   ${VERBS.join(', ')}

Every verb takes the device for its own duration (a one-shot lease) and waits
in line while another agent holds it (--wait 0 fails at once, exit 4). A lease
from 'lease acquire' keeps the device for one agent across several verbs; the
agent is --agent, else $LAB_AGENT, else the parent process id.
Exit codes: 0 ok, 1 failed check, 2 usage, 3 unsupported verb, 4 device busy.`;

/** Pulls the lab's own options out of argv; the rest goes to the verb. */
function globals(argv) {
  const flags = { json: false, help: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      rest.push(...argv.slice(i));
      break;
    }
    const [name, inline] = arg.split(/=(.*)/s);
    if (arg === '--json') flags.json = true;
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else if (name === '--agent' || name === '--wait')
      flags[name.slice(2)] = inline ?? argv[++i];
    else rest.push(arg);
  }
  return { flags, rest };
}

async function loadTarget(name) {
  const file = path.join(here, 'targets', `${name}.mjs`);
  if (!TARGETS.includes(name) || !existsSync(file)) return undefined;
  return (await import(pathToFileURL(file).href)).default;
}

function deviceOf(target, env) {
  return typeof target.device === 'function'
    ? target.device(env)
    : target.device;
}

const safeName = (value, what) => {
  if (!/^[A-Za-z0-9._:-]{1,80}$/.test(String(value)))
    throw fail(`Invalid ${what}: ${value}`, EXIT.usage);
  return String(value);
};

function makeContext({ target, device, agent, env, home, json, lease }) {
  const scratch = path.join(home, agent, target);
  mkdirSync(scratch, { recursive: true });
  return {
    target,
    device,
    agent,
    repoRoot,
    env,
    json,
    home,
    lease,
    scratch,
    log: (message) =>
      process.stderr.write(redact(`[lab ${target}] ${message}`) + '\n'),
    redact,
    secret: addSecret,
    sh: (command, args, opts) => run(command, args, opts, env),
    state: deviceState(home, device),
  };
}

function targetHelp(name, target) {
  const lines = [`${name}: ${target.summary ?? ''} (device ${target.device})`];
  for (const verb of VERBS) {
    const spec = target.verbs[verb];
    const usage = spec ? (spec.usage ?? verb) : verb;
    const summary = spec ? (spec.summary ?? '') : 'unsupported';
    lines.push(
      usage.length > 44
        ? `  ${usage}\n  ${''.padEnd(44)} ${summary}`
        : `  ${usage.padEnd(44)} ${summary}`,
    );
  }
  return lines.join('\n');
}

async function runVerb(session, name, verbName, argv) {
  const target = await loadTarget(name);
  if (!target)
    throw fail(
      `The ${name} target is not in this checkout.`,
      EXIT.unsupported,
      { unsupported: true, target: name },
    );
  if (!verbName || verbName === 'help')
    return { text: targetHelp(name, target) };
  const verb = target.verbs[verbName];
  if (!verb) {
    if (VERBS.includes(verbName))
      throw fail(`${name} does not support ${verbName}.`, EXIT.unsupported, {
        unsupported: true,
        target: name,
        verb: verbName,
      });
    throw fail(
      `Unknown verb ${verbName}. ${name} verbs: ${Object.keys(target.verbs).join(', ')}`,
      EXIT.usage,
    );
  }
  if (session.flags.help)
    return { text: `${verb.usage ?? verbName}\n  ${verb.summary ?? ''}` };
  const device = safeName(deviceOf(target, session.env), 'device');
  const ctx = makeContext({ ...session, target: name, device });
  let lease;
  let keepalive;
  if (verb.lease !== false) {
    lease = await acquire(session.home, device, {
      agent: session.agent,
      oneShot: true,
      waitMs: session.waitMs,
      command: [name, verbName, ...argv].join(' ').slice(0, 200),
      onWait: ({ holder, position }) =>
        ctx.log(
          `waiting for ${device}: ` +
            (holder
              ? `held by ${holder.agent} (${holder.command || 'lease'})`
              : 'others are ahead') +
            `, position ${position} in line`,
        ),
    });
    for (const old of lease.reclaimed)
      ctx.log(`reclaimed ${device} from ${old.agent} (${old.reason})`);
    if (lease.reentrant)
      keepalive = setInterval(() => {
        void renew(session.home, device, {
          token: lease.token,
          atLeastMs: 10 * 60_000,
        }).catch(() => {});
      }, 60_000).unref();
    ctx.lease = lease;
  }
  try {
    return { result: await verb.run(ctx, argv) };
  } finally {
    clearInterval(keepalive);
    if (lease && !lease.reentrant)
      await release(session.home, device, { token: lease.token });
  }
}

function which(env, command) {
  return run(
    'sh',
    ['-c', `command -v "$1"`, 'sh', command],
    {},
    env,
  ).stdout.trim();
}

async function doctor(session, argv) {
  const { opts } = options(argv, { 'no-devices': 'boolean' });
  const { env, home } = session;
  const checks = [];
  const check = (name, status, detail, blocking = false) =>
    checks.push({ name, status, detail, ...(blocking ? { blocking } : {}) });
  const major = Number(process.versions.node.split('.')[0]);
  check(
    'node',
    major === 24 ? 'ok' : 'warn',
    `Node ${process.versions.node}` +
      (major === 24 ? '' : '; the repository and CI use Node 24'),
  );
  const pnpm = run('corepack', ['pnpm', '--version'], { cwd: repoRoot }, env);
  check(
    'pnpm',
    pnpm.code === 0 ? 'ok' : 'missing',
    pnpm.code === 0
      ? `pnpm ${pnpm.stdout.trim()} through Corepack`
      : 'corepack pnpm failed',
    true,
  );
  const flock = which(env, 'flock');
  check(
    'flock',
    flock ? 'ok' : 'missing',
    flock || 'util-linux flock is needed for leases',
    true,
  );
  try {
    mkdirSync(path.join(home, 'locks'), { recursive: true });
    check('lab home', 'ok', home);
  } catch (error) {
    check('lab home', 'missing', `${home}: ${error.message}`, true);
  }
  check(
    'device env',
    env.SMP_DEVICE_ENV_LOADED === '1' ? 'ok' : 'warn',
    env.SMP_DEVICE_ENV_LOADED === '1'
      ? 'loaded; Roku ' +
          (env.ROKU_DEV_IP && env.ROKU_DEV_PASSWORD
            ? 'configured'
            : 'not configured')
      : 'no device file (set SMP_DEVICE_ENV)',
  );
  const java = path.join(env.JAVA_HOME, 'bin/java');
  check(
    'jdk 21',
    existsSync(java) ? 'ok' : 'warn',
    existsSync(java) ? env.JAVA_HOME : `${java} missing (Android builds)`,
  );
  for (const [name, file] of [
    ['adb', 'platform-tools/adb'],
    ['emulator', 'emulator/emulator'],
  ]) {
    const full = path.join(env.ANDROID_HOME, file);
    check(
      name,
      existsSync(full) ? 'ok' : 'warn',
      existsSync(full) ? full : `${full} missing`,
    );
  }
  const { findTraceProcessor } = await import(
    pathToFileURL(
      path.join(
        repoRoot,
        'packages/platform/tests/performance/analyze-roku-perfetto.mjs',
      ),
    ).href
  );
  const processor = findTraceProcessor();
  check(
    'trace_processor',
    processor ? 'ok' : 'warn',
    processor
      ? processor.version
      : 'not found; Roku perf falls back to ECP sampling',
  );
  for (const tool of ['python3', 'Xvfb', 'xdotool', 'magick', 'virsh']) {
    const found = which(env, tool);
    check(tool, found ? 'ok' : 'warn', found || 'not on PATH');
  }
  const targets = [];
  for (const name of TARGETS) {
    const target = await loadTarget(name);
    if (!target) {
      targets.push({
        target: name,
        available: false,
        error: 'not in this checkout',
      });
      continue;
    }
    const device = deviceOf(target, env);
    const entry = { target: name, device, available: true };
    if (!opts['no-devices'] && target.verbs.status) {
      try {
        const { result } = await runVerb(
          { ...session, waitMs: 0 },
          name,
          'status',
          [],
        );
        entry.status = result;
      } catch (error) {
        entry.error = error.message;
      }
    }
    targets.push(entry);
  }
  const blocked = checks.some((c) => c.blocking && c.status === 'missing');
  const brief = (status = {}) =>
    Object.values(status)
      .filter((v) => v !== null && typeof v !== 'object')
      .slice(0, 4)
      .join(', ');
  const text = [
    ...checks.map(
      (c) => `${c.status.padEnd(8)}${c.name.padEnd(16)}${c.detail}`,
    ),
    '',
    ...targets.map(
      (t) =>
        `${t.target.padEnd(9)}${String(t.device ?? '-').padEnd(16)}` +
        (t.error ?? (t.status ? brief(t.status) : 'present')),
    ),
  ].join('\n');
  return {
    result: {
      ok: !blocked,
      checks,
      targets,
      exitCode: blocked ? EXIT.failed : 0,
    },
    text,
  };
}

const describe = (state) =>
  state.holder
    ? `held by ${state.holder.agent} (${state.holder.command || 'lease'})` +
      (state.holder.expires
        ? ` until ${new Date(state.holder.expires).toISOString()}`
        : '') +
      (state.queue.length ? `, ${state.queue.length} waiting` : '')
    : 'free';

async function devices(session) {
  const leases = inspect(session.home);
  const list = [];
  for (const name of TARGETS) {
    const target = await loadTarget(name);
    const device = target ? deviceOf(target, session.env) : undefined;
    const state = device ? leases[device] : undefined;
    delete leases[device];
    list.push({
      target: name,
      device: device ?? null,
      available: Boolean(target),
      summary: target?.summary,
      holder: state?.holder
        ? {
            agent: state.holder.agent,
            command: state.holder.command,
            since: state.holder.since,
            expires: state.holder.expires,
          }
        : null,
      waiting: state?.queue.length ?? 0,
    });
  }
  // Leases on devices no target names (a second desktop display, ...).
  for (const [device, state] of Object.entries(leases))
    if (state.holder || state.queue.length)
      list.push({
        target: null,
        device,
        holder: state.holder,
        waiting: state.queue.length,
      });
  const text = list
    .map(
      (d) =>
        `${String(d.target ?? '-').padEnd(9)}${String(d.device ?? '-').padEnd(16)}` +
        (d.available === false
          ? 'not in this checkout'
          : describe({ holder: d.holder, queue: { length: d.waiting } })),
    )
    .join('\n');
  return { result: { devices: list }, text };
}

async function lease(session, argv) {
  const { opts, rest } = options(argv, { ttl: 'duration' });
  const [action, name] = rest;
  const resolve = async () => {
    if (!name) throw fail('Name a device or target.', EXIT.usage);
    const target = await loadTarget(name);
    return safeName(target ? deviceOf(target, session.env) : name, 'device');
  };
  const { home, agent } = session;
  if (action === 'status' || action === 'list') {
    const leases = inspect(home, name ? await resolve() : undefined);
    const text = Object.entries(leases)
      .map(([device, state]) => `${device.padEnd(16)}${describe(state)}`)
      .join('\n');
    return { result: { leases }, text: text || 'no leases' };
  }
  const device = await resolve();
  if (action === 'acquire') {
    if (!session.agentGiven)
      process.stderr.write(
        `[lab] no --agent or $LAB_AGENT: the lease belongs to process ${process.ppid} and ends with it\n`,
      );
    const holder = await acquire(home, device, {
      agent,
      oneShot: false,
      ttlMs: opts.ttl ?? DEFAULT_TTL,
      waitMs: session.waitMs,
      command: 'lease',
      pid: session.agentGiven ? null : process.ppid,
      onWait: ({ holder: other, position }) =>
        process.stderr.write(
          `[lab] waiting for ${device}: held by ${other?.agent ?? 'others'}, position ${position}\n`,
        ),
    });
    return {
      result: {
        device,
        agent,
        since: holder.since,
        expires: holder.expires,
        renewed: Boolean(holder.renewed),
      },
    };
  }
  if (action === 'release')
    return {
      result: { device, released: await release(home, device, { agent }) },
    };
  if (action === 'renew') {
    const holder = await renew(home, device, {
      agent,
      ttlMs: opts.ttl ?? DEFAULT_TTL,
    });
    if (!holder)
      throw fail(`${agent} holds no lease on ${device}.`, EXIT.failed);
    return { result: { device, agent, expires: holder.expires } };
  }
  throw fail('lease acquire|release|renew|status', EXIT.usage);
}

function print(output, json) {
  if (output.text !== undefined && !(json && output.result)) {
    process.stdout.write(redact(output.text) + '\n');
    return;
  }
  const shown = redactDeep(output.result ?? {});
  process.stdout.write(
    (json ? JSON.stringify(shown) : formatHuman(shown)) + '\n',
  );
}

export async function main(argv) {
  const { flags, rest } = globals(argv);
  let code = 0;
  try {
    const env = loadEnv();
    const agentGiven = Boolean(flags.agent ?? env.LAB_AGENT);
    const session = {
      flags,
      env,
      home: labHome(env),
      json: flags.json,
      agentGiven,
      agent: safeName(
        flags.agent ?? env.LAB_AGENT ?? String(process.ppid),
        'agent',
      ),
      waitMs:
        flags.wait === undefined ? DEFAULT_WAIT : parseDuration(flags.wait),
    };
    const [first, ...more] = rest;
    let output;
    if (!first || first === 'help' || (flags.help && !TARGETS.includes(first)))
      output = { text: USAGE };
    else if (first === 'doctor') output = await doctor(session, more);
    else if (first === 'devices') output = await devices(session);
    else if (first === 'lease') output = await lease(session, more);
    else if (TARGETS.includes(first))
      output = await runVerb(session, first, more[0], more.slice(1));
    else
      throw fail(`Unknown target or command: ${first}\n\n${USAGE}`, EXIT.usage);
    print(output, flags.json);
    code = output.result?.exitCode ?? 0;
  } catch (error) {
    code = error.exitCode ?? EXIT.failed;
    if (error.result !== undefined) print({ result: error.result }, flags.json);
    else if (flags.json)
      print({ result: { error: error.message, exitCode: code } }, true);
    process.stderr.write(
      'lab: ' +
        redact(
          process.env.LAB_DEBUG && error.exitCode === undefined
            ? String(error.stack)
            : error.message,
        ) +
        '\n',
    );
  }
  return code;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exit(await main(process.argv.slice(2)));
