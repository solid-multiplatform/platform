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
      : phoneInsets()),
    done: true,
  };
}

const edges = (top, right, bottom, left) => ({ top, right, bottom, left });

/**
 * What an iPhone 16 Pro reports (points): the status bar and the Dynamic
 * Island above the content, the home indicator below; in landscape the
 * housing's side and the other one. The keyboard rose with UIKit's
 * animation and went down on dismissKeyboard().
 */
function phoneInsets() {
  return {
    device: { name: 'iPhone 16 Pro', model: 'iPhone17,1' },
    insets: {
      statusBars: edges(54, 0, 0, 0),
      navigationBars: edges(0, 0, 34, 0),
      displayCutout: edges(8, 0, 0, 0),
      systemGestures: edges(54, 0, 34, 0),
      tappableElement: edges(54, 0, 0, 0),
      systemBars: edges(54, 0, 34, 0),
      safeArea: edges(62, 0, 34, 0),
    },
    // UIKit keeps both sides clear in landscape, whichever holds the housing
    // (ios-insets.mjs: the cutout's sides are the safe area's).
    landscapeInsets: {
      safeArea: edges(0, 62, 21, 62),
      displayCutout: edges(0, 62, 0, 62),
    },
    keyboard: '336 pt over 250 ms, 0 after dismissKeyboard(), 1 blur',
    keyboardTrip: {
      hardwareKeyboard: false,
      height: 336,
      duration: 250,
      afterDismiss: 0,
      blurred: 1,
    },
  };
}

/** The same report with every inset the host published zero. */
function zeroedInsets() {
  const report = passing('ios');
  for (const kind of Object.keys(report.insets))
    report.insets[kind] = edges(0, 0, 0, 0);
  for (const kind of Object.keys(report.landscapeInsets))
    report.landscapeInsets[kind] = edges(0, 0, 0, 0);
  return report;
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

test('ios fails when the host reports no insets, naming the safe area', () => {
  const { passed, out } = run('ios', zeroedInsets());
  assert.equal(passed, false, out);
  assert.match(out, /statusBars\.top is 0/);
  assert.match(out, /safe area on iPhone 16 Pro \(Dynamic Island\)/);
  assert.match(out, /in landscape/);
  // Nothing recorded at all fails too.
  const { insets: _, ...missing } = passing('ios');
  const none = run('ios', missing);
  assert.equal(none.passed, false, none.out);
  assert.match(none.out, /no insets recorded/);
});

test('ios fails on a Dynamic Island safe area that is short at either end', () => {
  for (const safeArea of [edges(44, 0, 34, 0), edges(62, 0, 0, 0)]) {
    const report = passing('ios');
    report.insets.safeArea = safeArea;
    const { passed, out } = run('ios', report);
    assert.equal(passed, false, out);
    assert.match(out, /expected top >= 47 and bottom 34/);
  }
});

test('ios checks the status bar only on an iPhone without the island', () => {
  for (const name of [
    'iPhone SE (3rd generation)',
    'iPhone 16e',
    'iPhone 14',
  ]) {
    const report = passing('ios');
    report.device = { name };
    report.insets.safeArea = edges(name.includes('SE') ? 20 : 47, 0, 0, 0);
    report.insets.statusBars = edges(20, 0, 0, 0);
    const { passed, out } = run('ios', report);
    assert.ok(passed, out);
    assert.match(out, /Dynamic Island safe area UNVERIFIED/);
  }
});

test('ios fails on a keyboard that did not rise, rose unanimated, or stayed up', () => {
  for (const [trip, message] of [
    [{ height: 0 }, /keyboard\(\)\.height 0 after a field took focus/],
    [{ duration: 0 }, /with no animation/],
    [{ afterDismiss: 336 }, /336 after dismissKeyboard\(\)/],
    [{ blurred: 0 }, /did not end the edit/],
  ]) {
    const report = passing('ios');
    Object.assign(report.keyboardTrip, trip);
    const { passed, out } = run('ios', report);
    assert.equal(passed, false, out);
    assert.match(out, message);
  }
  const { keyboardTrip: _, ...missing } = passing('ios');
  const none = run('ios', { ...missing, keyboard: 'fail: Error: no editor' });
  assert.equal(none.passed, false, none.out);
  assert.match(
    none.out,
    /no keyboard round trip recorded: fail: Error: no editor/,
  );
});

test('ios fails a keyboard check that threw, hardware keyboard or not', () => {
  for (const hardwareKeyboard of [true, false, undefined]) {
    const report = passing('ios');
    report.keyboard =
      "fail: TypeError: undefined is not an object (evaluating 'host.text.createEditor')";
    report.keyboardTrip = { hardwareKeyboard };
    const { passed, out } = run('ios', report);
    assert.equal(passed, false, out);
    assert.match(out, /keyboard round trip failed: fail: TypeError/);
    assert.doesNotMatch(out, /keyboard UNVERIFIED/);
  }
});

test('ios holds only the Dynamic Island models to the island safe area', () => {
  // A notch-less safe area: passes, unverified, on a model without the
  // island, and fails on one with it.
  const short = edges(20, 0, 0, 0);
  for (const [name, island] of [
    ['iPhone 14', false],
    ['iPhone 14 Plus', false],
    ['iPhone 16e', false],
    ['iPhone SE (3rd generation)', false],
    ['iPhone 14 Pro', true],
    ['iPhone 14 Pro Max', true],
    ['iPhone 15', true],
    ['iPhone 15 Plus', true],
    ['iPhone 16 Pro Max', true],
    ['iPhone 17', true],
    ['iPhone Air', true],
  ]) {
    const report = passing('ios');
    report.device = { name };
    report.insets.statusBars = edges(20, 0, 0, 0);
    report.insets.safeArea = short;
    const { passed, out } = run('ios', report);
    assert.equal(passed, !island, name + ': ' + out);
    if (island) assert.match(out, /expected top >= 47 and bottom 34/);
    else assert.match(out, /Dynamic Island safe area UNVERIFIED/);
  }
});

test('ios leaves the keyboard unverified when a hardware keyboard kept it down', () => {
  const report = passing('ios');
  Object.assign(report.keyboardTrip, { hardwareKeyboard: true, height: 0 });
  const { passed, out } = run('ios', report);
  assert.ok(passed, out);
  assert.match(
    out,
    /keyboard UNVERIFIED: the simulator has a hardware keyboard/,
  );
});

test('ios warns when the orientation check recorded no landscape safe area', () => {
  const { landscapeInsets: _, ...report } = passing('ios');
  const { passed, out } = run('ios', report);
  assert.ok(passed, out);
  assert.match(out, /landscape safe area UNVERIFIED/);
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
