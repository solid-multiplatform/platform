#!/usr/bin/env node
// Proves the development overflow audit (packages/platform/src/core/
// overflowAudit.ts) is stripped from production bundles.
//
// Builds packages/platform/tests/verify/fixtures/prod-app with Vite in
// production mode against the built package, the way an app made by
// `solid-platform init` builds, and reads the bundle. The fixture overflows
// on purpose, so a development build would report it. The bundle must hold
// the fixture's own text and none of the audit's string literals
// (identifiers are mangled; literals survive minification).
//
// Run `corepack pnpm build` first. Exit 0 on a clean bundle, 1 otherwise.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const platform = join(root, 'packages/platform');
const fixture = join(platform, 'tests/verify/fixtures/prod-app');
const auditBuilt = join(platform, 'dist/src/core/overflowAudit.js');
const FIXTURE_TEXT = 'prod-strip fixture: this label overflows its clip';
// String literals only overflowAudit.ts holds: the reporter's prefix, verb
// and hint, and the opt-out flag the walk reads.
const MARKERS = [
  '[overflow]',
  'spills out of its panel',
  'Development builds only',
  'overflowAuditIgnore',
];

const started = performance.now();
const fail = (message) => {
  console.error(`prod-strip: FAIL ${message}`);
  process.exit(1);
};

// The check reads the built package, so a stale build would prove nothing.
if (!existsSync(auditBuilt)) {
  fail(`${relative(root, auditBuilt)} is missing; run corepack pnpm build`);
}
for (const [source, built] of [
  ['src/core/overflowAudit.ts', 'dist/src/core/overflowAudit.js'],
  ['src/core/elementNode.ts', 'dist/src/core/elementNode.js'],
  ['src/core/env.ts', 'dist/src/core/env.js'],
  ['src/core/config.ts', 'dist/src/core/config.js'],
]) {
  if (
    statSync(join(platform, source)).mtimeMs >
    statSync(join(platform, built)).mtimeMs
  ) {
    fail(
      `packages/platform/${source} is newer than its build; run corepack pnpm build`,
    );
  }
}
// A marker that left the module would make the check pass vacuously.
const auditSource = readFileSync(auditBuilt, 'utf8');
for (const marker of MARKERS) {
  if (!auditSource.includes(marker)) {
    fail(
      `"${marker}" is no longer in overflowAudit.ts; update MARKERS in ${relative(root, fileURLToPath(import.meta.url))}`,
    );
  }
}

const vitePackage = createRequire(join(platform, 'package.json')).resolve(
  'vite/package.json',
);
const viteBin = join(
  dirname(vitePackage),
  JSON.parse(readFileSync(vitePackage, 'utf8')).bin.vite,
);
const outDir = mkdtempSync(join(tmpdir(), 'prod-strip-'));
try {
  const result = spawnSync(
    process.execPath,
    [
      viteBin,
      'build',
      '--mode',
      'production',
      '--outDir',
      outDir,
      '--emptyOutDir',
    ],
    {
      cwd: fixture,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'production' },
    },
  );
  if (result.status !== 0) {
    process.stderr.write(result.stdout + result.stderr);
    fail(`the fixture's production build exited ${result.status}`);
  }

  const files = [];
  const collect = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) collect(path);
      else if (entry.name.endsWith('.js')) files.push(path);
    }
  };
  collect(outDir);
  const bundle = files.map((file) => readFileSync(file, 'utf8')).join('\n');

  if (!bundle.includes(FIXTURE_TEXT)) {
    fail(
      `the bundle lacks the fixture's text "${FIXTURE_TEXT}"; the build did not include the app`,
    );
  }
  const found = MARKERS.filter((marker) => bundle.includes(marker));
  if (found.length > 0) {
    fail(
      `the production bundle contains ${found.map((m) => `"${m}"`).join(', ')}: ` +
        'the development overflow audit is not stripped. Guard its call site ' +
        'with import.meta.env && import.meta.env.DEV (packages/platform/src/core/elementNode.ts).',
    );
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(
    `prod-strip: ok in ${seconds} s (${files.length} bundle file(s), ${bundle.length} bytes; ` +
      `fixture text present; none of ${MARKERS.length} audit markers)`,
  );
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
