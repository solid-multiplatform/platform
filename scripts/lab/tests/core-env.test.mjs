// The device file, the fixed tool paths and redaction.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  addSecret,
  loadEnv,
  parseEnvFile,
  redact,
  redactDeep,
} from '../lib/env.mjs';

test('env files: plain, exported, quoted, commented', () => {
  assert.deepEqual(
    parseEnvFile(
      [
        '# a comment',
        'ROKU_DEV_IP=192.0.2.10',
        'export ROKU_DEV_USERNAME="rokudev"',
        "PASS='with # hash'",
        'PLAIN=value # trailing note',
        'not a line',
        '',
      ].join('\n'),
    ),
    {
      ROKU_DEV_IP: '192.0.2.10',
      ROKU_DEV_USERNAME: 'rokudev',
      PASS: 'with # hash',
      PLAIN: 'value',
    },
  );
});

test('redaction masks secrets, addresses and MACs, not versions or loopback', () => {
  addSecret('S3CRET-SERIAL');
  addSecret('ab'); // too short to mask safely
  const text = redact(
    'device S3CRET-SERIAL at 192.168.1.20:8060, mac 0a:1b:2c:3d:4e:5f, ' +
      'v6 fe80::1c2b:3d4e, os 16.1.4.1213, local 127.0.0.1, any 0.0.0.0, at 12:30:45 ab',
  );
  assert.equal(
    text,
    'device <redacted> at <ip>:8060, mac <mac>, v6 <ip>, os 16.1.4.1213, ' +
      'local 127.0.0.1, any 0.0.0.0, at 12:30:45 ab',
  );
  assert.deepEqual(
    redactDeep({ a: ['x 10.0.0.1'], n: 3, b: { c: 'S3CRET-SERIAL' } }),
    {
      a: ['x <ip>'],
      n: 3,
      b: { c: '<redacted>' },
    },
  );
});

test('loadEnv: device file under the caller, fixed tools over both', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lab-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, '.env');
  writeFileSync(
    file,
    [
      'ROKU_DEV_IP=198.51.100.7',
      'ROKU_DEV_PASSWORD=hunter2-long',
      'ANDROID_SERIAL=PHYSICAL-TV-1',
      'ANDROID_SDK_ROOT=/opt/sdk',
      'SHARED=from-file',
    ].join('\n'),
  );
  const env = loadEnv(
    {
      SMP_DEVICE_ENV: file,
      PATH: '/usr/bin',
      SHARED: 'from-caller',
      JAVA_HOME: '/usr/lib/jvm/java-17-openjdk',
    },
    '/home/someone',
  );
  assert.equal(env.ROKU_DEV_IP, '198.51.100.7');
  assert.equal(env.SHARED, 'from-caller');
  assert.equal(
    env.ANDROID_SERIAL,
    undefined,
    'never the physical TV by default',
  );
  assert.equal(env.SMP_PHYSICAL_ANDROID_SERIAL, 'PHYSICAL-TV-1');
  assert.equal(env.JAVA_HOME, '/usr/lib/jvm/java-21-openjdk');
  assert.equal(env.ANDROID_HOME, '/home/someone/Android/Sdk');
  assert.equal(env.ANDROID_SDK_ROOT, '/home/someone/Android/Sdk');
  assert.ok(env.PATH.endsWith('/usr/bin'));
  assert.equal(env.SMP_DEVICE_ENV_LOADED, '1');
  // Values from the file are secrets from now on; paths are not.
  assert.equal(
    redact('pw hunter2-long, tv PHYSICAL-TV-1'),
    'pw <redacted>, tv <redacted>',
  );
  assert.equal(redact('/opt/sdk'), '/opt/sdk');
  assert.equal(
    loadEnv({ SMP_DEVICE_ENV: path.join(dir, 'missing') })
      .SMP_DEVICE_ENV_LOADED,
    '0',
  );
});
