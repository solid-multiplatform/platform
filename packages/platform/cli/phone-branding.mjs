import { randomUUID } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  command,
  copy,
  framework,
  json,
  project,
  write,
  writeJson,
} from './files.mjs';

const managedResources = 'work/phone-branding/App_Resources';
const launch = 'SolidPlatformLaunch';
const iconAsset = 'SolidPlatformAppIcon';
const launchAsset = 'SolidPlatformLaunchImage';
const background = '#101826';
const androidIcon = 'drawable-nodpi/solid_platform_icon.png';
const androidSplash = {
  image: 'drawable-nodpi/solid_platform_splash.png',
  drawable: 'drawable/solid_platform_splash_background.xml',
  theme: 'values/solid_platform_launch.xml',
  modernTheme: 'values-v31/solid_platform_launch.xml',
};

// The file for `target` from an `icons` or `splash` setting: the setting
// itself when it is one path, else the target's entry, `default`, or the
// largest `NxN` entry.
export function pick(paths, target) {
  if (typeof paths === 'string') return paths;
  if (!paths) return undefined;
  const named = paths[target] || paths.default;
  if (named) return named;
  const dimensions = (key) => {
    const match = /^(\d+)(?:x(\d+))?$/.exec(key);
    return match ? Number(match[1]) * Number(match[2] ?? match[1]) : 0;
  };
  const sizes = Object.keys(paths)
    .filter(dimensions)
    .sort((a, b) => dimensions(b) - dimensions(a));
  return sizes.length ? paths[sizes[0]] : undefined;
}

function png(file, option) {
  if (!file) return undefined;
  const bytes = readFileSync(file);
  if (
    bytes.length < 24 ||
    bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
    bytes.toString('ascii', 12, 16) !== 'IHDR'
  )
    throw new Error(`${option} must name a PNG image: ${file}`);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width < 1 || height < 1)
    throw new Error(`${option} has invalid image dimensions: ${file}`);
  return { bytes, width, height };
}

const readAttribute = (tag, name) =>
  new RegExp(`\\s${name}\\s*=\\s*(['"])(.*?)\\1`).exec(tag)?.[2];
const setAttribute = (tag, name, value) => {
  const attr = new RegExp(`\\s${name}\\s*=\\s*(['"])(.*?)\\1`);
  const replacement = ` ${name}="${value}"`;
  return attr.test(tag)
    ? tag.replace(attr, replacement)
    : tag.replace(/\s*>$/, replacement + '>');
};

function androidBranding(resources, icon, splash) {
  const main = path.join(resources, 'Android/src/main');
  const file = path.join(main, 'AndroidManifest.xml');
  let xml = readFileSync(file, 'utf8');
  const app = /<application\b[^>]*>/.exec(xml)?.[0];
  const activity =
    /<activity\b[^>]*\bandroid:name\s*=\s*(['"])com\.tns\.NativeScriptActivity\1[^>]*>/.exec(
      xml,
    )?.[0];
  if (!app || !activity || activity.endsWith('/>'))
    throw new Error(
      'AndroidManifest.xml needs a NativeScript application and launcher activity',
    );
  let next = activity;
  if (icon) {
    const reference = '@drawable/solid_platform_icon';
    write(path.join(main, 'res', androidIcon), icon.bytes);
    xml = xml.replace(
      app,
      setAttribute(
        setAttribute(app, 'android:icon', reference),
        'android:roundIcon',
        reference,
      ),
    );
    next = setAttribute(next, 'android:icon', reference);
  }
  if (splash) {
    const normal =
      readAttribute(activity, 'android:theme') ??
      readAttribute(app, 'android:theme') ??
      '@style/AppTheme';
    write(path.join(main, 'res', androidSplash.image), splash.bytes);
    const scale = 192 / Math.max(splash.width, splash.height);
    const width = Math.max(1, Math.round(splash.width * scale));
    const height = Math.max(1, Math.round(splash.height * scale));
    write(
      path.join(main, 'res', androidSplash.drawable),
      `<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item><shape><solid android:color="${background}" /></shape></item>
  <item android:gravity="center" android:width="${width}dp" android:height="${height}dp">
    <bitmap android:src="@drawable/solid_platform_splash" android:gravity="fill" />
  </item>
</layer-list>\n`,
    );
    const theme = (body) =>
      `<resources>\n  <style name="${launch}" parent="${normal}">\n${body}  </style>\n</resources>\n`;
    write(
      path.join(main, 'res', androidSplash.theme),
      theme(
        '    <item name="android:windowBackground">@drawable/solid_platform_splash_background</item>\n',
      ),
    );
    write(
      path.join(main, 'res', androidSplash.modernTheme),
      theme(
        `    <item name="android:windowSplashScreenBackground">${background}</item>\n` +
          '    <item name="android:windowSplashScreenAnimatedIcon">@drawable/solid_platform_splash</item>\n',
      ),
    );
    next = setAttribute(next, 'android:theme', '@style/' + launch);
    const from = xml.indexOf(activity) + activity.length;
    const to = xml.indexOf('</activity>', from);
    if (to < 0)
      throw new Error('AndroidManifest.xml has an unclosed launcher activity');
    if (
      !/\bandroid:name\s*=\s*(['"])SET_THEME_ON_LAUNCH\1/.test(
        xml.slice(from, to),
      )
    )
      next += `\n      <meta-data android:name="SET_THEME_ON_LAUNCH" android:resource="${normal}" />`;
  }
  write(file, xml.replace(activity, next));
}

function asset(resources, name, type, image, settings) {
  const dir = path.join(resources, `Assets.xcassets/${name}.${type}`);
  write(path.join(dir, 'Image.png'), image.bytes);
  writeJson(path.join(dir, 'Contents.json'), {
    images: [{ idiom: 'universal', filename: 'Image.png', ...settings }],
    info: { version: 1, author: 'xcode' },
  });
}

function iosBranding(resources, icon, splash) {
  const ios = path.join(resources, 'iOS');
  if (icon) {
    if (icon.width !== 1024 || icon.height !== 1024)
      throw new Error('The iOS app icon must be a 1024 by 1024 PNG');
    asset(ios, iconAsset, 'appiconset', icon, {
      platform: 'ios',
      size: '1024x1024',
    });
    const xcconfig = path.join(ios, 'build.xcconfig');
    const original = existsSync(xcconfig) ? readFileSync(xcconfig, 'utf8') : '';
    const setting = /^[ \t]*ASSETCATALOG_COMPILER_APPICON_NAME\s*=[^\r\n]*/m;
    const override = `ASSETCATALOG_COMPILER_APPICON_NAME = ${iconAsset};`;
    write(
      xcconfig,
      setting.test(original)
        ? original.replace(setting, override)
        : original.trimEnd() + `\n${override}\n`,
    );
  }
  if (splash) {
    asset(ios, launchAsset, 'imageset', splash, { scale: '1x' });
    const source = readFileSync(
      path.join(
        framework,
        'examples/apple-tv/App_Resources/iOS/LaunchScreen.storyboard',
      ),
      'utf8',
    );
    const storyboard = source
      .replace(
        '<viewLayoutGuide',
        `<subviews>
                            <imageView clipsSubviews="YES" userInteractionEnabled="NO" contentMode="scaleAspectFit" image="${launchAsset}" translatesAutoresizingMaskIntoConstraints="NO" id="sol-im-img">
                                <rect key="frame" x="100" y="330" width="192" height="192"/>
                            </imageView>
                        </subviews>
                        <viewLayoutGuide`,
      )
      .replace(
        '</view>',
        `<constraints>
                            <constraint firstItem="sol-im-img" firstAttribute="centerX" secondItem="Ze5-6b-2t3" secondAttribute="centerX" id="sol-cx-ctr"/>
                            <constraint firstItem="sol-im-img" firstAttribute="centerY" secondItem="Ze5-6b-2t3" secondAttribute="centerY" id="sol-cy-ctr"/>
                            <constraint firstItem="sol-im-img" firstAttribute="width" constant="192" id="sol-wd-img"/>
                            <constraint firstItem="sol-im-img" firstAttribute="height" constant="192" id="sol-ht-img"/>
                        </constraints>
                    </view>`,
      )
      .replace(
        '</document>',
        `    <resources><image name="${launchAsset}" width="192" height="192"/></resources>\n</document>`,
      );
    write(path.join(ios, `${launch}.storyboard`), storyboard);
    const file = path.join(ios, 'Info.plist');
    const plist = readFileSync(file, 'utf8');
    const launchKey =
      /(<key>\s*UILaunchStoryboardName\s*<\/key>\s*)<string>[^<]*<\/string>/;
    const end = /<\/dict>\s*<\/plist>/;
    if (!launchKey.test(plist) && !end.test(plist))
      throw new Error('Expected an XML Info.plist dictionary');
    write(
      file,
      launchKey.test(plist)
        ? plist.replace(launchKey, `$1<string>${launch}</string>`)
        : plist.replace(
            end,
            (close) =>
              `\t<key>UILaunchStoryboardName</key>\n\t<string>${launch}</string>\n` +
              close,
          ),
    );
  }
}

// NativeScript loads this from the alternate config. Copy the resolved source
// folder once per build; the CLI recreates work/ before the next build.
export function preparePhoneBranding(directory, source, target, files) {
  const dest = path.join(directory, managedResources);
  if (!existsSync(dest)) {
    const icon = png(files.icon, 'icons');
    const splash = png(files.splash, 'splash');
    const pending = dest + '.pending';
    try {
      copy(path.resolve(directory, source ?? 'App_Resources'), pending);
      if (target === 'android') androidBranding(pending, icon, splash);
      else iosBranding(pending, icon, splash);
      renameSync(pending, dest);
    } finally {
      rmSync(pending, { recursive: true, force: true });
    }
  }
  return managedResources;
}

/** Run a phone build with a temporary NativeScript config when branded. */
export function buildWithPhoneBranding(root, directory, target, args) {
  if (target !== 'android' && target !== 'ios')
    return command('corepack', args, directory);
  const config = project(root);
  const icon = pick(config.icons, target);
  const splash = pick(config.splash, target);
  const state = path.join(directory, 'platforms', '.solid-phone-branding.json');
  const previous = existsSync(state) ? json(state) : {};
  const wanted = { icon: Boolean(icon), splash: Boolean(splash) };
  const branded = wanted.icon || wanted.splash;
  const removingIcon = previous.icon && !wanted.icon;
  const removingSplash = previous.splash && !wanted.splash;
  const build = (env) => {
    if (removingIcon || removingSplash) {
      const platform = path.join(directory, 'platforms', target);
      if (target === 'android') {
        // NativeScript leaves prepared values resources in the native app.
        // Remove only our files before it stages the authored resources again.
        const res = path.join(platform, 'app/src/main/res');
        if (removingIcon) rmSync(path.join(res, androidIcon), { force: true });
        if (removingSplash)
          for (const file of Object.values(androidSplash))
            rmSync(path.join(res, file), { force: true });
      } else {
        // Switching back to the untouched authored App_Resources leaves older
        // mtimes than .nsprepareinfo, so NativeScript skips re-merging
        // Info.plist and plugins-*.xcconfig unless we clear its prepare stamp.
        rmSync(path.join(platform, '.nsprepareinfo'), { force: true });
      }
      // Drop the old merged resource table or compiled simulator bundle.
      const output = target === 'android' ? 'app/build' : 'build';
      rmSync(path.join(platform, output), { recursive: true, force: true });
    }
    if (branded)
      writeJson(state, {
        icon: previous.icon || wanted.icon,
        splash: previous.splash || wanted.splash,
      });
    command('corepack', args, directory, env);
    if (branded) writeJson(state, wanted);
    else rmSync(state, { force: true });
  };
  if (!branded) return build();
  const files = {
    icon: icon && path.resolve(root, icon),
    splash: splash && path.resolve(root, splash),
  };
  const selected = process.env.NATIVESCRIPT_CONFIG_NAME;
  const custom =
    selected && selected !== 'false'
      ? [selected, `${selected}.ts`, `${selected}.js`]
      : [];
  const authored = [
    ...custom,
    'nativescript.config.ts',
    'nativescript.config.js',
  ]
    .map((name) => path.resolve(directory, name))
    .find(existsSync);
  if (!authored)
    throw new Error('Phone branding requires a NativeScript config file');
  const alternate = path.join(
    path.dirname(authored),
    `solid-platform-${randomUUID()}.ts`,
  );
  const stage = fileURLToPath(import.meta.url);
  const source = readFileSync(authored, 'utf8');
  writeFileSync(
    alternate,
    `${source}\n;
const solidPlatformAuthored = module.exports.default ?? module.exports;
const { preparePhoneBranding } = require(${JSON.stringify(stage)});
module.exports.default = {
  ...solidPlatformAuthored,
  appResourcesPath: preparePhoneBranding(${JSON.stringify(directory)}, solidPlatformAuthored.appResourcesPath, ${JSON.stringify(target)}, ${JSON.stringify(files)}),
};\n`,
    { flag: 'wx' },
  );
  // Keep NATIVESCRIPT_CONFIG_NAME relative to the app directory: NativeScript
  // also reads plugin nativescript.config.ts files (such as @nativescript/canvas
  // SPM packages) through ProjectConfigService.readConfig(pluginDir), and an
  // absolute config path would shadow every plugin's own config.
  const configName = path.relative(directory, alternate);
  try {
    build({
      ...process.env,
      NATIVESCRIPT_CONFIG_NAME: configName,
    });
  } finally {
    rmSync(alternate, { force: true });
  }
}
