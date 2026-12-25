// check.mjs reads the services probe's report on a simulator and decides the
// `apple` CI job. These reports stand in for the probe: what must fail the
// job, and what only leaves a check unverified.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const check = fileURLToPath(
  new URL('../native-device/apple-probe/check.mjs', import.meta.url),
);
const scratch = mkdtempSync(join(tmpdir(), 'apple-probe-check-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const everywhere = [
  'colorScheme',
  'connectivity',
  'deviceInfo',
  'fileSystem',
  'keepAwake',
  'lifecycle',
  'locale',
  'mediaSession',
  'memory',
  'openExternal',
  'secureStorage',
  'settings',
  'keyEvents',
];
const phoneOnly = [
  'appReview',
  'battery',
  'biometrics',
  'clipboard',
  'geolocation',
  'haptics',
  'notifications',
  'share',
  'systemBars',
];
const ok = (names) => Object.fromEntries(names.map((name) => [name, 'ok']));

/** A report on which every check passed. */
function passing(target) {
  const tv = target === 'apple-tv';
  const installed = tv
    ? [...everywhere, 'links']
    : [...everywhere, ...phoneOnly, 'links', 'orientation'];
  return {
    form: tv ? 'tv' : 'phone',
    installed,
    unavailable: tv ? phoneOnly : [],
    ...ok(installed),
    ...(tv ? {} : { sceneSemantics: 'ok' }),
    colorSchemeStable: 'light',
    memoryWarning: 'critical',
    textScale: '3 -> 1',
    textScaleAt: {
      launch: 3,
      default: 1,
      launchCategory: 'UICTContentSizeCategoryAccessibilityXXXL',
      defaultCategory: 'UICTContentSizeCategoryL',
    },
    highContrast: 'false -> true',
    colorSchemeChange: 'light -> dark',
    linksFromSystem: 'ok',
    scene: {
      manifest: true,
      connectedScenes: 1,
      windowHasScene: true,
      delegate: 'SceneDelegate',
    },
    ...(tv
      ? {
          viewport: {
            width: 1920,
            height: 1080,
            insets: { safeArea: { top: 60, right: 80, bottom: 60, left: 80 } },
          },
        }
      : {}),
    done: true,
  };
}

let reports = 0;
function run(target, report, refused = '') {
  const file = join(scratch, `report-${reports++}.json`);
  writeFileSync(file, JSON.stringify(report));
  const result = spawnSync(process.execPath, [check, target, file], {
    encoding: 'utf8',
    env: { ...process.env, SOLID_SIMCTL_UNSUPPORTED: refused },
  });
  return {
    passed: result.status === 0,
    out: result.stdout + result.stderr,
  };
}

for (const target of ['ios', 'apple-tv'])
  test(`${target}: a report on which every check passed passes`, () => {
    const { passed, out } = run(target, passing(target));
    assert.ok(passed, out);
    assert.doesNotMatch(out, /::warning::/);
  });

test('ios fails on a dark leak, a missed memory warning, text size or contrast', () => {
  for (const change of [
    {
      colorSchemeStable: 'fail: Error: useColorScheme() dark, the system light',
    },
    { memoryWarning: 'fail: Error: reported []' },
    { textScale: 'fail: Error: useTextScale() 1 at launch' },
    { highContrast: 'fail: Error: useHighContrast() false -> false' },
  ]) {
    const { passed, out } = run('ios', { ...passing('ios'), ...change });
    assert.equal(passed, false, out);
    assert.match(out, new RegExp(Object.keys(change)[0]));
  }
});

test('ios leaves a check unverified when simctl refused its setting', () => {
  const report = {
    ...passing('ios'),
    textScale: 'fail: Error: useTextScale() 1 at launch',
    highContrast: 'fail: Error: useHighContrast() false -> false',
  };
  const { passed, out } = run('ios', report, ' content_size increase_contrast');
  assert.ok(passed, out);
  assert.match(out, /textScale UNVERIFIED \(simctl ui content_size refused\)/);
  assert.match(
    out,
    /highContrast UNVERIFIED \(simctl ui increase_contrast refused\)/,
  );
});

test('ios launched dark cannot show a dark leak: a warning', () => {
  const { passed, out } = run('ios', {
    ...passing('ios'),
    colorSchemeStable: 'dark',
  });
  assert.ok(passed, out);
  assert.match(out, /colorSchemeStable UNVERIFIED/);
});

test('tvOS warns when it ignores the text size, if a TV keeps its design size', () => {
  const report = {
    ...passing('apple-tv'),
    textScale: 'fail: Error: useTextScale() 1 at launch',
    textScaleAt: {
      launch: 1,
      default: 1,
      launchCategory: 'UICTContentSizeCategoryL',
      defaultCategory: 'UICTContentSizeCategoryL',
    },
  };
  const { passed, out } = run('apple-tv', report);
  assert.ok(passed, out);
  assert.match(out, /textScale UNVERIFIED/);
});

test('tvOS fails when the default text size scales the scene', () => {
  for (const defaultCategory of [
    'UICTContentSizeCategoryL',
    'UICTContentSizeCategoryUnspecified',
  ]) {
    const report = {
      ...passing('apple-tv'),
      textScale: 'fail: Error: useTextScale() 1.3 at the default size',
      textScaleAt: {
        launch: 1.3,
        default: 1.3,
        launchCategory: defaultCategory,
        defaultCategory,
      },
    };
    const { passed, out } = run('apple-tv', report);
    assert.equal(passed, false, out);
    assert.match(out, /useTextScale\(\) is 1\.3 at the default text size/);
  }
  // No record at all fails too.
  const { textScaleAt: _, ...missing } = passing('apple-tv');
  assert.equal(run('apple-tv', missing).passed, false);
});

test('tvOS warns when the switch back to the default size never reached the app', () => {
  // tvOS took the largest size at launch; the running app still has it.
  const report = {
    ...passing('apple-tv'),
    textScale: 'fail: Error: useTextScale() 3 at the default size',
    textScaleAt: {
      launch: 3,
      default: 3,
      launchCategory: 'UICTContentSizeCategoryAccessibilityXXXL',
      defaultCategory: 'UICTContentSizeCategoryAccessibilityXXXL',
    },
  };
  const { passed, out } = run('apple-tv', report);
  assert.ok(passed, out);
  assert.match(out, /did not reach the app/);
});

test('tvOS skips the default-size check when simctl refused the text size', () => {
  const report = {
    ...passing('apple-tv'),
    textScale: 'fail: Error: useTextScale() 1.3 at launch',
    textScaleAt: { launch: 1.3, default: 1.3 },
  };
  assert.ok(run('apple-tv', report, 'content_size').passed);
});

test('both fail when the key bridge has no keyEvents service, or its check failed', () => {
  // iOS feeds an iPad keyboard's keys to the bridge since the keyboard
  // binding, so the service is required there as on tvOS.
  for (const target of ['ios', 'apple-tv']) {
    const report = passing(target);
    const missing = {
      ...report,
      installed: report.installed.filter((name) => name !== 'keyEvents'),
    };
    delete missing.keyEvents;
    const absent = run(target, missing);
    assert.equal(absent.passed, false, absent.out);
    assert.match(absent.out, /keyEvents is not installed/);
    const failed = run(target, {
      ...report,
      keyEvents: 'fail: Error: a Mod+K shortcut fired 0 times',
    });
    assert.equal(failed.passed, false, failed.out);
    assert.match(failed.out, /keyEvents: fail/);
  }
});
