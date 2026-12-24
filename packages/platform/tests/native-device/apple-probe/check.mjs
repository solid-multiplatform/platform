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
];
// Installed where the host feeds keys: the Siri Remote's key bridge on tvOS.
// iOS has no key input until a hardware-keyboard binding exists, so the
// service must be absent there rather than listen where nothing arrives.
const tvOnly = ['keyEvents'];
// Installed by the host only when the application-delegate method they need
// is live. Where it is not, the service is absent: reported, not a failure.
const hooked = tv ? ['links'] : ['links', 'orientation'];
// errSecMissingEntitlement: an unsigned simulator build has no Keychain
// access group. Reported, never counted as verified.
const missingEntitlement = 'OSStatus -34018';
const failures = [];
const warn = (message) => console.log('::warning::' + target + ': ' + message);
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
for (const name of tvOnly) {
  if (tv) {
    if (!installed(name)) failures.push(name + ' is not installed');
  } else if (installed(name))
    failures.push(name + ' must be absent on iOS: nothing feeds it keys');
  else console.log(name + ' absent on iOS, as required');
}

const probed = [
  ...everywhere,
  ...(tv ? tvOnly : []),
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
