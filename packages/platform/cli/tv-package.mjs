// @ts-check
// The Tizen and webOS packages of a browser-TV build: the manifests, made
// from the app's config and the syntax floor the bundle was built for, and
// the vendor tools that pack the build with them.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { CliError } from './context.mjs';
import { spawnable } from './files.mjs';

/** @typedef {import('./types.d.ts').TargetContext} TargetContext */
/** @typedef {import('./config.d.ts').SolidPlatformConfig} Config */

/**
 * The oldest Chromium each browser-TV build parses on: the modern build's
 * esbuild target (`chrome85`) and the `--legacy` build's plugin-legacy target
 * (`Chrome >= 38`), both set in templates/web/tv-vite.config.mjs.
 */
export const buildFloors = { modern: 85, legacy: 38 };

/**
 * The Chromium major of Samsung's TV web engine in each Tizen version, oldest
 * first. A package requires the oldest Tizen whose engine parses its bundle.
 * Tizen 2.3 and 2.4 (2015 and 2016 TVs) run WebKit and are not supported.
 * @type {ReadonlyArray<readonly [tizen: string, chromium: number]>}
 */
export const tizenEngines = [
  ['3.0', 47],
  ['4.0', 56],
  ['5.0', 63],
  ['5.5', 69],
  ['6.0', 76],
  ['6.5', 85],
];

/** @param {number} chromium the build's floor */
export function tizenRequiredVersion(chromium) {
  const engine = tizenEngines.find(([, major]) => major >= chromium);
  if (!engine)
    throw new CliError(`No Tizen TV in the table runs Chromium ${chromium}.`);
  return engine[0];
}

/** Both stores take three numbers; a prerelease suffix is dropped. */
const packageVersion = (/** @type {Config} */ config) =>
  (config.version ?? '0.2.0').replace(/-.*/, '');

/** @param {string} value */
const xml = (value) =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      /** @type {Record<string, string>} */ ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&apos;',
      })[c] ?? c,
  );

/**
 * Tizen's ids. The package id is ten letters and digits, derived from the
 * app id (or the id `init` writes when the config has none), so renaming the
 * app keeps it; `tizen.packageId` replaces it. The application id is the
 * package id and the app name's letters and digits.
 * @param {Config} config
 */
export function tizenIds(config) {
  const appId = config.id ?? 'dev.solidapp.a' + config.name.replaceAll('-', '');
  const packageId =
    config.tizen?.packageId ??
    createHash('sha256').update(appId).digest('hex').slice(0, 10);
  return {
    widgetId: `http://${appId}/`,
    packageId,
    applicationId:
      packageId + '.' + config.name.replace(/[^0-9a-zA-Z]/g, '').slice(0, 52),
  };
}

const internet = 'http://tizen.org/privilege/internet';
const remoteKeys = 'http://tizen.org/privilege/tv.inputdevice';

/**
 * The Tizen `config.xml` for a bundle that parses on Chromium `floor`.
 * @param {Config} config
 * @param {number} floor
 * @returns {string}
 */
export function tizenConfigXml(config, floor) {
  const { widgetId, packageId, applicationId } = tizenIds(config);
  const privileges = new Set([
    internet,
    remoteKeys,
    ...(config.tizen?.privileges ?? []),
  ]);
  // WARP: without an <access> element the app reaches no network origin.
  // `https://*.example.com` is the origin with its subdomains.
  const access = (config.tizen?.access ?? ['*']).map((origin) =>
    origin === '*' || origin.includes('://*.')
      ? `<access origin="${xml(origin.replace('://*.', '://'))}" subdomains="true"/>`
      : `<access origin="${xml(origin)}" subdomains="false"/>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" id="${xml(widgetId)}" version="${xml(packageVersion(config))}" viewmodes="maximized">
  <tizen:application id="${xml(applicationId)}" package="${xml(packageId)}" required_version="${tizenRequiredVersion(floor)}"/>
  <tizen:app-control>
    <tizen:src name="index.html" reload="disable"/>
    <tizen:operation name="http://samsung.com/appcontrol/operation/eden_resume"/>
  </tizen:app-control>
  <content src="index.html"/>
  <name>${xml(config.displayName ?? config.name)}</name>
  <icon src="icon.png"/>
  <tizen:profile name="tv-samsung"/>
${[...privileges].map((name) => `  <tizen:privilege name="${xml(name)}"/>`).join('\n')}
${access.map((element) => '  ' + element).join('\n')}
</widget>
`;
}

/**
 * The webOS `appinfo.json`. Back reaches the app as keyCode 461 instead of
 * going through the history API, so the framework's back handling (modals,
 * then screens, then exit) decides what it does.
 * @param {Config} config
 */
export function webosAppInfo(config) {
  return {
    id: config.id ?? 'dev.solidapp.' + config.name,
    version: packageVersion(config),
    vendor: config.webos?.vendor ?? 'Application developer',
    requiredACG: [],
    type: 'web',
    main: 'index.html',
    title: config.displayName ?? config.name,
    icon: 'icon.png',
    resolution: '1920x1080',
    disableBackHistoryAPI: true,
  };
}

/**
 * The Tizen signing profile: `signing.tizen.profile`, else the variable
 * builds have always read. An empty value is unset.
 * @param {TargetContext} ctx
 * @returns {string | undefined}
 */
export function tizenProfile(ctx) {
  let configured;
  try {
    configured = ctx.config.signing.tizen?.profile;
  } catch {
    // Outside an app directory there is no config to read.
  }
  return configured || ctx.env.TIZEN_SECURITY_PROFILE || undefined;
}

/**
 * Writes the manifest into a finished build of `target` and packs it:
 * `ares-package` makes the webOS `.ipk`; `tizen package` makes the signed
 * `.wgt` when there is a signing profile, else the app directory stays
 * unsigned.
 * @param {TargetContext} ctx
 * @param {'tizen' | 'webos'} target
 * @param {{ legacy?: boolean }} [options]
 */
export function packageTV(ctx, target, { legacy = false } = {}) {
  const dir = path.join(ctx.root, 'targets', target);
  const out = legacy ? 'dist-legacy' : 'dist';
  const dist = path.join(dir, out);
  const floor = legacy ? buildFloors.legacy : buildFloors.modern;
  /** @type {(bin: string, args: string[]) => void} */
  const run = (bin, args) => {
    const [file, argv] = spawnable(bin, args);
    const result = ctx.exec(file, argv, { cwd: dir, stdio: 'inherit' });
    if (result.status !== 0)
      throw new CliError(
        `${bin === 'tizen' ? 'tizen package' : 'ares-package'} ${
          result.status === null
            ? 'could not start: ' + String(result.stderr).trim()
            : 'failed with exit code ' + result.status
        }`,
      );
  };
  if (target === 'webos') {
    ctx.writeFile(
      path.join(dist, 'appinfo.json'),
      JSON.stringify(webosAppInfo(ctx.config), null, 2) + '\n',
    );
    // Vite has minified the bundle already.
    run('corepack', [
      'pnpm',
      'exec',
      'ares-package',
      '--no-minify',
      dist,
      '--outdir',
      dist + '-package',
    ]);
    ctx.out(
      `Packaged targets/webos/${out}-package. The bundle needs Chromium ${floor} or later.`,
    );
    return;
  }
  ctx.writeFile(
    path.join(dist, 'config.xml'),
    tizenConfigXml(ctx.config, floor),
  );
  const profile = tizenProfile(ctx);
  if (profile)
    run('tizen', ['package', '-t', 'wgt', '-s', profile, '--', dist]);
  ctx.out(
    profile
      ? `Packaged a signed .wgt in targets/tizen/${out}`
      : `Wrote the unsigned app to targets/tizen/${out}; set signing.tizen.profile to make a .wgt`,
  );
  ctx.out(
    `config.xml requires Tizen ${tizenRequiredVersion(floor)} or later: the bundle needs Chromium ${floor}.`,
  );
}
