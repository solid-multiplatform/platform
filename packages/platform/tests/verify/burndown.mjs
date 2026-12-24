#!/usr/bin/env node
/**
 * Burn-down lists: the failures a verification gate expects today, each with
 * an owning track and a finding id or a note. Strict both ways, like pytest's
 * xfail(strict=True):
 *
 * - a produced key that is not listed fails as a new regression;
 * - a listed key that a run did not produce fails as fixed: prune it and
 *   commit the shorter list.
 *
 * Lists live in tests/verify/burndown/<kind>.json, one entry per line,
 * sorted by key, so two tracks pruning different entries merge cleanly. Keys
 * are `<entry>@<scope>:<rule>:<path>` and never hold measured numbers.
 *
 * Library (plain ESM, loads in Node and in a browser test):
 *   loadBurnDown(kind, io?)                    -> BurnDown
 *   diffBurnDown(list, scopes, producedKeys)   -> { unexpected, fixed }
 *   expectBurnDown(kind, scopes, producedKeys, io?)   throws with both lists and the commands
 *
 * CLI (from the repository root):
 *   node packages/platform/tests/verify/burndown.mjs check
 *   node packages/platform/tests/verify/burndown.mjs owners
 *   node packages/platform/tests/verify/burndown.mjs prune <kind> [--write]
 *   node packages/platform/tests/verify/burndown.mjs accept <kind> --owner <track> (--finding <id> | --note <text>) [--scope <prefix>] [--write]
 *
 * prune and accept read what the last test runs produced: every
 * expectBurnDown call records its scopes and keys under burndown/.runs/
 * (ignored by git). scripts/lab/README-verify.md has the workflow.
 */

/** @typedef {'layout'|'scroll'|'roku'|'roku-host'|'images'|'renderers'|'insets'|'input'|'motion'|'primitives'|'android'|'apple'|'desktop'|'webtv-cli'|'services'|'video'|'app'|'verify'} Track */
/** @typedef {'overflow'|'traces'|'idle'|'native-motion'|'fidelity'} Kind */
/** @typedef {{ key: string, owner: Track, finding?: string, note?: string }} Expected */
/** @typedef {{ version: 1, kind: Kind, entries: Expected[] }} BurnDown */
/** @typedef {{ scopes: string[], produced: string[], at: string }} Run */
/**
 * Where lists and run records are read and written, by paths relative to the
 * burndown directory ('idle.json', '.runs/idle/x.json').
 * @typedef {{ read(path: string): Promise<string | undefined>, write(path: string, text: string): Promise<void>, list?(dir: string): Promise<string[]> }} BurnDownIo
 */

/** @type {readonly Track[]} */
export const TRACKS = [
  'layout',
  'scroll',
  'roku',
  'roku-host',
  'images',
  'renderers',
  'insets',
  'input',
  'motion',
  'primitives',
  'android',
  'apple',
  'desktop',
  'webtv-cli',
  'services',
  'video',
  'app',
  'verify',
];

/** @type {readonly Kind[]} */
export const KINDS = ['overflow', 'traces', 'idle', 'native-motion', 'fidelity'];

export const FINDING = /^[a-z-]+-v?\d+$/;
/** `<entry>@<scope>:<rule>:<path>` */
export const KEY = /^[a-z0-9][\w.-]*@[\w.-]+:[a-z-]+:\S+$/;

const CLI = 'node packages/platform/tests/verify/burndown.mjs';

const isNode =
  typeof process !== 'undefined' && !!process.versions && !!process.versions.node;

/**
 * Node's file system, rooted at `dir` (default: burndown/ beside this file).
 * @param {string | URL} [dir]
 * @returns {BurnDownIo}
 */
export function nodeIo(dir) {
  // A variable, not a literal: Vite rewrites new URL('<literal>',
  // import.meta.url) into a dev-server URL, even in a Node test.
  const here = './burndown/';
  const base =
    dir === undefined
      ? new URL(here, import.meta.url)
      : new URL(
          String(dir).endsWith('/') ? String(dir) : String(dir) + '/',
          isNode ? `file://${process.cwd()}/` : undefined,
        );
  const fs = () => import('node:fs/promises');
  return {
    async read(path) {
      try {
        return await (await fs()).readFile(new URL(path, base), 'utf8');
      } catch (error) {
        if (/** @type {any} */ (error).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    async write(path, text) {
      const file = new URL(path, base);
      const f = await fs();
      const parent = '.';
      await f.mkdir(new URL(parent, file), { recursive: true });
      await f.writeFile(file, text);
    },
    async list(path) {
      try {
        return await (await fs()).readdir(new URL(path, base));
      } catch (error) {
        if (/** @type {any} */ (error).code === 'ENOENT') return [];
        throw error;
      }
    },
  };
}

/** @param {BurnDownIo | undefined} io */
const ioOr = (io) => {
  if (io !== undefined) return io;
  if (!isNode)
    throw new Error(
      'burndown: pass an io in a browser test (tests/webgl/verify/browser-io.ts browserBurnDownIo)',
    );
  return nodeIo();
};

/**
 * One entry per line, sorted by key: the only format the lists are written in.
 * @param {BurnDown} list
 */
export function formatBurnDown(list) {
  const entries = [...list.entries].sort((a, b) => compare(a.key, b.key));
  const lines = entries.map((e) => {
    /** @type {Record<string, string>} */
    const ordered = { key: e.key, owner: e.owner };
    if (e.finding !== undefined) ordered.finding = e.finding;
    if (e.note !== undefined) ordered.note = e.note;
    return '    ' + JSON.stringify(ordered);
  });
  return (
    '{\n' +
    `  "version": 1,\n  "kind": ${JSON.stringify(list.kind)},\n` +
    (lines.length === 0
      ? '  "entries": []\n'
      : '  "entries": [\n' + lines.join(',\n') + '\n  ]\n') +
    '}\n'
  );
}

/** Plain code-unit order, the same on every machine. */
const compare = (/** @type {string} */ a, /** @type {string} */ b) =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * Every problem with a list's text: JSON shape, kind, owners, finding ids,
 * keys, duplicates, sort order and the one-entry-per-line format.
 * @param {string} kind
 * @param {string} text
 * @returns {string[]}
 */
export function validateBurnDown(kind, text) {
  /** @type {string[]} */
  const errors = [];
  /** @type {any} */
  let list;
  try {
    list = JSON.parse(text);
  } catch (error) {
    return [`${kind}.json is not JSON: ${/** @type {Error} */ (error).message}`];
  }
  if (list === null || typeof list !== 'object' || Array.isArray(list))
    return [`${kind}.json is not an object`];
  for (const field of Object.keys(list))
    if (!['version', 'kind', 'entries'].includes(field))
      errors.push(`${kind}.json has an unknown field "${field}"`);
  if (list.version !== 1) errors.push(`${kind}.json: version must be 1`);
  if (list.kind !== kind)
    errors.push(`${kind}.json: kind is ${JSON.stringify(list.kind)}, not "${kind}"`);
  if (!Array.isArray(list.entries)) {
    errors.push(`${kind}.json: entries must be an array`);
    return errors;
  }
  /** @type {Set<string>} */
  const seen = new Set();
  let previous = '';
  list.entries.forEach((/** @type {any} */ e, /** @type {number} */ i) => {
    const at = `${kind}.json entry ${i + 1}`;
    if (e === null || typeof e !== 'object' || Array.isArray(e)) {
      errors.push(`${at} is not an object`);
      return;
    }
    for (const field of Object.keys(e))
      if (!['key', 'owner', 'finding', 'note'].includes(field))
        errors.push(`${at} has an unknown field "${field}"`);
    if (typeof e.key !== 'string' || !KEY.test(e.key))
      errors.push(
        `${at}: key ${JSON.stringify(e.key)} is not <entry>@<scope>:<rule>:<path>`,
      );
    else {
      if (seen.has(e.key)) errors.push(`${at}: duplicate key ${e.key}`);
      if (compare(previous, e.key) > 0)
        errors.push(`${at}: ${e.key} is out of order (sort by key)`);
      seen.add(e.key);
      previous = e.key;
    }
    if (!TRACKS.includes(e.owner))
      errors.push(
        `${at}: owner ${JSON.stringify(e.owner)} is not a track (${CLI} owners)`,
      );
    if (e.finding !== undefined && (typeof e.finding !== 'string' || !FINDING.test(e.finding)))
      errors.push(
        `${at}: finding ${JSON.stringify(e.finding)} is not a finding id (${FINDING})`,
      );
    if (e.note !== undefined && (typeof e.note !== 'string' || e.note.trim() === ''))
      errors.push(`${at}: note must be a non-empty string`);
    if (e.finding === undefined && e.note === undefined)
      errors.push(`${at}: needs a finding or a note`);
  });
  if (errors.length === 0 && text !== formatBurnDown(list))
    errors.push(
      `${kind}.json is not one entry per line, sorted by key: ${CLI} prune ${kind} --write rewrites it`,
    );
  return errors;
}

/**
 * The list of `kind`. A missing file is an empty list.
 * @param {string} kind
 * @param {BurnDownIo} [io]
 * @returns {Promise<BurnDown>}
 */
export async function loadBurnDown(kind, io) {
  if (!KINDS.includes(/** @type {Kind} */ (kind)))
    throw new Error(`burndown: unknown kind "${kind}" (${KINDS.join(', ')})`);
  const text = await ioOr(io).read(`${kind}.json`);
  if (text === undefined)
    return { version: 1, kind: /** @type {Kind} */ (kind), entries: [] };
  const errors = validateBurnDown(kind, text);
  if (errors.length > 0) throw new Error(errors.join('\n'));
  return JSON.parse(text);
}

/** @param {string} key @param {readonly string[]} scopes */
const inScope = (key, scopes) => scopes.some((s) => key.startsWith(s));

/**
 * What a run produced against what its list expects, within the scopes that
 * ran: a filtered run never reports unrelated keys as fixed.
 * @param {BurnDown} list
 * @param {readonly string[]} scopes key prefixes that ran, e.g. 'menu.open@webgl:'
 * @param {Iterable<string>} produced
 * @returns {{ unexpected: string[], fixed: string[] }}
 */
export function diffBurnDown(list, scopes, produced) {
  const listed = new Set(list.entries.map((e) => e.key));
  const made = new Set([...produced].filter((k) => inScope(k, scopes)));
  const unexpected = [...made].filter((k) => !listed.has(k)).sort(compare);
  const fixed = [...listed]
    .filter((k) => inScope(k, scopes) && !made.has(k))
    .sort(compare);
  return { unexpected, fixed };
}

/** A file name for a run's scopes. */
const runName = (/** @type {readonly string[]} */ scopes) =>
  (scopes.length === 1 ? scopes[0] : scopes.join('+'))
    .replace(/[^\w.@+-]+/g, '_')
    .slice(0, 180) + '.json';

/**
 * Checks a run against the list of `kind` and records it for prune/accept.
 * Throws with the unexpected and the fixed keys and the commands to run.
 * @param {Kind} kind
 * @param {readonly string[]} scopes
 * @param {Iterable<string>} produced
 * @param {BurnDownIo} [io]
 */
export async function expectBurnDown(kind, scopes, produced, io) {
  const store = ioOr(io);
  const keys = [...new Set(produced)].sort(compare);
  const list = await loadBurnDown(kind, store);
  /** @type {Run} */
  const run = { scopes: [...scopes], produced: keys, at: new Date().toISOString() };
  await store.write(`.runs/${kind}/${runName(scopes)}`, JSON.stringify(run, null, 1) + '\n');
  const { unexpected, fixed } = diffBurnDown(list, scopes, keys);
  if (unexpected.length === 0 && fixed.length === 0) return;
  const lines = [`burn-down ${kind}: the run does not match burndown/${kind}.json`];
  if (unexpected.length > 0) {
    lines.push(
      `${unexpected.length} unexpected (a new failure: fix it; to accept it name an owner and a finding):`,
      ...unexpected.map((k) => '  + ' + k),
      `  ${CLI} accept ${kind} --owner <track> --finding <id> --scope '${commonScope(unexpected, scopes)}' --write`,
    );
  }
  if (fixed.length > 0) {
    lines.push(
      `${fixed.length} fixed (listed, no longer produced: prune them and commit the shorter list):`,
      ...fixed.map((k) => '  - ' + k),
      `  ${CLI} prune ${kind} --write`,
    );
  }
  throw new Error(lines.join('\n'));
}

/** The one scope all keys fall in, else the first key's. */
function commonScope(
  /** @type {string[]} */ keys,
  /** @type {readonly string[]} */ scopes,
) {
  const owning = scopes.filter((s) => keys.every((k) => k.startsWith(s)));
  return owning[0] ?? scopes.find((s) => keys[0]?.startsWith(s)) ?? '';
}

/**
 * Every recorded run of `kind`.
 * @param {string} kind
 * @param {BurnDownIo} io
 * @returns {Promise<Run[]>}
 */
export async function loadRuns(kind, io) {
  const names = (await io.list?.(`.runs/${kind}/`)) ?? [];
  /** @type {Run[]} */
  const runs = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue;
    const text = await io.read(`.runs/${kind}/${name}`);
    if (text !== undefined) runs.push(JSON.parse(text));
  }
  return runs;
}

/**
 * The list without the keys the recorded runs no longer produce.
 * @param {BurnDown} list
 * @param {Run[]} runs
 */
export function pruneBurnDown(list, runs) {
  /** @type {Set<string>} */
  const gone = new Set();
  for (const run of runs)
    for (const key of diffBurnDown(list, run.scopes, run.produced).fixed)
      gone.add(key);
  return {
    list: { ...list, entries: list.entries.filter((e) => !gone.has(e.key)) },
    removed: [...gone].sort(compare),
  };
}

/**
 * The list with the recorded runs' unexpected keys (under `scope` when
 * given) added under one owner and a finding or a note.
 * @param {BurnDown} list
 * @param {Run[]} runs
 * @param {Omit<Expected, 'key'>} as
 * @param {string} [scope]
 */
export function acceptBurnDown(list, runs, as, scope) {
  /** @type {Set<string>} */
  const added = new Set();
  for (const run of runs)
    for (const key of diffBurnDown(list, run.scopes, run.produced).unexpected)
      if (scope === undefined || key.startsWith(scope)) added.add(key);
  const entries = [
    ...list.entries,
    ...[...added].map((key) => ({ key, ...as })),
  ].sort((a, b) => compare(a.key, b.key));
  return { list: { ...list, entries }, added: [...added].sort(compare) };
}

// ---- CLI -----------------------------------------------------------------

/**
 * @param {string[]} argv
 * @param {{ out?: (line: string) => void, err?: (line: string) => void }} [o]
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, o = {}) {
  const out = o.out ?? ((line) => console.log(line));
  const err = o.err ?? ((line) => console.error(line));
  /** @type {string[]} */
  const args = [];
  /** @type {Record<string, string | true>} */
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const name = a.slice(2);
      const next = argv[i + 1];
      if (name === 'write' || next === undefined || next.startsWith('--'))
        flags[name] = true;
      else flags[name] = argv[++i];
    } else args.push(a);
  }
  const usage = () => {
    err(
      `usage: ${CLI} check | owners | prune <kind> [--write] | accept <kind> --owner <track> (--finding <id> | --note <text>) [--scope <prefix>] [--write]   [--dir <burndown dir>]`,
    );
    return 2;
  };
  const io = nodeIo(typeof flags.dir === 'string' ? flags.dir : undefined);
  const [command, kind] = args;

  if (command === 'check') {
    let errors = 0;
    let entries = 0;
    for (const name of (await io.list?.('.')) ?? [])
      if (name.endsWith('.json') && !KINDS.includes(/** @type {Kind} */ (name.slice(0, -5)))) {
        err(`${name} is not a burn-down kind (${KINDS.join(', ')})`);
        errors++;
      }
    for (const k of KINDS) {
      const text = await io.read(`${k}.json`);
      if (text === undefined) continue;
      const problems = validateBurnDown(k, text);
      problems.forEach((p) => err(p));
      errors += problems.length;
      if (problems.length === 0) entries += JSON.parse(text).entries.length;
    }
    if (errors > 0) {
      err(`burndown: ${errors} problem${errors === 1 ? '' : 's'}`);
      return 1;
    }
    out(`burndown: ok (${entries} expected failures)`);
    return 0;
  }

  if (command === 'owners') {
    /** @type {Map<string, Map<string, number>>} */
    const byOwner = new Map();
    for (const k of KINDS) {
      const text = await io.read(`${k}.json`);
      if (text === undefined) continue;
      for (const e of JSON.parse(text).entries) {
        const kinds = byOwner.get(e.owner) ?? new Map();
        kinds.set(k, (kinds.get(k) ?? 0) + 1);
        byOwner.set(e.owner, kinds);
      }
    }
    for (const track of TRACKS) {
      const kinds = byOwner.get(track);
      out(
        `${track}: ${kinds === undefined ? '0' : [...kinds].map(([k, n]) => `${n} ${k}`).join(', ')}`,
      );
    }
    return 0;
  }

  if (command === 'prune' || command === 'accept') {
    if (kind === undefined || !KINDS.includes(/** @type {Kind} */ (kind)))
      return usage();
    const list = await loadBurnDown(kind, io);
    const runs = await loadRuns(kind, io);
    if (runs.length === 0) {
      err(
        `burndown: no recorded run of ${kind}: run the tests first (they record under burndown/.runs/${kind}/)`,
      );
      return 1;
    }
    let next;
    let changed;
    if (command === 'prune') {
      const r = pruneBurnDown(list, runs);
      next = r.list;
      changed = r.removed;
      for (const key of changed) out(`- ${key}`);
      out(`burndown: ${changed.length} fixed in ${kind}${flags.write ? ', removed' : ' (add --write to remove them)'}`);
    } else {
      const owner = flags.owner;
      if (typeof owner !== 'string' || !TRACKS.includes(/** @type {Track} */ (owner))) {
        err(`burndown: accept needs --owner <track> (${TRACKS.join(', ')})`);
        return 2;
      }
      const finding = typeof flags.finding === 'string' ? flags.finding : undefined;
      const note = typeof flags.note === 'string' ? flags.note : undefined;
      if (finding === undefined && note === undefined) {
        err('burndown: accept needs --finding <id> or --note <text>');
        return 2;
      }
      if (finding !== undefined && !FINDING.test(finding)) {
        err(`burndown: --finding ${finding} is not a finding id (${FINDING})`);
        return 2;
      }
      /** @type {Omit<Expected, 'key'>} */
      const as = { owner: /** @type {Track} */ (owner) };
      if (finding !== undefined) as.finding = finding;
      if (note !== undefined) as.note = note;
      const r = acceptBurnDown(
        list,
        runs,
        as,
        typeof flags.scope === 'string' ? flags.scope : undefined,
      );
      next = r.list;
      changed = r.added;
      for (const key of changed) out(`+ ${key}`);
      out(
        `burndown: ${changed.length} accepted in ${kind} under ${owner}${flags.write ? ', written (name each key in the unit report)' : ' (add --write to add them)'}`,
      );
    }
    if (flags.write) await io.write(`${kind}.json`, formatBurnDown(next));
    return 0;
  }

  return usage();
}

if (
  isNode &&
  import.meta.filename !== undefined &&
  import.meta.filename === process.argv[1]
) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
}
