// Build a fresh phone target with two different brands, then clear the config.
// Each check reads the actual APK or simulator app and checks the authored
// resources and config bytes after all three builds.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const target = process.argv[2];
if (target !== 'android' && target !== 'ios')
  throw new Error('Expected the android or ios phone target');
const framework = fileURLToPath(new URL('../..', import.meta.url));
const scratch = mkdtempSync(
  path.join(realpathSync(tmpdir()), 'solid-branding-'),
);
const app = path.join(scratch, 'phone-branding');
const host = path.join(app, 'targets', target);
const work = path.join(
  host,
  'work/phone-branding/App_Resources',
  target === 'ios' ? 'iOS' : 'Android',
);
const result = (command, args) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
const local = (command, args) =>
  execFileSync(command, args, {
    cwd: app,
    env: { ...process.env, ORG_GRADLE_PROJECT_abis: 'x86_64' },
    stdio: 'inherit',
  });
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? files(file) : [file];
  });
}

function png(file, width, height, rgb) {
  const chunk = (type, data) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(data.length);
    header.write(type, 4);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(Buffer.concat([header.subarray(4), data])));
    return Buffer.concat([header, data, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.alloc(1 + width * rgb.length);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * rgb.length);
  writeFileSync(
    file,
    Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(Buffer.concat(Array(height).fill(row)))),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

function androidPackage(configured) {
  const sdk = process.env.ANDROID_SDK_ROOT ?? process.env.ANDROID_HOME;
  assert(sdk, 'Set ANDROID_SDK_ROOT or ANDROID_HOME for the APK check');
  const tool = files(path.join(sdk, 'build-tools'))
    .filter((file) => file.endsWith('/aapt2'))
    .sort()
    .at(-1);
  assert(tool, 'No aapt2 in the Android SDK');
  const apk = path.join(
    host,
    'platforms/android/app/build/outputs/apk/debug/app-debug.apk',
  );
  const listing = result('unzip', ['-Z1', apk]).split('\n');
  const manifest = result(tool, [
    'dump',
    'xmltree',
    '--file',
    'AndroidManifest.xml',
    apk,
  ]);
  const resources = result(tool, ['dump', 'resources', apk]);
  const themed = resources.includes('style/SolidPlatformLaunch');
  assert.equal(themed, configured, 'The APK launch style follows the config');
  if (configured) {
    assert(
      manifest.includes('SET_THEME_ON_LAUNCH'),
      'The activity restores its ordinary theme after launch',
    );
    for (const [entry, attr] of [
      ['drawable/solid_platform_icon', 'icon'],
      ['style/SolidPlatformLaunch', 'theme'],
    ]) {
      const line = resources
        .split('\n')
        .find((row) => row.trim().endsWith(entry));
      const resource = line?.match(/resource (0x[\da-f]+)/i)?.[1];
      assert(
        resource &&
          manifest
            .split('\n')
            .some(
              (row) =>
                row.includes(`android:${attr}(`) && row.includes(resource),
            ),
        `APK manifest refers to ${entry}`,
      );
    }
  }
  return ['solid_platform_icon.png', 'solid_platform_splash.png'].map(
    (name) => {
      const resource = listing.find((entry) => entry.endsWith('/' + name));
      assert.equal(
        Boolean(resource),
        configured,
        `${name} in the APK follows the config`,
      );
      return resource && hash(execFileSync('unzip', ['-p', apk, resource]));
    },
  );
}

function applePackage(configured) {
  const platform = path.join(host, 'platforms/ios');
  const info = files(platform).find((file) =>
    /Debug-iphonesimulator\/SolidMultiplatform\.app\/Info\.plist$/.test(file),
  );
  assert(info, 'No built iPhone simulator app');
  const plist = (key) => {
    try {
      return result('/usr/libexec/PlistBuddy', [
        '-c',
        `Print :${key}`,
        info,
      ]).trim();
    } catch {
      return undefined;
    }
  };
  assert.equal(
    plist('UILaunchStoryboardName'),
    configured ? 'SolidPlatformLaunch' : 'LaunchScreen',
  );
  assert.equal(
    plist('CFBundleIcons:CFBundlePrimaryIcon:CFBundleIconName') ===
      'SolidPlatformAppIcon',
    configured,
  );
  const appFiles = files(path.dirname(info));
  assert.equal(
    appFiles.some((file) => file.includes('/SolidPlatformLaunch.storyboardc/')),
    configured,
  );
  if (!configured) return [];
  const catalog = path.join(path.dirname(info), 'Assets.car');
  const iconName =
    plist('CFBundleIcons:CFBundlePrimaryIcon:CFBundleIconFiles:0') ??
    'SolidPlatformAppIcon';
  const icon = appFiles.find(
    (file) => path.basename(file).startsWith(iconName) && file.endsWith('.png'),
  );
  return [hash(readFileSync(icon ?? catalog)), hash(readFileSync(catalog))];
}

try {
  execFileSync(
    process.execPath,
    [path.join(framework, 'cli/main.mjs'), 'init', app, '--targets', target],
    { stdio: 'inherit' },
  );
  local('corepack', ['pnpm', 'install']);
  const authored = [
    path.join(host, 'nativescript.config.ts'),
    ...files(path.join(host, 'App_Resources')),
  ];
  const before = authored.map((file) => hash(readFileSync(file)));
  const configFile = path.join(app, 'solid-platform.config.json');
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  const verify = target === 'android' ? androidPackage : applePackage;
  const signatures = [];
  for (const [variant, color] of [
    ['first', [204, 30, 30]],
    ['replacement', [30, 55, 204]],
    ['removed'],
  ]) {
    const configured = color !== undefined;
    if (configured) {
      const icon = `icon-${variant}.png`;
      const splash = `splash-${variant}.png`;
      png(path.join(app, icon), 1024, 1024, color);
      png(path.join(app, splash), 300, 180, color);
      config.icons = { [target]: icon };
      config.splash = splash;
    } else {
      delete config.icons;
      delete config.splash;
    }
    writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n');
    local('corepack', ['pnpm', 'build', target]);
    assert.deepEqual(
      authored.map((file) => hash(readFileSync(file))),
      before,
      'Authored files remain untouched',
    );
    assert.equal(
      existsSync(work),
      configured,
      'The staging directory follows the config',
    );
    signatures.push(verify(configured));
    console.log(`PASS ${target} ${variant} phone branding`);
  }
  assert(
    signatures[0].every((original, i) => original !== signatures[1][i]),
    'The branded images changed in the rebuilt package',
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
