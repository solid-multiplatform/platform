// @ts-check
// Loads and validates solid-platform.config.{mjs,js,json} from the app root.
// Apps created before the config file keep working: solid-platform.json
// (name and targets) is read when no config file exists.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { available, validateName } from './files.mjs';
import { engines } from './vite-config.mjs';
import { tizenOptionalKeys } from '../hosts/web-tv/keys.mjs';

export const configFiles = [
  'solid-platform.config.mjs',
  'solid-platform.config.js',
  'solid-platform.config.json',
];
const legacyFile = 'solid-platform.json';
const known = new Set([
  'id',
  'name',
  'displayName',
  'version',
  'targets',
  'desktop',
  'icons',
  'splash',
  'deepLinks',
  'services',
  'video',
  'signing',
  'app',
  'tizen',
  'webos',
]);
const appKeys = ['fonts', 'designSize', 'theme', 'overscan'];
const tizenKeys = [
  'packageId',
  'access',
  'privileges',
  'minVersion',
  'remoteKeys',
];
const webosKeys = ['vendor', 'minVersion'];
// A Tizen access origin: scheme://host[:port], where `*.` before the host
// adds its subdomains. The host is a DNS name, an IPv4 address or a single
// label such as localhost.
const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const origin = new RegExp(
  `^[a-z][a-z0-9+.-]*://(?:\\*\\.)?${label}(?:\\.${label})*(?::(\\d{1,5}))?$`,
  'i',
);
// Control characters, and the noncharacters XML cannot hold: a launcher name
// or vendor with one breaks config.xml or shows as garbage.
const unprintable = /[\p{Cc}\uFFFE\uFFFF]/u;
const themes = ['system', 'light', 'dark'];
// A value under one of these keys would be a credential written into the
// project. Signing settings name environment variables instead.
const inlineSecret = /pass(word|wd)?$|secret$|token$/i;

/** @param {unknown} value */
const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Checks a config object and fills in the optional parts. Every error names
 * the file and the key path.
 * @param {unknown} raw
 * @param {string} [source] file name used in messages
 * @param {readonly string[]} [allowed] target names
 * @returns {import('./config.d.ts').ResolvedConfig}
 */
export function validateConfig(raw, source = 'config', allowed = available) {
  /** @type {(key: string, message: string) => never} */
  const fail = (key, message) => {
    throw new Error(`${source}: ${key}: ${message}`);
  };
  if (!isObject(raw)) throw new Error(`${source}: expected an object`);
  const config = /** @type {Record<string, any>} */ (raw);
  for (const key of Object.keys(config))
    if (!known.has(key))
      fail(key, 'unknown key (known: ' + [...known].join(', ') + ')');

  if (typeof config.name !== 'string') fail('name', 'required string');
  try {
    validateName(config.name);
  } catch (error) {
    fail('name', /** @type {Error} */ (error).message);
  }

  if (!Array.isArray(config.targets) || !config.targets.length)
    fail('targets', 'required non-empty array of target names');
  config.targets.forEach(
    (/** @type {unknown} */ target, /** @type {number} */ i) => {
      if (typeof target !== 'string' || !allowed.includes(target))
        fail(
          `targets[${i}]`,
          `unknown target ${JSON.stringify(target)} (available: ${allowed.join(', ')})`,
        );
    },
  );
  if (new Set(config.targets).size !== config.targets.length)
    fail('targets', 'lists a target twice');

  if (config.id !== undefined) {
    if (
      typeof config.id !== 'string' ||
      !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_-]*)+$/i.test(config.id)
    )
      fail(
        'id',
        'expected a reverse-DNS application id such as com.example.app',
      );
    // LG's rules for a webOS app id.
    if (config.targets.includes('webos')) {
      if (!/^[a-z0-9.-]+$/.test(config.id))
        fail(
          'id',
          'a webOS app id has only lowercase letters, digits, "-" and "."',
        );
      if (/^com\.(?:palm|palmdts|webos|lge)(?:\.|$)/.test(config.id))
        fail(
          'id',
          'webOS reserves ids under com.palm, com.palmdts, com.webos and com.lge',
        );
    }
  }
  /** @type {(key: string, value: unknown) => void} */
  const text = (key, value) => {
    if (value === undefined) return;
    if (typeof value !== 'string' || !value.trim())
      fail(key, 'expected a non-empty string');
    if (unprintable.test(value))
      fail(key, 'expected text without control characters');
  };
  text('displayName', config.displayName);
  if (config.version !== undefined) {
    // Numbers without leading zeros: ares-package rejects 01.2.3.
    const core =
      typeof config.version === 'string' &&
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/.exec(
        config.version,
      );
    if (!core) fail('version', 'expected a version such as 1.2.3');
    if (
      config.targets.includes('tizen') &&
      (Number(core[1]) > 255 ||
        Number(core[2]) > 255 ||
        Number(core[3]) > 65535)
    )
      fail('version', 'a Tizen version is at most 255.255.65535');
  }

  /** @type {(key: string, value: unknown) => void} */
  const pathOrMap = (key, value) => {
    if (value === undefined || typeof value === 'string') return;
    if (!isObject(value))
      fail(key, 'expected a file path or an object of file paths');
    for (const [name, file] of Object.entries(/** @type {object} */ (value)))
      if (typeof file !== 'string') fail(`${key}.${name}`, 'expected a string');
  };
  pathOrMap('icons', config.icons);
  pathOrMap('splash', config.splash);

  /** @type {(key: string, value: unknown) => string[]} */
  const strings = (key, value) => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) fail(key, 'expected an array of strings');
    /** @type {unknown[]} */ (value).forEach((item, i) => {
      if (typeof item !== 'string' || !item)
        fail(`${key}[${i}]`, 'expected a non-empty string');
    });
    return /** @type {string[]} */ (value);
  };
  if (config.deepLinks !== undefined && !isObject(config.deepLinks))
    fail('deepLinks', 'expected { schemes, hosts }');
  for (const key of Object.keys(config.deepLinks ?? {}))
    if (key !== 'schemes' && key !== 'hosts')
      fail('deepLinks.' + key, 'unknown key (known: schemes, hosts)');
  const schemes = strings('deepLinks.schemes', config.deepLinks?.schemes);
  schemes.forEach((scheme, i) => {
    if (!/^[a-z][a-z0-9+.-]*$/.test(scheme) || /^(?:http|https)$/.test(scheme))
      fail(`deepLinks.schemes[${i}]`, 'expected a custom URL scheme without "://"');
  });
  const hosts = strings('deepLinks.hosts', config.deepLinks?.hosts).map((host, i) => {
    const name = host.replace(/^\*\./, '');
    if (
      name.length > 253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(name)
    )
      fail(`deepLinks.hosts[${i}]`, 'expected a DNS host without protocol, port or path');
    return host.toLowerCase();
  });
  const services = strings('services', config.services);
  // What the video package may do beyond playing: each needs an entry in
  // the app's manifest, which the build writes.
  const video = config.video ?? {};
  const videoOptions = ['pictureInPicture', 'backgroundPlayback'];
  if (!isObject(video))
    fail('video', 'expected { ' + videoOptions.join(', ') + ' }');
  for (const [key, value] of Object.entries(video)) {
    if (!videoOptions.includes(key))
      fail(
        'video.' + key,
        'unknown key (known: ' + videoOptions.join(', ') + ')',
      );
    if (value !== undefined && typeof value !== 'boolean')
      fail('video.' + key, 'expected true or false');
  }

  // The desktop window's chrome and size are chosen at startup: the runtime
  // builds the window before the app runs, so they cannot be options of
  // `desktopHost`.
  const titleBars = ['native', 'custom', 'hidden'];
  const desktop = config.desktop ?? {};
  if (!isObject(desktop)) fail('desktop', 'expected { titleBar, window }');
  for (const key of Object.keys(desktop))
    if (key !== 'titleBar' && key !== 'window')
      fail('desktop.' + key, 'unknown key (known: titleBar, window)');
  if (desktop.titleBar !== undefined && !titleBars.includes(desktop.titleBar))
    fail('desktop.titleBar', 'expected one of ' + titleBars.join(', '));
  // In layout units, as the app lays itself out: the display's scale makes
  // them pixels. The runtime's limit is 65535 either way.
  const windowKeys = ['width', 'height', 'minWidth', 'minHeight'];
  const window = desktop.window;
  if (window !== undefined) {
    if (!isObject(window))
      fail('desktop.window', 'expected { ' + windowKeys.join(', ') + ' }');
    for (const [key, value] of Object.entries(window)) {
      if (!windowKeys.includes(key))
        fail(
          'desktop.window.' + key,
          'unknown key (known: ' + windowKeys.join(', ') + ')',
        );
      const least = key.startsWith('min') ? 0 : 1;
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < least ||
        value > 65535
      )
        fail(
          'desktop.window.' + key,
          `expected a number from ${least} to 65535`,
        );
    }
    if (
      (window.minWidth ?? 0) > (window.width ?? 1280) ||
      (window.minHeight ?? 0) > (window.height ?? 720)
    )
      fail(
        'desktop.window',
        'the minimum is larger than the size (1280 x 720 when not given)',
      );
  }

  if (config.signing !== undefined && !isObject(config.signing))
    fail('signing', 'expected an object keyed by target');
  for (const [target, settings] of Object.entries(config.signing ?? {})) {
    if (!allowed.includes(target))
      fail(
        'signing.' + target,
        `unknown target (available: ${allowed.join(', ')})`,
      );
    if (!isObject(settings)) fail('signing.' + target, 'expected an object');
    for (const [key, value] of Object.entries(
      /** @type {object} */ (settings),
    )) {
      if (inlineSecret.test(key))
        fail(
          `signing.${target}.${key}`,
          `do not store credentials in the config; name an environment variable in ${key}Env`,
        );
      if (typeof value !== 'string')
        fail(`signing.${target}.${key}`, 'expected a string');
    }
  }

  const tizen = config.tizen ?? {};
  if (!isObject(tizen))
    fail('tizen', 'expected { ' + tizenKeys.join(', ') + ' }');
  for (const key of Object.keys(tizen))
    if (!tizenKeys.includes(key))
      fail(
        'tizen.' + key,
        'unknown key (known: ' + tizenKeys.join(', ') + ')',
      );
  if (
    tizen.packageId !== undefined &&
    (typeof tizen.packageId !== 'string' ||
      !/^[0-9a-zA-Z]{10}$/.test(tizen.packageId))
  )
    fail('tizen.packageId', 'expected 10 letters and digits');
  const access = strings('tizen.access', tizen.access);
  if (tizen.access !== undefined && !access.length)
    fail('tizen.access', 'expected at least one origin');
  access.forEach((value, i) => {
    const match = origin.exec(value);
    if (value !== '*' && (!match || Number(match[1] ?? 0) > 65535))
      fail(
        `tizen.access[${i}]`,
        'expected "*" or an origin such as https://api.example.com, https://*.example.com or http://192.0.2.1:8080',
      );
  });
  /** @type {(key: 'tizen' | 'webos', value: unknown) => void} */
  const minVersion = (key, value) => {
    const versions = engines[key].map(([version]) => version);
    if (value !== undefined && !versions.includes(/** @type {string} */ (value)))
      fail(
        key + '.minVersion',
        `expected one of ${versions.map((v) => JSON.stringify(v)).join(', ')}`,
      );
  };
  minVersion('tizen', tizen.minVersion);
  const privileges = strings('tizen.privileges', tizen.privileges);
  privileges.forEach((value, i) => {
    if (!/^https?:\/\/[a-z0-9.-]+\/privilege\/[\w.-]+$/i.test(value))
      fail(
        `tizen.privileges[${i}]`,
        'expected a privilege URI such as http://developer.samsung.com/privilege/productinfo',
      );
  });
  const remoteKeys = strings('tizen.remoteKeys', tizen.remoteKeys);
  remoteKeys.forEach((value, i) => {
    if (!tizenOptionalKeys.includes(value))
      fail(
        `tizen.remoteKeys[${i}]`,
        `expected one of ${tizenOptionalKeys.map((k) => JSON.stringify(k)).join(', ')} (the media keys are always registered)`,
      );
  });
  const webos = config.webos ?? {};
  if (!isObject(webos))
    fail('webos', 'expected { ' + webosKeys.join(', ') + ' }');
  for (const key of Object.keys(webos))
    if (!webosKeys.includes(key))
      fail(
        'webos.' + key,
        'unknown key (known: ' + webosKeys.join(', ') + ')',
      );
  text('webos.vendor', webos.vendor);
  minVersion('webos', webos.minVersion);

  const app = config.app ?? {};
  if (!isObject(app)) fail('app', 'expected { fonts, designSize, theme }');
  for (const key of Object.keys(app))
    if (!appKeys.includes(key))
      fail('app.' + key, 'unknown key (known: ' + appKeys.join(', ') + ')');
  if (app.fonts !== undefined) {
    if (!Array.isArray(app.fonts)) fail('app.fonts', 'expected an array');
    app.fonts.forEach(
      (/** @type {unknown} */ font, /** @type {number} */ i) => {
        const key = `app.fonts[${i}]`;
        if (!isObject(font)) fail(key, 'expected { family, atlas, file }');
        const entry = /** @type {Record<string, unknown>} */ (font);
        for (const name of Object.keys(entry))
          if (!['family', 'atlas', 'file'].includes(name))
            fail(`${key}.${name}`, 'unknown key (known: family, atlas, file)');
        if (typeof entry.family !== 'string' || !entry.family)
          fail(key + '.family', 'required string');
        for (const name of ['atlas', 'file']) {
          const value = entry[name];
          if (value === undefined) continue;
          if (typeof value !== 'string' || !value || /[\\/]/.test(value))
            fail(`${key}.${name}`, 'expected a file name without a directory');
        }
        if (entry.atlas === undefined && entry.file === undefined)
          fail(
            key,
            'needs an atlas (assets/fonts) or a file (targets/roku/fonts)',
          );
      },
    );
  }
  if (app.designSize !== undefined) {
    const size = app.designSize;
    if (
      !isObject(size) ||
      Object.keys(size).sort().join() !== 'height,width' ||
      ![size.width, size.height].every((n) => Number.isFinite(n) && n > 0)
    )
      fail(
        'app.designSize',
        'expected { width, height } with positive numbers',
      );
  }
  if (app.theme !== undefined && !themes.includes(app.theme))
    fail('app.theme', 'expected one of ' + themes.join(', '));
  if (app.overscan !== undefined) {
    const value = app.overscan;
    const edges = ['bottom', 'left', 'right', 'top'];
    const amount = (/** @type {unknown} */ n) =>
      typeof n === 'number' && Number.isFinite(n) && n >= 0;
    if (
      value !== 'auto' &&
      !(amount(value) && value < 0.5) &&
      !(
        isObject(value) &&
        Object.keys(value).sort().join() === edges.join() &&
        edges.every((edge) => amount(value[edge]))
      )
    )
      fail(
        'app.overscan',
        "expected 'auto', a fraction from 0 to 0.5, or { top, right, bottom, left }",
      );
  }

  return {
    app: {
      fonts: app.fonts,
      designSize: app.designSize,
      theme: app.theme,
      overscan: app.overscan,
    },
    id: config.id,
    name: config.name,
    displayName: config.displayName,
    version: config.version,
    targets: [...config.targets],
    desktop: {
      titleBar: desktop.titleBar,
      ...(window === undefined ? {} : { window: { ...window } }),
    },
    icons: config.icons,
    splash: config.splash,
    deepLinks: { schemes, hosts },
    services,
    video: {
      pictureInPicture: video.pictureInPicture === true,
      backgroundPlayback: video.backgroundPlayback === true,
    },
    signing: config.signing ?? {},
    tizen: {
      packageId: tizen.packageId,
      access: tizen.access === undefined ? undefined : access,
      privileges,
      minVersion: tizen.minVersion,
      remoteKeys: /** @type {import('./config.d.ts').TizenRemoteKey[]} */ ([
        ...new Set(remoteKeys),
      ]),
    },
    webos: { vendor: webos.vendor, minVersion: webos.minVersion },
    source,
  };
}

/** @param {string} root @returns {string | undefined} the config file name in `root` */
export function findConfig(root) {
  return configFiles.find((file) => existsSync(path.join(root, file)));
}

/** @param {string} file */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(
      `${path.basename(file)}: ${/** @type {Error} */ (error).message}`,
    );
  }
}

/**
 * The project's settings, from the config file or, for older apps, from
 * solid-platform.json. Synchronous so every build step can call it.
 * @param {string} root the app directory
 * @returns {import('./config.d.ts').ResolvedConfig}
 */
export function loadConfig(root) {
  const file = findConfig(root);
  if (!file) {
    if (!existsSync(path.join(root, legacyFile)))
      throw new Error(
        `No ${configFiles[2]} in ${root}. Run this from an app directory.`,
      );
    return validateConfig(readJson(path.join(root, legacyFile)), legacyFile);
  }
  const full = path.join(root, file);
  if (file.endsWith('.json')) return validateConfig(readJson(full), file);
  let loaded;
  try {
    // Node 22.12 and later load ES modules synchronously when they have no
    // top-level await.
    loaded = createRequire(import.meta.url)(full);
  } catch (error) {
    throw new Error(`${file}: ${/** @type {Error} */ (error).message}`);
  }
  return validateConfig(loaded?.default ?? loaded, file);
}
