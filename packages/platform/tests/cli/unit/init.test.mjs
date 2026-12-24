// What `init` writes for a device target (cli/scaffold.mjs), read back from
// a scratch project.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { scaffoldTarget } from '../../../cli/scaffold.mjs';

test('a phone keeps its status bar; a television is fullscreen', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'solid-init-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    path.join(root, 'solid-platform.config.json'),
    JSON.stringify({
      id: 'com.example.demo',
      name: 'demo',
      targets: ['android', 'android-tv'],
    }),
  );
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      dependencies: {
        '@solid-multiplatform/platform': 'file:vendor/p.tgz',
        '@solid-multiplatform/renderer': 'file:vendor/r.tgz',
        'solid-js': '1.9.17',
      },
    }),
  );
  const theme = (target) => {
    scaffoldTarget(root, target);
    return readFileSync(
      path.join(
        root,
        'targets',
        target,
        'App_Resources/Android/src/main/res/values/styles.xml',
      ),
      'utf8',
    );
  };
  const tv = theme('android-tv');
  const phone = theme('android');
  assert.match(tv, /android:windowFullscreen">true/);
  assert.doesNotMatch(phone, /windowFullscreen/);
  // Nothing else of the theme differs.
  assert.equal(
    phone,
    tv.replace(/\s*<item name="android:windowFullscreen">true<\/item>/, ''),
  );
  assert.match(phone, /<style name="AppThemeBase"[^>]*>\s*<item /);
});
