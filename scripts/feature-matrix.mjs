#!/usr/bin/env node
// Renders docs/features.md from docs/features.json.
//
//   node scripts/feature-matrix.mjs           write docs/features.md
//   node scripts/feature-matrix.mjs --check   fail if it is out of date or the
//                                             data breaks the evidence rule
//
// The evidence rule, checked by `--check` and in CI:
//
// - A `tested` cell names, first, a test file or script in this repository,
//   then in parentheses the workflow and job that run it:
//   `path (test.yml: unit; what it checks)`. A blocking pull-request job of
//   that workflow must run the file (scripts/ci-runs.mjs decides; a path that
//   is only mentioned, or run by a `continue-on-error` job or step, does not
//   count).
// - A `device` cell names a committed run record under `docs/evidence/` whose
//   targets include the cell's target (see docs/evidence/README.md).
// - In the SDK services group, a `tested` cell's file must also say that its
//   check for that service can fail: a line
//   `feature-matrix verifies: settings, links` lists the services whose check
//   fails the job when the service is absent or misbehaves (a check that only
//   warns never qualifies), and `feature-matrix verifies on ios, apple-tv:
//   ...` does so for those targets only. The line may stand in any comment
//   and attest to checks in modules the file runs.
//
// Everything else is `preview` (implemented, no test on that target),
// `in-progress` (in an open pull request) or `unavailable`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pullRequestRuns } from './ci-runs.mjs';

// From the path, not `new URL('../', ...)`: under jsdom, where a test
// imports this, that URL is not one Node's fileURLToPath takes.
export const root =
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..') + path.sep;
export const dataFile = path.join(root, 'docs/features.json');
export const outputFile = path.join(root, 'docs/features.md');
export const evidenceDirectory = 'docs/evidence/';

export const statuses = [
  'tested',
  'device',
  'preview',
  'in-progress',
  'unavailable',
];
const cellText = {
  tested: 'tested',
  device: 'device',
  preview: 'preview',
  'in-progress': 'in progress',
  unavailable: 'no',
};

export function load(file = dataFile) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** The repository path an evidence string starts with. */
export function evidencePath(evidence) {
  return evidence.trim().split(/\s+/)[0] ?? '';
}

/** The workflow and job a tested cell's evidence names: `(test.yml: unit`. */
export function namedJob(evidence) {
  const m = evidence.match(/^\S+ \(([\w.-]+\.ya?ml): ([\w-]+)/);
  return m ? { workflow: m[1], job: m[2] } : undefined;
}

const safePath = (file) =>
  file !== '' && !path.isAbsolute(file) && !file.split('/').includes('..');

const inRepository = (file) =>
  safePath(file) && existsSync(path.join(root, file));

let ciRuns;
/**
 * The pull-request jobs that run a file, computed once from
 * .github/workflows; a run with `when` does not prove it on every pull
 * request.
 */
const runInCi = (file) => (ciRuns ??= pullRequestRuns(root)).get(file) ?? [];

/** The fields every device run record states. */
export const recordFields = [
  'Date',
  'Targets',
  'Device',
  'OS',
  'Script',
  'Result',
  'Source',
];

/**
 * Parses a device run record: a Markdown table of `| Field | Value |` rows.
 * Returns `{ fields, errors }`; `exists` checks the script path.
 */
export function parseRecord(text, targets, exists = inRepository) {
  const fields = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\|\s*([A-Za-z]+)\s*\|\s*(.*?)\s*\|\s*$/);
    if (m && recordFields.includes(m[1])) fields[m[1]] = m[2];
  }
  const errors = [];
  for (const field of recordFields)
    if (!fields[field]) errors.push(`no ${field}`);
  if (fields.Date && !/^\d{4}-\d{2}-\d{2}$/.test(fields.Date))
    errors.push(`Date is not YYYY-MM-DD: ${fields.Date}`);
  const listed = [...(fields.Targets ?? '').matchAll(/`([^`]+)`/g)].map(
    (m) => m[1],
  );
  if (fields.Targets && !listed.length)
    errors.push('Targets lists no `target`');
  for (const target of listed)
    if (!targets.includes(target)) errors.push(`unknown target "${target}"`);
  if (fields.Device && !/^(physical|emulator|simulator)\b/.test(fields.Device))
    errors.push('Device must start with physical, emulator or simulator');
  const script = fields.Script?.match(/`([^`\s]+)/)?.[1];
  if (fields.Script && !(script && exists(script)))
    errors.push(`Script names no file in the repository: ${fields.Script}`);
  // Device identifiers and addresses never go into the repository.
  if (/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(text))
    errors.push('contains an IP address');
  if (/\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b/i.test(text))
    errors.push('contains a MAC address');
  if (/\bemulator-\d+\b|\bserial(?: number)?\s*[:=]/i.test(text))
    errors.push('contains a device serial');
  return { fields, targets: listed, errors };
}

const readRecord = (file) =>
  safePath(file) && existsSync(path.join(root, file))
    ? readFileSync(path.join(root, file), 'utf8')
    : undefined;

/** The group whose rows are the services of `ServiceProviders`. */
export const servicesGroup = 'SDK services';
/** A services row's id is `service-` and the port's name. */
export const serviceOf = (id) => id.replace(/^service-/, '');

/**
 * The services a file's `feature-matrix verifies` lines list, by target:
 * `all` for a line without `on <targets>`.
 */
export function verifiedServices(text) {
  const found = new Map();
  const line =
    /feature-matrix verifies(?: on ([\w-]+(?:[ \t]*,[ \t]*[\w-]+)*))?:([ \t\w,]*)/g;
  for (const [, on, list] of text.matchAll(line))
    for (const target of on ? on.split(/\s*,\s*/) : ['all'])
      for (const name of list.split(','))
        if (name.trim())
          found.set(target, [...(found.get(target) ?? []), name.trim()]);
  return found;
}

/**
 * The checks `expand` applies. Tests replace them: `exists(path)` says
 * whether a repository path exists, `runs(path)` lists the pull-request jobs
 * that run it as `{ workflow, job, when }` (`when` set when that run does not
 * prove it on every pull request), `record(path)` returns a run record's text,
 * `read(path)` an evidence file's.
 */
export const repositoryChecks = {
  exists: inRepository,
  runs: runInCi,
  record: readRecord,
  read: readRecord,
};

/**
 * Expands every row to one cell per target and collects what is wrong with
 * the data.
 */
export function expand(data, checks = repositoryChecks) {
  const { exists, runs, record, read } = { ...repositoryChecks, ...checks };
  const errors = [];
  const targets = Array.isArray(data.targets) ? data.targets : [];
  if (!targets.length) errors.push('No targets');
  const records = new Map();
  const markers = new Map();
  const ids = new Set();
  const groups = [];
  for (const group of data.groups ?? []) {
    const rows = [];
    for (const row of group.rows ?? []) {
      const where = `${group.title} / ${row.id}`;
      if (!row.id || !row.feature)
        errors.push(`${where}: needs id and feature`);
      if (ids.has(row.id)) errors.push(`${where}: duplicate row id`);
      ids.add(row.id);
      const cells = {};
      for (const [key, cell] of Object.entries(row.cells ?? {})) {
        for (const target of key.split(',')) {
          if (!targets.includes(target))
            errors.push(`${where}: unknown target "${target}"`);
          else if (cells[target])
            errors.push(`${where}: target "${target}" listed twice`);
          else cells[target] = cell;
        }
      }
      for (const target of targets) {
        const cell = (cells[target] ??= row.default);
        const at = `${where} / ${target}`;
        if (!cell) {
          errors.push(`${at}: no cell and the row has no default`);
          cells[target] = { status: 'unavailable' };
          continue;
        }
        if (!statuses.includes(cell.status)) {
          errors.push(`${at}: unknown status "${cell.status}"`);
          continue;
        }
        if (cell.status === 'tested' || cell.status === 'device') {
          if (typeof cell.evidence !== 'string' || !cell.evidence.trim()) {
            errors.push(`${at}: ${cell.status} without evidence`);
            continue;
          }
        } else if (cell.evidence !== undefined) {
          errors.push(
            `${at}: only a tested or device cell has evidence; use note`,
          );
          continue;
        }
        const file = cell.evidence && evidencePath(cell.evidence);
        if (cell.status === 'tested') {
          if (!safePath(file) || !exists(file)) {
            errors.push(`${at}: evidence path does not exist: ${file}`);
            continue;
          }
          const all = runs(file);
          const jobs = all.filter((j) => !j.when);
          if (!jobs.length) {
            const partial = all.map(
              (j) => `; ${j.workflow}: ${j.job} runs it ${j.when}`,
            );
            errors.push(
              `${at}: no blocking job runs ${file} on every pull request${partial.join('')}; mark it preview, or run it in CI`,
            );
            continue;
          }
          const named = namedJob(cell.evidence);
          if (!named)
            errors.push(
              `${at}: evidence must name the workflow and job that run it: "${file} (<workflow>.yml: <job>; ...)"`,
            );
          else if (
            !jobs.some(
              (j) => j.workflow === named.workflow && j.job === named.job,
            )
          )
            // Naming a job that runs the file only sometimes is not enough.
            errors.push(
              `${at}: ${named.workflow}: ${named.job} does not run ${file}; it runs in ${jobs.map((j) => `${j.workflow}: ${j.job}`).join(', ')}`,
            );
          if (group.title === servicesGroup) {
            if (!markers.has(file))
              markers.set(file, verifiedServices(read(file) ?? ''));
            const listed = markers.get(file);
            const service = serviceOf(row.id);
            if (
              ![
                ...(listed.get('all') ?? []),
                ...(listed.get(target) ?? []),
              ].includes(service)
            )
              errors.push(
                `${at}: ${file} has no "feature-matrix verifies: ${service}" line for ${target}; list the service there only if its check fails the job when ${service} is absent or misbehaves, else mark the cell preview`,
              );
          }
        }
        if (cell.status === 'device') {
          if (!file.startsWith(evidenceDirectory) || !safePath(file)) {
            errors.push(
              `${at}: device evidence must be a run record under ${evidenceDirectory}: ${file}`,
            );
            continue;
          }
          if (!records.has(file)) {
            const text = record(file);
            records.set(
              file,
              text === undefined
                ? { missing: true }
                : parseRecord(text, targets, exists),
            );
          }
          const parsed = records.get(file);
          if (parsed.missing)
            errors.push(`${at}: device run record does not exist: ${file}`);
          else if (parsed.errors.length)
            errors.push(`${at}: ${file}: ${parsed.errors.join('; ')}`);
          else if (!parsed.targets.includes(target))
            errors.push(`${at}: ${file} is not a run on ${target}`);
        }
      }
      rows.push({ id: row.id, feature: row.feature, cells });
    }
    groups.push({ title: group.title, note: group.note, rows });
  }
  return { targets, groups, errors };
}

/** The problems with the data; empty when it is valid. */
export function validate(data, checks = repositoryChecks) {
  return expand(data, checks).errors;
}

export function count(matrix) {
  const zero = () => Object.fromEntries(statuses.map((s) => [s, 0]));
  const total = zero();
  const perTarget = Object.fromEntries(matrix.targets.map((t) => [t, zero()]));
  for (const group of matrix.groups)
    for (const row of group.rows)
      for (const target of matrix.targets) {
        const status = row.cells[target].status;
        if (!(status in total)) continue;
        total[status]++;
        perTarget[target][status]++;
      }
  return { total, perTarget };
}

const tableCell = (text) => String(text).replaceAll('|', '\\|');
const table = (head, rows) =>
  [head, head.map(() => '---'), ...rows]
    .map((cells) => '| ' + cells.map(tableCell).join(' | ') + ' |')
    .join('\n');

/** Groups a row's targets by the text `pick` returns for their cell. */
function byText(matrix, row, pick) {
  const found = new Map();
  for (const target of matrix.targets) {
    const text = pick(row.cells[target]);
    if (text) found.set(text, [...(found.get(text) ?? []), target]);
  }
  return found;
}

/** The markdown, before formatting. */
export function render(data, checks = repositoryChecks) {
  const matrix = expand(data, checks);
  const { total, perTarget } = count(matrix);
  const cells = statuses.reduce((sum, s) => sum + total[s], 0);
  const out = [
    '# Feature matrix',
    '<!-- Generated by scripts/feature-matrix.mjs from docs/features.json. Do not edit; change the JSON and run `node scripts/feature-matrix.mjs`. -->',
    'A cell says `tested` only when an automated test in this repository runs that feature on that target and a blocking pull-request job in `.github/workflows` runs that test; it says `device` only when it cites a committed record of a run on a physical device, an emulator or a simulator. The evidence, and whether the run used a device, an emulator or a simulator, is listed under [Evidence](#evidence). No `tested` cell claims a physical device.',
    '- **tested**: an automated test runs it on that target in a blocking pull-request job. For a native target that job uses an emulator or a simulator, never a physical device; a check that a blocking job runs on an emulator makes a cell `tested`, not `device`.\n- **device**: a recorded run on a physical device, an emulator or a simulator verified it; the cell cites the record of the run under [`docs/evidence/`](evidence/README.md).\n- **preview**: implemented on main, with no automated test on that target.\n- **in progress**: in an open pull request, not on main.\n- **no**: not implemented on that target.',
    '## Counts',
    `${cells} cells: ${matrix.groups.reduce((n, g) => n + g.rows.length, 0)} features on ${matrix.targets.length} targets.`,
    table(
      ['Status', 'Cells'],
      statuses.map((s) => [cellText[s], total[s]]),
    ),
    table(
      ['Target', ...statuses.map((s) => cellText[s])],
      matrix.targets.map((t) => [
        '`' + t + '`',
        ...statuses.map((s) => perTarget[t][s]),
      ]),
    ),
  ];
  const evidence = [];
  const device = [];
  for (const group of matrix.groups) {
    out.push('## ' + group.title);
    if (group.note) out.push(group.note);
    out.push(
      table(
        ['Feature', ...matrix.targets],
        group.rows.map((row) => [
          row.feature,
          ...matrix.targets.map((t) => cellText[row.cells[t].status] ?? '?'),
        ]),
      ),
    );
    const notes = [];
    for (const row of group.rows) {
      for (const [note, targets] of byText(matrix, row, (c) => c.note))
        notes.push(`- ${row.feature}, ${targets.join(', ')}: ${note}`);
      for (const [text, targets] of byText(matrix, row, (c) =>
        c.status === 'tested' ? c.evidence : undefined,
      ))
        evidence.push(`- ${row.feature}, ${targets.join(', ')}: ${text}`);
      for (const [text, targets] of byText(matrix, row, (c) =>
        c.status === 'device' ? c.evidence : undefined,
      ))
        device.push(`- ${row.feature}, ${targets.join(', ')}: ${text}`);
    }
    if (notes.length) out.push('Notes:', notes.join('\n'));
  }
  out.push(
    '## Evidence',
    "`node scripts/feature-matrix.mjs --check` (`pnpm docs:check`, in the `lint` job) enforces this list. A `tested` cell names the test file that covers it, then the workflow and job that run it, and what it checks; the check fails unless that job runs the file on every pull request, without `continue-on-error`, through commands whose failure fails the job (`scripts/ci-runs.mjs`). A run that happens on some pull requests only is no evidence: a workflow with a `paths` filter, or a job gated on which files changed (the `macos` and `windows` jobs of `desktop-runtime.yml`). In the SDK services group the cited file must also carry a line `feature-matrix verifies: <service>, ...` (or `feature-matrix verifies on <target>, ...: <service>, ...`) that lists the cell's service: it lists only the services whose check fails the job when the service is absent or misbehaves, never one that only warns. A `device` cell names a run record under `docs/evidence/`: the date, the target, the OS version, whether a physical device, an emulator or a simulator ran it, the script and the result. The check fails if the record is missing a field, names a script that is not in the repository, or does not list the cell's target. The raw output of device runs is not in the repository.",
  );
  if (evidence.length) out.push('### Tested', evidence.join('\n'));
  if (device.length) out.push('### Device runs', device.join('\n'));
  if (!evidence.length && !device.length) out.push('No cell has evidence.');
  return out.join('\n\n') + '\n';
}

/** Formats the markdown with the repository's Prettier configuration. */
export async function format(markdown) {
  let prettier;
  try {
    prettier = await import('prettier');
  } catch {
    throw new Error(
      'Cannot import prettier. Run `corepack pnpm install` at the repository root.',
    );
  }
  const config = (await prettier.resolveConfig(outputFile)) ?? {};
  return prettier.format(markdown, { ...config, parser: 'markdown' });
}

async function main(args) {
  const data = load();
  const errors = validate(data);
  if (errors.length) {
    console.error('docs/features.json is invalid:\n  ' + errors.join('\n  '));
    return 1;
  }
  const rendered = await format(render(data));
  if (!args.includes('--check')) {
    writeFileSync(outputFile, rendered);
    console.log('Wrote docs/features.md');
    return 0;
  }
  const current = existsSync(outputFile)
    ? readFileSync(outputFile, 'utf8')
    : undefined;
  if (current !== rendered) {
    console.error(
      'docs/features.md is out of date. Run `node scripts/feature-matrix.mjs`.',
    );
    return 1;
  }
  console.log('docs/features.md is up to date');
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
