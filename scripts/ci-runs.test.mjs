import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  blockingRuns,
  combinations,
  evaluate,
  pullRequestRuns,
} from './ci-runs.mjs';

/** A checkout with the given files; returns the files blocking PR jobs run. */
function runsIn(files) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ci-runs-test-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(base, name)), { recursive: true });
      writeFileSync(path.join(base, name), text);
    }
    const runs = blockingRuns(base);
    return Object.fromEntries(
      [...runs].map(([file, jobs]) => [
        file,
        jobs.map((j) => `${j.workflow}:${j.job}`).sort(),
      ]),
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const workflow = (steps, extra = '') => `
on:
  pull_request:
jobs:
  check:
${extra}
    runs-on: ubuntu-24.04
    steps:
${steps}
`;
const step = (run) =>
  `      - run: |\n${run
    .trim()
    .split('\n')
    .map((l) => '          ' + l)
    .join('\n')}\n`;
const tests = Object.fromEntries(
  ['a', 'b', 'c', 'd'].map((n) => [`t/${n}.mjs`, '']),
);

test('a file a blocking pull-request step runs counts; a mention does not', () => {
  const runs = runsIn({
    ...tests,
    '.github/workflows/ci.yml': workflow(
      step(`
# node t/b.mjs
echo node t/c.mjs
node t/a.mjs --flag t/d.mjs
`),
    ),
  });
  assert.deepEqual(runs, { 't/a.mjs': ['ci.yml:check'] });
});

test('only a workflow that runs on pull requests counts', () => {
  const runs = runsIn({
    ...tests,
    '.github/workflows/push.yml': `on:\n  push:\n  workflow_dispatch:\njobs:\n  j:\n    runs-on: ubuntu-24.04\n    steps:\n${step('node t/a.mjs')}`,
    '.github/workflows/pr.yml': `on: [push, pull_request]\njobs:\n  j:\n    runs-on: ubuntu-24.04\n    steps:\n${step('node t/b.mjs')}`,
  });
  assert.deepEqual(runs, { 't/b.mjs': ['pr.yml:j'] });
});

test('continue-on-error jobs and steps and unprovable conditions do not count', () => {
  const runs = runsIn({
    ...tests,
    '.github/workflows/ci.yml': `
on: pull_request
jobs:
  allowed:
    continue-on-error: true
    runs-on: ubuntu-24.04
    steps:
      - run: node t/a.mjs
  blocking:
    runs-on: ubuntu-24.04
    steps:
      - run: node t/b.mjs
        continue-on-error: true
      - run: node t/c.mjs
        if: github.event_name == 'push'
      - run: node t/d.mjs
        if: always()
  tagged:
    if: startsWith(github.ref, 'refs/tags/')
    runs-on: ubuntu-24.04
    steps:
      - run: node t/a.mjs
`,
  });
  assert.deepEqual(runs, { 't/d.mjs': ['ci.yml:blocking'] });
});

test('a matrix entry that may fail does not count; the others do', () => {
  const runs = runsIn({
    ...tests,
    '.github/workflows/ci.yml': `
on: pull_request
jobs:
  engines:
    strategy:
      matrix:
        engine: [a, b]
    continue-on-error: \${{ matrix.engine == 'a' }}
    runs-on: ubuntu-24.04
    steps:
      - run: node t/\${{ matrix.engine }}.mjs
      - if: matrix.engine == 'b'
        run: node t/c.mjs
`,
  });
  assert.deepEqual(runs, {
    't/b.mjs': ['ci.yml:engines'],
    't/c.mjs': ['ci.yml:engines'],
  });
});

test('scripts are followed, and a skipped branch does not count', () => {
  const runs = runsIn({
    ...tests,
    'run.sh': `#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
node "$here/t/a.mjs"
if [[ "\${SKIP_B:-0}" != 1 ]]; then
  node "$here/t/b.mjs"
fi
case "$1" in
  fast) node "$here/t/c.mjs" ;;
  *) node "$here/t/d.mjs" ;;
esac
`,
    '.github/workflows/ci.yml': workflow(step('SKIP_B=1 bash run.sh fast')),
  });
  assert.deepEqual(runs, {
    'run.sh': ['ci.yml:check'],
    't/a.mjs': ['ci.yml:check'],
    't/c.mjs': ['ci.yml:check'],
  });
});

test('under an unknown condition only what every branch runs counts', () => {
  const runs = runsIn({
    ...tests,
    'run.sh': `set -e
wrap() {
  if [[ -z "\${DISPLAY:-}" ]]; then
    xvfb-run -a -s "-screen 0 1x1x24" "$@"
  else
    env -u X "$@"
  fi
}
wrap node t/a.mjs
if [[ -n "\${DISPLAY:-}" ]]; then node t/b.mjs; fi
if [[ -n "\${DISPLAY:-}" ]]; then exit 1; fi
node t/c.mjs
`,
    '.github/workflows/ci.yml': workflow(step('bash run.sh')),
  });
  assert.deepEqual(runs, {
    'run.sh': ['ci.yml:check'],
    't/a.mjs': ['ci.yml:check'],
    't/c.mjs': ['ci.yml:check'],
  });
});

test('a successful exit on an unknown branch stops what follows from counting', () => {
  const runs = runsIn({
    ...tests,
    'run.sh': `set -e
node t/a.mjs
if [[ -n "\${ANY:-}" ]]; then exit; fi
node t/b.mjs
`,
    '.github/workflows/ci.yml': workflow(step('bash run.sh')),
  });
  assert.deepEqual(Object.keys(runs).sort(), ['run.sh', 't/a.mjs']);
});

test('a command whose failure cannot fail the step does not count', () => {
  const runs = runsIn({
    ...tests,
    '.github/workflows/ci.yml': workflow(
      step(`
node t/a.mjs || true
node t/b.mjs && echo done
node t/c.mjs &
node t/d.mjs || node t/d.mjs
`),
    ),
  });
  assert.deepEqual(runs, { 't/d.mjs': ['ci.yml:check'] });
});

test('loops, exec and source leave nothing assumed', () => {
  const runs = runsIn({
    ...tests,
    'run.sh': `set -e
mode=fast
while read -r line; do mode=slow; done < list.txt
if [[ "$mode" == fast ]]; then node t/b.mjs; fi
for n in d; do node "t/$n.mjs"; done
`,
    'exec.sh': `set -e
exec node t/a.mjs
node t/c.mjs
`,
    'source.sh': `set -e
here=$(pwd)
skip=0
source ./settings.sh
if [[ "$skip" == 0 ]]; then node "$here/t/c.mjs"; fi
`,
    '.github/workflows/ci.yml': workflow(
      step('bash run.sh\nbash exec.sh\nbash source.sh'),
    ),
  });
  assert.deepEqual(Object.keys(runs).sort(), [
    'exec.sh',
    'run.sh',
    'source.sh',
    't/a.mjs',
    't/d.mjs',
  ]);
});

test('the last command of a script without set -e counts with its && list', () => {
  const runs = runsIn({
    ...tests,
    'run.sh': `node t/a.mjs
node t/b.mjs && node t/c.mjs
`,
    '.github/workflows/ci.yml': workflow(step('bash run.sh')),
  });
  assert.deepEqual(Object.keys(runs).sort(), ['run.sh', 't/b.mjs', 't/c.mjs']);
});

test('npm and pnpm scripts, node --test globs and working directories', () => {
  const runs = runsIn({
    'pnpm-workspace.yaml': 'packages:\n  - pkg\n',
    'package.json': JSON.stringify({
      scripts: { check: 'node t/root.mjs' },
    }),
    't/root.mjs': '',
    'pkg/package.json': JSON.stringify({
      scripts: {
        test: 'node --test tests/*.test.mjs && npm run more',
        more: 'python3 tests/check.py',
        'e2e:one': 'node tests/e2e.mjs one',
      },
    }),
    'pkg/tests/x.test.mjs': '',
    'pkg/tests/y.test.mjs': '',
    'pkg/tests/check.py': '',
    'pkg/tests/e2e.mjs': '',
    '.github/workflows/ci.yml': `
on: pull_request
jobs:
  unit:
    runs-on: ubuntu-24.04
    defaults:
      run:
        working-directory: pkg
    steps:
      - run: npm test
      - run: pnpm -w check
      - working-directory: .
        run: corepack pnpm --dir pkg run e2e:one
`,
  });
  assert.deepEqual(Object.keys(runs).sort(), [
    'pkg/tests/check.py',
    'pkg/tests/e2e.mjs',
    'pkg/tests/x.test.mjs',
    'pkg/tests/y.test.mjs',
    't/root.mjs',
  ]);
});

/** Every pull-request run of each file in a checkout, with its `when`. */
function allRunsIn(files) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ci-runs-test-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(base, name)), { recursive: true });
      writeFileSync(path.join(base, name), text);
    }
    return Object.fromEntries(
      [...pullRequestRuns(base)].map(([file, jobs]) => [
        file,
        jobs.map(
          (j) => `${j.workflow}:${j.job}${j.when ? ` (${j.when})` : ''}`,
        ),
      ]),
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const job = (name, run, extra = '') =>
  `  ${name}:\n${extra}    runs-on: ubuntu-24.04\n    steps:\n      - run: ${run}\n`;

test('a path filter proves nothing for a change elsewhere', () => {
  const files = {
    ...tests,
    '.github/workflows/paths.yml': `on:\n  pull_request:\n    paths: ['src/**']\njobs:\n${job('j', 'node t/a.mjs')}`,
    '.github/workflows/ignore.yml': `on:\n  pull_request:\n    paths-ignore: ['docs/**']\njobs:\n${job('j', 'node t/b.mjs')}`,
    '.github/workflows/other.yml': `on:\n  pull_request:\n    paths-ignore: ['.github/workflows/paths.yml']\njobs:\n${job('j', 'node t/c.mjs')}`,
    '.github/workflows/branches.yml': `on:\n  pull_request:\n    branches: [release]\njobs:\n${job('j', 'node t/d.mjs')}`,
  };
  assert.deepEqual(runsIn(files), { 't/c.mjs': ['other.yml:j'] });
  const all = allRunsIn(files);
  assert.deepEqual(all['t/a.mjs'], [
    'paths.yml:j (only when a pull request changes src/**)',
  ]);
  assert.deepEqual(all['t/b.mjs'], [
    'ignore.yml:j (not when a pull request changes only docs/**)',
  ]);
  assert.deepEqual(all['t/d.mjs'], [
    'branches.yml:j (only on pull requests against release)',
  ]);
});

test("a job gated on another job's output, or needing one, proves nothing", () => {
  const files = {
    ...tests,
    '.github/workflows/ci.yml': `on: pull_request
jobs:
  changes:
    runs-on: ubuntu-24.04
    outputs:
      runtime: \${{ steps.diff.outputs.runtime }}
    steps:
      - id: diff
        run: echo runtime=true >> "$GITHUB_OUTPUT"
${job('always', 'node t/a.mjs', '    needs: changes\n')}${job('gated', 'node t/b.mjs', "    needs: changes\n    if: needs.changes.outputs.runtime == 'true'\n")}${job('after', 'node t/c.mjs', '    needs: [changes, gated]\n')}`,
  };
  assert.deepEqual(runsIn(files), { 't/a.mjs': ['ci.yml:always'] });
  const all = allRunsIn(files);
  assert.deepEqual(all['t/b.mjs'], [
    "ci.yml:gated (only when needs.changes.outputs.runtime == 'true')",
  ]);
  assert.match(
    all['t/c.mjs'][0],
    /^ci\.yml:after \(after gated, which runs only when/,
  );
});

test("an action's script input is parsed as the shell it runs", () => {
  const runs = runsIn({
    ...tests,
    'pkg/t/e.mjs': '',
    '.github/workflows/ci.yml': `on: pull_request
jobs:
  emulator:
    runs-on: ubuntu-24.04
    steps:
      - uses: reactivecircus/android-emulator-runner@v2
        with:
          api-level: 35
          working-directory: pkg
          script: |
            # node t/e.mjs
            node t/e.mjs --serial emulator-5554 --out "$RUNNER_TEMP/out.json"
            echo node ../t/a.mjs
      - uses: some/other-action@v1
        with:
          script: node t/b.mjs
`,
  });
  assert.deepEqual(runs, { 'pkg/t/e.mjs': ['ci.yml:emulator'] });
});

test('github.workspace is the checkout, so a branch on it can be decided', () => {
  const runs = runsIn({
    ...tests,
    'run.sh': `set -e
if [[ -n "\${RUNTIME:-}" ]]; then node t/a.mjs; fi
`,
    '.github/workflows/ci.yml': `on: pull_request
jobs:
  j:
    runs-on: ubuntu-24.04
    steps:
      - env:
          RUNTIME: \${{ github.workspace }}/bin/runtime
        run: bash run.sh
`,
  });
  assert.deepEqual(Object.keys(runs).sort(), ['run.sh', 't/a.mjs']);
});

test('GitHub expressions are evaluated per matrix combination', () => {
  assert.equal(evaluate(true, {}), true);
  assert.equal(evaluate("${{ matrix.os != 'mac' }}", { os: 'linux' }), true);
  assert.equal(evaluate("matrix.os == 'mac'", { os: 'linux' }), false);
  assert.equal(evaluate('always()', {}), true);
  assert.equal(evaluate("github.ref == 'refs/heads/main'", {}), undefined);
  assert.deepEqual(combinations({ a: [1, 2], b: ['x'] }), [
    { a: 1, b: 'x' },
    { a: 2, b: 'x' },
  ]);
  assert.deepEqual(
    combinations({ a: [1, 2], exclude: [{ a: 1 }], include: [{ a: 3 }] }),
    [{ a: 2 }, { a: 3 }],
  );
  assert.equal(combinations('${{ fromJSON(x) }}'), undefined);
});

test('this repository: what CI runs and what it skips', () => {
  const runs = blockingRuns();
  const jobs = (file) =>
    (runs.get(file) ?? []).map((j) => `${j.workflow}: ${j.job}`).sort();
  // projects-smoke.sh runs in both, with the desktop runtime in the second.
  assert.deepEqual(jobs('packages/platform/tests/cli/browser-smoke.mjs'), [
    'desktop-runtime.yml: linux',
    'test.yml: projects',
  ]);
  assert.deepEqual(jobs('apps/showcase/tests/showcase.e2e.mjs'), [
    'test.yml: showcase',
  ]);
  assert.deepEqual(jobs('apps/showreel/tests/web.e2e.mjs'), [
    'test.yml: showreel',
  ]);
  assert.ok(jobs('packages/platform/tests/webgl/ps4-host.test.tsx').length);
  assert.ok(jobs('packages/platform/tests/focus-visibility.test.tsx').length);
  // The suite skips the title bar test; it blocks as its own step.
  assert.deepEqual(jobs('packages/host-desktop/tests/chrome/run.mjs'), [
    'desktop-runtime.yml: linux',
  ]);
  assert.deepEqual(jobs('packages/platform/tests/cli/desktop-smoke.sh'), [
    'desktop-runtime.yml: linux',
  ]);
  // The emulator runner's script input.
  assert.deepEqual(
    jobs('packages/platform/tests/native-device/android-probe.mjs'),
    ['android.yml: android', 'android.yml: android-services'],
  );
  // Video on a phone emulator of its own, apart from the service checks.
  assert.deepEqual(
    jobs('packages/platform/tests/native-device/android-video.mjs'),
    ['android.yml: android-video'],
  );
  // macOS and Windows run only when the changes job says the runtime changed.
  assert.deepEqual(jobs('packages/host-desktop/native/tests/run.sh'), [
    'desktop-runtime.yml: linux',
  ]);
  const gated = pullRequestRuns()
    .get('packages/host-desktop/native/tests/run.sh')
    .filter((j) => j.when)
    .map((j) => j.job)
    .sort();
  assert.deepEqual(gated, ['macos', 'windows']);
});
