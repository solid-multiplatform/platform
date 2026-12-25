// Reads the services probe's report (services-probe.ts) and fails on any
// service that did not work on this target.
import { readFileSync } from 'node:fs';

const [target, file] = process.argv.slice(2);
const results = JSON.parse(readFileSync(file, 'utf8'));
console.log(JSON.stringify(results, null, 2));

const tv = target === 'apple-tv';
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
  // The host's key bridge: the Siri Remote on tvOS, a hardware keyboard on
  // iOS.
  'keyEvents',
];
// Installed by the host only when the application-delegate method they need
// is live. Where it is not, the service is absent: reported, not a failure.
const hooked = tv ? ['links'] : ['links', 'orientation'];
// errSecMissingEntitlement: an unsigned simulator build has no Keychain
// access group. Reported, never counted as verified.
const missingEntitlement = 'OSStatus -34018';
// The `simctl ui` settings this simulator refused (apple-smoke.sh): a check
// that needs one stays unverified instead of failing.
const refused = (process.env.SOLID_SIMCTL_UNSUPPORTED ?? '')
  .split(/\s+/)
  .filter(Boolean);
const failures = [];
const warn = (message) => console.log('::warning::' + target + ': ' + message);
/**
 * Whether the simulator's model (`SIMULATOR_DEVICE_NAME`) has the Dynamic
 * Island: iPhone 14 Pro and Pro Max, every iPhone 15, 16 (not 16e) and later.
 */
const dynamicIsland = (name) =>
  /^iPhone (14 Pro( Max)?|(1[5-9]|[2-9]\d)( Plus| Pro| Pro Max)?|Air)$/.test(
    name ?? '',
  );
const installed = (name) => results.installed?.includes(name) === true;
const passed = (name) =>
  typeof results[name] === 'string' && !results[name].startsWith('fail');

for (const name of everywhere)
  if (!installed(name)) failures.push(name + ' is not installed');
for (const name of phoneOnly) {
  const unavailable = results.unavailable?.includes(name) === true;
  if (tv && (installed(name) || !unavailable))
    failures.push(name + ' must be unavailable on tvOS');
  if (!tv && (!installed(name) || unavailable))
    failures.push(name + ' must be available on iOS');
}
if (tv && installed('orientation'))
  failures.push('orientation must be unavailable on tvOS');

const probed = [
  ...everywhere,
  // useColorScheme() keeps the system's scheme through a relayout; the
  // memory port reports the memory warning the probe posts.
  'colorSchemeStable',
  'memoryWarning',
  ...(tv ? [] : ['sceneSemantics']),
  // The share sheet is not presented: availability only.
  ...(tv ? [] : phoneOnly.filter((name) => name !== 'share')),
];
for (const name of hooked) {
  if (installed(name)) probed.push(name);
  else warn(name + ' ABSENT: the application delegate hook is not live');
}
for (const name of probed) {
  if (passed(name)) continue;
  if (
    name === 'secureStorage' &&
    String(results[name]).includes(missingEntitlement)
  ) {
    warn('secureStorage UNVERIFIED: ' + results[name]);
    continue;
  }
  failures.push(name + ': ' + results[name]);
}
if (tv && [...phoneOnly, 'orientation'].some((name) => name in results))
  failures.push('a phone-only service was probed on tvOS');
// The smoke script launches iOS light, so a scheme read from the root view
// the host pins dark shows as a failure. Launched dark, it could not show.
if (!tv && passed('colorSchemeStable') && results.colorSchemeStable !== 'light')
  warn(
    'colorSchemeStable UNVERIFIED: the simulator was ' +
      results.colorSchemeStable +
      ', so a dark leak could not show',
  );

// Dynamic Type and Increase Contrast, set from outside with `simctl ui`.
// iOS must follow both. tvOS may not honour them: reported, not failed.
const preferences = {
  textScale: 'content_size',
  highContrast: 'increase_contrast',
};
for (const [name, setting] of Object.entries(preferences)) {
  if (passed(name))
    console.log(name + ' followed the system: ' + results[name]);
  else if (tv || refused.includes(setting))
    warn(
      name +
        ' UNVERIFIED' +
        (refused.includes(setting)
          ? ' (simctl ui ' + setting + ' refused)'
          : '') +
        ': ' +
        results[name],
    );
  else failures.push(name + ': ' + results[name]);
}
// The host applies the text size on tvOS too: at the default size a TV app
// must keep its design size, whether or not tvOS honours the setting. If
// tvOS took the launch size but the switch back never reached the running
// app, it is still at the largest size: that leaves the check unverified.
const scaleAt = results.textScaleAt;
const stillLargest =
  scaleAt?.defaultCategory === 'UICTContentSizeCategoryAccessibilityXXXL';
if (
  tv &&
  !refused.includes('content_size') &&
  !(Math.abs(scaleAt?.default - 1) < 0.05)
) {
  const message =
    'useTextScale() is ' +
    scaleAt?.default +
    ' at the default text size on tvOS (' +
    scaleAt?.defaultCategory +
    ')';
  if (stillLargest)
    warn(message + ' UNVERIFIED: the switch to large did not reach the app');
  else failures.push(message);
}

// The scene life cycle (the build writes UIApplicationSceneManifest): an app
// built with the iOS 27 or tvOS 27 SDK does not launch without it. On iOS 13
// and later a legacy app's window is in a scene too: the scene's delegate,
// NativeScript's, is what the manifest adds.
const scene = results.scene;
if (
  scene?.manifest !== true ||
  scene.connectedScenes !== 1 ||
  scene.windowHasScene !== true ||
  typeof scene.delegate !== 'string'
)
  failures.push(
    'the app does not run under the scene life cycle: ' + JSON.stringify(scene),
  );
else console.log('Scene life cycle: ' + JSON.stringify(scene));

// tvOS keeps content out of the TV's overscan: the host reports that safe
// area, in the units of the 1920x1080 scene, on every edge.
if (tv) {
  const view = results.viewport;
  const area = view?.insets?.safeArea;
  if (view?.width !== 1920 || view?.height !== 1080)
    failures.push(
      'viewport is not the 1920x1080 scene: ' + JSON.stringify(view),
    );
  else if (!['top', 'right', 'bottom', 'left'].every((edge) => area[edge] > 0))
    failures.push('no overscan safe area on tvOS: ' + JSON.stringify(area));
}

// An iPhone draws under its status bar and home indicator: the host reports
// both, in points, as the scene reads them (services-probe.ts `insets`).
if (!tv) {
  const kinds = results.insets;
  const safe = kinds?.safeArea;
  const name = results.device?.name;
  if (!kinds || !safe)
    failures.push('no insets recorded on the phone: ' + results.insetsCheck);
  else {
    if (!(kinds.statusBars?.top > 0))
      failures.push(
        'statusBars.top is ' +
          kinds.statusBars?.top +
          ' with the status bar shown: ' +
          JSON.stringify(kinds.statusBars),
      );
    const island = dynamicIsland(name);
    if (island) {
      // The status bar and the island above the content (59 to 62 points),
      // the home indicator below it (34).
      if (!(safe.top >= 47 && safe.bottom === 34))
        failures.push(
          'safe area on ' +
            name +
            ' (Dynamic Island) is ' +
            JSON.stringify(safe) +
            ': expected top >= 47 and bottom 34',
        );
      // Landscape puts the sensor housing on a side: UIKit keeps both clear.
      const turned = results.landscapeInsets?.safeArea;
      if (!turned)
        warn(
          'landscape safe area UNVERIFIED: the orientation check did not record it',
        );
      else if (!(turned.left > 0 && turned.right > 0))
        failures.push(
          'safe area on ' +
            name +
            ' in landscape is ' +
            JSON.stringify(turned) +
            ': expected left and right > 0',
        );
    } else {
      if (!(safe.top >= kinds.statusBars?.top))
        failures.push(
          'safe area top ' + safe.top + ' is less than the status bar',
        );
      warn(
        'Dynamic Island safe area UNVERIFIED: ' +
          (name ?? 'an unknown model') +
          ' has none',
      );
    }
  }

  // A field raises the software keyboard (the editor host TextField uses),
  // with UIKit's animation; dismissKeyboard() takes it down. A simulator
  // that forwards the Mac's keyboard shows none: the workflow disconnects
  // it (`defaults write com.apple.iphonesimulator ConnectHardwareKeyboard
  // -bool false` before boot).
  const trip = results.keyboardTrip;
  if (!trip)
    failures.push('no keyboard round trip recorded: ' + results.keyboard);
  // The probe's own check threw (no editor, a dispose that failed): never
  // excused by a hardware keyboard.
  else if (!passed('keyboard'))
    failures.push('keyboard round trip failed: ' + results.keyboard);
  else if (!(trip.height > 0)) {
    if (trip.hardwareKeyboard === true)
      warn(
        'keyboard UNVERIFIED: the simulator has a hardware keyboard connected, so no software keyboard rose',
      );
    else
      failures.push(
        'keyboard().height ' +
          trip.height +
          ' after a field took focus: ' +
          results.keyboard,
      );
  } else {
    if (!(trip.duration > 0))
      failures.push(
        'keyboard() rose ' +
          trip.height +
          ' with no animation: ' +
          results.keyboard,
      );
    if (trip.afterDismiss !== 0)
      failures.push(
        'keyboard().height ' +
          trip.afterDismiss +
          ' after dismissKeyboard(): ' +
          results.keyboard,
      );
    if (!(trip.blurred > 0))
      failures.push(
        'dismissKeyboard() did not end the edit: ' + results.keyboard,
      );
  }
}

// These need the simulator to act on request from outside the app (switch
// appearance, open a URL without asking). A miss is reported and the
// behaviour stays unverified on this target.
const outside = { colorSchemeChange: 'colorScheme change' };
if (installed('links')) outside.linksFromSystem = 'links from simctl openurl';
const also = [];
for (const name of Object.keys(outside)) {
  if (passed(name)) also.push(outside[name]);
  else warn(outside[name] + ' UNVERIFIED: ' + results[name]);
}

if (failures.length) {
  console.error('Services probe failed on ' + target + ':');
  for (const failure of failures) console.error('  ' + failure);
  process.exit(1);
}
console.log('Services probe passed on ' + target + ': ' + probed.join(', '));
if (also.length) console.log('Also verified: ' + also.join(', '));
