import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeDev } from '../../../cli/native-dev.mjs';
import { scratch } from './helpers.mjs';

test('phone dev watches selected sources, falls back on removal and forwards the chosen device', async (t) => {
  const root = scratch(t, {
    'src/app.ts': 'shared',
    'src/app.ios.ts': 'iphone',
    'targets/ios/package.json': '{}',
    'targets/ios/node_modules/nativescript/bin/tns': `
      const fs = require('node:fs');
      fs.writeFileSync('arguments.json', JSON.stringify(process.argv.slice(2)));
      const stop = Date.now() + 10000;
      const timer = setInterval(() => {
        if (fs.readFileSync('work/src/app.ts', 'utf8') === 'shared') clearInterval(timer);
        else if (Date.now() > stop) process.exit(2);
      }, 25);
    `,
  });
  const dir = path.join(root, 'targets/ios');
  const session = nativeDev(root, 'ios', 'test-udid', new Set());
  const read = (name) => readFileSync(path.join(dir, name), 'utf8');
  try {
    assert.equal(read('work/src/app.ts'), 'iphone');
    writeFileSync(path.join(root, 'src/app.ios.ts'), 'edited');
    const until = Date.now() + 5000;
    while (read('work/src/app.ts') !== 'edited' && Date.now() < until)
      await delay(20);
    assert.equal(read('work/src/app.ts'), 'edited');
  } finally {
    rmSync(path.join(root, 'src/app.ios.ts'));
    await session;
  }
  assert.equal(read('work/src/app.ts'), 'shared');
  assert.deepEqual(JSON.parse(read('arguments.json')), [
    'run',
    'ios',
    '--no-hmr',
    '--device',
    'test-udid',
  ]);
});
