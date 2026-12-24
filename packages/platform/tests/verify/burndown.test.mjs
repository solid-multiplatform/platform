// node --test packages/platform/tests/verify/burndown.test.mjs
//
// Burn-down lists are strict both ways, and the CLI keeps them in the one
// format two tracks can merge: one entry per line, sorted by key.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import {
  diffBurnDown,
  expectBurnDown,
  formatBurnDown,
  main,
  validateBurnDown,
} from './burndown.mjs';

/** @type {string} */
let dir;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'burndown-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Runs the CLI on the temporary directory: exit code and output. */
async function cli(/** @type {string[]} */ ...argv) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const code = await main([...argv, '--dir', dir], {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** An in-memory io for the library calls. */
function memoryIo(/** @type {Record<string, string>} */ files = {}) {
  return {
    files,
    async read(/** @type {string} */ path) {
      return files[path];
    },
    async write(/** @type {string} */ path, /** @type {string} */ text) {
      files[path] = text;
    },
  };
}

const list = (/** @type {any[]} */ entries, kind = 'idle') =>
  formatBurnDown({ version: 1, kind: /** @type {any} */ (kind), entries });

const MARQUEE = 'marquee@webgl:idle:packages/renderer/webgl/src/platform/WebPlatform.ts';
const MENU = 'menu.open@webgl:idle:packages/platform/src/primitives/Menu.tsx';

describe('expectBurnDown', () => {
  test('an unlisted produced key fails as unexpected, with the accept command', async () => {
    const io = memoryIo({ 'idle.json': list([]) });
    await assert.rejects(expectBurnDown('idle', ['menu.open@webgl:'], [MENU], io), (error) => {
      const message = /** @type {Error} */ (error).message;
      assert.match(message, /1 unexpected/);
      assert.match(message, new RegExp(`\\+ ${MENU.replace(/[.]/g, '\\.')}`));
      assert.match(message, /burndown\.mjs accept idle --owner <track> --finding <id> --scope 'menu\.open@webgl:' --write/);
      return true;
    });
  });

  test('a listed key that is not produced fails as fixed, with the prune command', async () => {
    const io = memoryIo({
      'idle.json': list([{ key: MARQUEE, owner: 'motion', finding: 'primitives-14' }]),
    });
    await assert.rejects(expectBurnDown('idle', ['marquee@webgl:'], [], io), (error) => {
      const message = /** @type {Error} */ (error).message;
      assert.match(message, /1 fixed/);
      assert.match(message, /- marquee@webgl:idle:/);
      assert.match(message, /burndown\.mjs prune idle --write/);
      return true;
    });
  });

  test('passes when the run produces exactly the listed keys, and records the run', async () => {
    const io = memoryIo({
      'idle.json': list([{ key: MARQUEE, owner: 'motion', finding: 'primitives-14' }]),
    });
    await expectBurnDown('idle', ['marquee@webgl:'], [MARQUEE, MARQUEE], io);
    const run = JSON.parse(io.files['.runs/idle/marquee@webgl_.json']);
    assert.deepEqual(run.scopes, ['marquee@webgl:']);
    assert.deepEqual(run.produced, [MARQUEE]);
  });

  test('keys outside the run scopes are ignored both ways', () => {
    const l = { version: 1, kind: 'idle', entries: [{ key: MARQUEE, owner: 'motion', finding: 'primitives-14' }] };
    // The marquee did not run: its listed key is not fixed, and a key
    // produced for another entry is not this run's.
    assert.deepEqual(diffBurnDown(/** @type {any} */ (l), ['menu.open@canvas:'], [MENU]), {
      unexpected: [],
      fixed: [],
    });
    // The same entry on another backend is another scope.
    assert.deepEqual(diffBurnDown(/** @type {any} */ (l), ['marquee@canvas:'], []), {
      unexpected: [],
      fixed: [],
    });
  });
});

describe('check', () => {
  test('passes a valid list and with no lists at all', async () => {
    assert.equal((await cli('check')).code, 0);
    await writeFile(join(dir, 'idle.json'), list([{ key: MARQUEE, owner: 'motion', finding: 'primitives-14' }]));
    const r = await cli('check');
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /ok \(1 expected failures\)/);
  });

  for (const [what, entry, problem] of [
    ['an owner that is not a track', { key: MARQUEE, owner: 'nobody', finding: 'primitives-14' }, /owner "nobody" is not a track/],
    ['a finding that is not a finding id', { key: MARQUEE, owner: 'motion', finding: 'x' }, /finding "x" is not a finding id/],
    ['neither a finding nor a note', { key: MARQUEE, owner: 'motion' }, /needs a finding or a note/],
    ['a key without a rule', { key: 'marquee@webgl', owner: 'motion', note: 'n' }, /is not <entry>@<scope>:<rule>:<path>/],
  ])
    test(`fails ${what}`, async () => {
      await writeFile(join(dir, 'idle.json'), list([entry]));
      const r = await cli('check');
      assert.equal(r.code, 1);
      assert.match(r.err, /** @type {RegExp} */ (problem));
    });

  test('fails duplicates, the wrong order, another format and an unknown list', async () => {
    const a = { key: MARQUEE, owner: 'motion', finding: 'primitives-14' };
    const b = { key: MENU, owner: 'primitives', note: 'n' };
    const lines = (/** @type {any[]} */ entries) =>
      `{\n  "version": 1,\n  "kind": "idle",\n  "entries": [\n${entries.map((e) => '    ' + JSON.stringify(e)).join(',\n')}\n  ]\n}\n`;
    await writeFile(join(dir, 'idle.json'), lines([b, a, a]));
    let r = await cli('check');
    assert.equal(r.code, 1);
    assert.match(r.err, /out of order/);
    assert.match(r.err, /duplicate key/);

    await writeFile(join(dir, 'idle.json'), JSON.stringify({ version: 1, kind: 'idle', entries: [a, b] }, null, 2));
    r = await cli('check');
    assert.equal(r.code, 1);
    assert.match(r.err, /not one entry per line/);

    await writeFile(join(dir, 'idle.json'), list([a, b]));
    await writeFile(join(dir, 'idel.json'), list([]));
    r = await cli('check');
    assert.equal(r.code, 1);
    assert.match(r.err, /idel\.json is not a burn-down kind/);
  });

  test('the repository lists pass', async () => {
    const code = await main(['check'], { out: () => {}, err: (line) => assert.fail(line) });
    assert.equal(code, 0);
  });
});

describe('accept and prune', () => {
  /** Records a run as a test would. */
  async function run(/** @type {string[]} */ scopes, /** @type {string[]} */ produced, kind = 'idle') {
    const name = scopes.join('+').replace(/[^\w.@+-]+/g, '_') + '.json';
    await mkdir(join(dir, '.runs', kind), { recursive: true });
    await writeFile(join(dir, '.runs', kind, name), JSON.stringify({ scopes, produced, at: '' }));
  }

  test('accept exits 2 without --owner, with an unknown owner, or without --finding/--note', async () => {
    await run(['menu.open@webgl:'], [MENU]);
    assert.equal((await cli('accept', 'idle', '--finding', 'primitives-3', '--write')).code, 2);
    assert.equal((await cli('accept', 'idle', '--owner', 'nobody', '--finding', 'primitives-3')).code, 2);
    const r = await cli('accept', 'idle', '--owner', 'primitives', '--write');
    assert.equal(r.code, 2);
    assert.match(r.err, /needs --finding <id> or --note <text>/);
    assert.equal((await cli('accept', 'idle', '--owner', 'primitives', '--finding', 'x')).code, 2);
    // Nothing was written.
    await assert.rejects(readFile(join(dir, 'idle.json'), 'utf8'));
  });

  test('accept adds the unexpected keys under --scope, one entry per line', async () => {
    await run(['menu.open@webgl:'], [MENU]);
    await run(['marquee@webgl:'], [MARQUEE]);
    let r = await cli('accept', 'idle', '--owner', 'motion', '--finding', 'primitives-14', '--scope', 'marquee@');
    assert.equal(r.code, 0);
    assert.match(r.out, /add --write/);
    await assert.rejects(readFile(join(dir, 'idle.json'), 'utf8'));
    r = await cli('accept', 'idle', '--owner', 'motion', '--finding', 'primitives-14', '--scope', 'marquee@', '--write');
    assert.equal(r.code, 0);
    assert.equal(
      await readFile(join(dir, 'idle.json'), 'utf8'),
      list([{ key: MARQUEE, owner: 'motion', finding: 'primitives-14' }]),
    );
  });

  test('prune --write removes what runs no longer produce and keeps one entry per line, sorted', async () => {
    const entries = [
      { key: 'z.entry@roku:idle:packages/renderer/roku/frame-clock.ts', owner: 'roku', finding: 'roku-renderer-2' },
      { key: MARQUEE, owner: 'motion', finding: 'primitives-14' },
      { key: MENU, owner: 'primitives', note: 'opens on a timer' },
    ];
    await writeFile(join(dir, 'idle.json'), list(entries));
    // The menu is fixed; the marquee still fails; z.entry did not run.
    await run(['menu.open@webgl:'], []);
    await run(['marquee@webgl:'], [MARQUEE]);
    let r = await cli('prune', 'idle');
    assert.equal(r.code, 0);
    assert.match(r.out, new RegExp(`- ${MENU.replace(/[.]/g, '\\.')}`));
    assert.equal(await readFile(join(dir, 'idle.json'), 'utf8'), list(entries));
    r = await cli('prune', 'idle', '--write');
    assert.equal(r.code, 0);
    const text = await readFile(join(dir, 'idle.json'), 'utf8');
    assert.equal(
      text,
      '{\n  "version": 1,\n  "kind": "idle",\n  "entries": [\n' +
        `    {"key":"${MARQUEE}","owner":"motion","finding":"primitives-14"},\n` +
        '    {"key":"z.entry@roku:idle:packages/renderer/roku/frame-clock.ts","owner":"roku","finding":"roku-renderer-2"}\n' +
        '  ]\n}\n',
    );
    assert.deepEqual(validateBurnDown('idle', text), []);
  });

  test('prune and accept need a recorded run; an unknown kind is usage', async () => {
    assert.equal((await cli('prune', 'idle')).code, 1);
    assert.equal((await cli('prune', 'nope')).code, 2);
    assert.equal((await cli('bogus')).code, 2);
  });
});
