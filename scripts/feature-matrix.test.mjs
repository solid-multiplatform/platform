import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  count,
  evidencePath,
  expand,
  load,
  parseRecord,
  render,
  statuses,
  validate,
  verifiedServices,
} from './feature-matrix.mjs';

const script = fileURLToPath(new URL('./feature-matrix.mjs', import.meta.url));
const matrix = (cell, extra = {}) => ({
  targets: ['web', 'roku'],
  groups: [
    {
      title: 'Group',
      rows: [
        {
          id: 'row',
          feature: 'Feature',
          default: { status: 'unavailable' },
          cells: { web: cell },
          ...extra,
        },
      ],
    },
  ],
});
const record = (fields = {}) =>
  Object.entries({
    Date: '2026-11-18',
    Targets: '`web`',
    Device: 'emulator: an API 36 phone',
    OS: 'Android 16 (API 36)',
    Script: '`tests/run.mjs`',
    Result: '35 passed, 0 failed',
    Source: 'docs/targets/android.md',
    ...fields,
  })
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `| ${k} | ${v} |`)
    .join('\n');
const unitJob = [{ workflow: 'test.yml', job: 'unit' }];
// Everything exists, runs in test.yml: unit, and the one record is valid.
const ok = {
  exists: () => true,
  runs: () => unitJob,
  record: (file) => (file === 'docs/evidence/run.md' ? record() : undefined),
};

test('a tested cell without evidence is rejected', () => {
  assert.match(
    validate(matrix({ status: 'tested' }), ok).join('\n'),
    /row \/ web: tested without evidence/,
  );
});

test('a tested cell whose evidence path is missing is rejected', () => {
  const data = matrix({
    status: 'tested',
    evidence: 'packages/nowhere/missing.test.ts (test.yml: unit)',
  });
  assert.match(
    validate(data, { ...ok, exists: () => false }).join('\n'),
    /evidence path does not exist: packages\/nowhere\/missing\.test\.ts/,
  );
  assert.deepEqual(validate(data, ok), []);
});

test('evidence outside the repository is rejected', () => {
  for (const evidence of [
    '/etc/hostname (test.yml: unit)',
    '../a.ts (test.yml: unit)',
  ])
    assert.match(
      validate(matrix({ status: 'tested', evidence }), ok).join('\n'),
      /evidence path does not exist/,
    );
});

test('a tested cell whose file no blocking pull-request job runs is rejected', () => {
  const data = matrix({
    status: 'tested',
    evidence: 'tests/cli/desktop-smoke.sh (test.yml: unit; a first frame)',
  });
  assert.match(
    validate(data, { ...ok, runs: () => [] }).join('\n'),
    /row \/ web: no blocking job runs tests\/cli\/desktop-smoke\.sh on every pull request; mark it preview/,
  );
});

test('a run that does not prove the file on every pull request is no evidence', () => {
  const data = matrix({
    status: 'tested',
    evidence: 'tests/run.sh (desktop-runtime.yml: macos; headless tests)',
  });
  const gated = [
    {
      workflow: 'desktop-runtime.yml',
      job: 'macos',
      when: "only when needs.changes.outputs.runtime == 'true'",
    },
  ];
  assert.match(
    validate(data, { ...ok, runs: () => gated }).join('\n'),
    /no blocking job runs tests\/run\.sh on every pull request; desktop-runtime\.yml: macos runs it only when needs\.changes/,
  );
  // Another job proving it does not make the gated job the evidence.
  assert.match(
    validate(data, {
      ...ok,
      runs: () => [...gated, { workflow: 'desktop-runtime.yml', job: 'linux' }],
    }).join('\n'),
    /desktop-runtime\.yml: macos does not run tests\/run\.sh; it runs in desktop-runtime\.yml: linux/,
  );
});

test('a tested cell must name a workflow and job that run the file', () => {
  const named = (evidence) =>
    validate(matrix({ status: 'tested', evidence }), ok).join('\n');
  assert.equal(named('tests/a.test.ts (test.yml: unit; checks a)'), '');
  assert.match(
    named('tests/a.test.ts (the host suite runs it)'),
    /must name the workflow and job that run it/,
  );
  assert.match(
    named('tests/a.test.ts (test.yml: browser; checks a)'),
    /test\.yml: browser does not run tests\/a\.test\.ts; it runs in test\.yml: unit/,
  );
  assert.match(
    named('tests/a.test.ts (other.yml: unit)'),
    /other\.yml: unit does not run/,
  );
});

test('a tested service cell must cite a file that says its check can fail', () => {
  const services = (cells) => ({
    targets: ['web', 'roku'],
    groups: [
      {
        title: 'SDK services',
        rows: [
          {
            id: 'service-settings',
            feature: '`settings`',
            default: { status: 'unavailable' },
            cells,
          },
        ],
      },
    ],
  });
  const tested = {
    status: 'tested',
    evidence: 'tests/probe.mjs (test.yml: unit; reads back)',
  };
  const reading = (text) => ({ ...ok, read: () => text });
  const errors = (data, text) => validate(data, reading(text)).join('\n');

  // Listed, on its own line of a comment or among others.
  for (const text of [
    '// feature-matrix verifies: settings\n',
    '# feature-matrix verifies: links, settings, locale\nrun\n',
    '// feature-matrix verifies: links\n// feature-matrix verifies: settings',
  ])
    assert.equal(errors(services({ web: tested }), text), '', text);
  // No marker at all.
  assert.match(
    errors(services({ web: tested }), 'test("settings", () => {});\n'),
    /SDK services \/ service-settings \/ web: tests\/probe\.mjs has no "feature-matrix verifies: settings" line for web; .*else mark the cell preview/,
  );
  // A marker that does not list the service: a prefix is not the name.
  assert.match(
    errors(services({ web: tested }), '// feature-matrix verifies: links, set'),
    /has no "feature-matrix verifies: settings" line for web/,
  );
  assert.match(
    errors(
      services({ web: tested }),
      '// feature-matrix verifies: linksettings',
    ),
    /has no "feature-matrix verifies: settings" line/,
  );
  // A line for other targets only does not count here.
  const scoped = '// feature-matrix verifies on roku, ios: settings\n';
  assert.match(
    errors(services({ web: tested }), scoped),
    /service-settings \/ web: .* line for web/,
  );
  assert.equal(errors(services({ roku: tested }), scoped), '');
  // Other groups, and cells that are not tested, need no marker.
  assert.equal(errors(matrix(tested), ''), '');
  assert.equal(errors(services({ web: { status: 'preview' } }), ''), '');
});

test('the marker lines are read per target', () => {
  assert.deepEqual(
    Object.fromEntries(
      verifiedServices(
        [
          '// feature-matrix verifies: settings, links',
          '# feature-matrix verifies on ios: battery',
          'feature-matrix verifies on android, android-tv: maps,contacts.',
        ].join('\n'),
      ),
    ),
    {
      all: ['settings', 'links'],
      ios: ['battery'],
      android: ['maps', 'contacts'],
      'android-tv': ['maps', 'contacts'],
    },
  );
});

test('an unknown status is rejected', () => {
  assert.match(
    validate(matrix({ status: 'shipped' }), ok).join('\n'),
    /unknown status "shipped"/,
  );
});

test('evidence on a cell that is not tested or a device run is rejected', () => {
  assert.match(
    validate(matrix({ status: 'preview', evidence: 'README.md' }), ok).join(
      '\n',
    ),
    /only a tested or device cell has evidence/,
  );
});

test('a device cell without evidence is rejected', () => {
  assert.match(
    validate(matrix({ status: 'device' }), ok).join('\n'),
    /row \/ web: device without evidence/,
  );
});

test('device evidence must be a run record under docs/evidence/', () => {
  for (const evidence of [
    'handoff/roku-device/result.txt (device run)',
    'packages/platform/tests/a.test.ts (job)',
    'docs/evidence/../../outside.md',
  ])
    assert.match(
      validate(matrix({ status: 'device', evidence }), ok).join('\n'),
      /device evidence must be a run record under docs\/evidence\//,
    );
  assert.match(
    validate(
      matrix({ status: 'device', evidence: 'docs/evidence/gone.md (run)' }),
      ok,
    ).join('\n'),
    /device run record does not exist: docs\/evidence\/gone\.md/,
  );
  assert.deepEqual(
    validate(
      matrix({ status: 'device', evidence: 'docs/evidence/run.md (35 rows)' }),
      ok,
    ),
    [],
  );
});

test('a device cell must be on a target its record lists', () => {
  const data = matrix(undefined, {
    cells: {
      'web,roku': { status: 'device', evidence: 'docs/evidence/run.md' },
    },
  });
  assert.deepEqual(validate(data, ok), [
    'Group / row / roku: docs/evidence/run.md is not a run on roku',
  ]);
});

test('a run record states every field, and no identifiers', () => {
  const targets = ['web', 'roku'];
  const exists = (file) => file === 'tests/run.mjs';
  const errors = (fields, extra = '') =>
    parseRecord(record(fields) + extra, targets, exists).errors;
  assert.deepEqual(errors({}), []);
  assert.deepEqual(errors({ OS: undefined }), ['no OS']);
  assert.deepEqual(errors({ Date: 'November' }), [
    'Date is not YYYY-MM-DD: November',
  ]);
  assert.deepEqual(errors({ Targets: '`tv`' }), ['unknown target "tv"']);
  assert.deepEqual(errors({ Device: 'a TV' }), [
    'Device must start with physical, emulator or simulator',
  ]);
  assert.deepEqual(errors({ Script: '`tests/gone.mjs`' }), [
    'Script names no file in the repository: `tests/gone.mjs`',
  ]);
  assert.deepEqual(errors({}, '\nThe TV was at 192.168.1.20.'), [
    'contains an IP address',
  ]);
  assert.deepEqual(errors({}, '\nadb -s emulator-5554'), [
    'contains a device serial',
  ]);
  assert.deepEqual(errors({}, '\nMAC 00:1a:2b:3c:4d:5e'), [
    'contains a MAC address',
  ]);
});

test('a row must cover every target', () => {
  assert.match(
    validate(matrix({ status: 'preview' }, { default: undefined }), ok).join(
      '\n',
    ),
    /row \/ roku: no cell and the row has no default/,
  );
  assert.match(
    validate(matrix({ status: 'preview' }, { cells: { tv: {} } }), ok).join(
      '\n',
    ),
    /unknown target "tv"/,
  );
});

test('a key lists several targets and the default fills the rest', () => {
  const data = matrix(undefined, {
    cells: { 'web,roku': { status: 'preview', note: 'Both.' } },
  });
  const { groups, errors } = expand(data, ok);
  assert.deepEqual(errors, []);
  assert.equal(groups[0].rows[0].cells.roku.note, 'Both.');
  assert.equal(evidencePath(' a/b.test.ts (job)'), 'a/b.test.ts');
});

test('the render states the counts per status and lists the evidence', () => {
  const data = matrix({
    status: 'tested',
    evidence: 'tests/a.test.ts (test.yml: unit)',
  });
  const markdown = render(data, ok);
  assert.match(markdown, /2 cells: 1 features on 2 targets\./);
  assert.match(markdown, /\| tested \| 1 \|/);
  assert.match(markdown, /\| device \| 0 \|/);
  assert.match(markdown, /\| no \| 1 \|/);
  assert.match(markdown, /\| `roku` \| 0 \| 0 \| 0 \| 0 \| 1 \|/);
  assert.match(markdown, /### Tested\n\n- Feature, web: tests\/a\.test\.ts/);
});

test('a device cell is counted and listed as a device run', () => {
  const data = matrix({
    status: 'device',
    evidence: 'docs/evidence/run.md (35 rows, 0 failed)',
  });
  const { total } = count(expand(data, ok));
  assert.equal(total.device, 1);
  const markdown = render(data, ok);
  assert.match(markdown, /\| device \| 1 \|/);
  assert.match(markdown, /\| `web` \| 0 \| 1 \| 0 \| 0 \| 0 \|/);
  assert.match(
    markdown,
    /### Device runs\n\n- Feature, web: docs\/evidence\/run\.md/,
  );
});

test('docs/features.json is valid and every cell is counted', () => {
  const data = load();
  assert.deepEqual(validate(data), []);
  const expanded = expand(data);
  const { total } = count(expanded);
  const rows = expanded.groups.reduce((n, g) => n + g.rows.length, 0);
  assert.equal(
    statuses.reduce((sum, s) => sum + total[s], 0),
    rows * expanded.targets.length,
  );
  assert.equal(expanded.targets.length, 13);
});

test('docs/features.md is up to date', () => {
  const run = spawnSync(process.execPath, [script, '--check'], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
});
