// One target's project under targets/<target>: what init writes for each
// target it is given, what `add target` writes, and what a build writes for a
// target in the config that has no project yet. The framework comes from the
// app's own package.json: an app made by init gets its vendor archives, an
// app that links a checkout (link: or workspace:) gets the same package
// directories.
import path from 'node:path';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { tvBrowsers } from './variants.mjs';
import { CliError } from './context.mjs';
import { validateConfig } from './config.mjs';
import {
  available,
  copy,
  framework,
  json,
  project,
  template,
  write,
  writeJson,
} from './files.mjs';

// What a target project installs of the app's dependencies. The desktop
// target installs nothing: its host package is the app's (`add desktop`).
const required = [
  '@solid-multiplatform/platform',
  '@solid-multiplatform/renderer',
  'solid-js',
];
const shared = [...required, '@solidjs/router', '@solid-multiplatform/video'];

/** The pnpm version pinned for the app and every target. */
export function packageManager() {
  // pnpm pack strips packageManager from the top-level release manifest.
  return (
    json(path.join(framework, 'package.json')).packageManager ??
    json(path.join(framework, 'examples/roku/package.json')).packageManager
  );
}

/**
 * The dependencies of a target project: the framework and Solid as the app's
 * package.json names them, with paths rewritten for targets/<target>.
 * `file:vendor/x.tgz` becomes `file:../../vendor/x.tgz`; `link:` and
 * `workspace:` become `file:` to the real directory of the package.
 *
 * A `file:` directory, not a link: pnpm installs it as it installs an
 * archive, the packed files with the package's own dependencies and its
 * peers (Solid, the Roku SDK) resolved to the target's, and copies it again
 * on the install every build starts with. A link would leave the package's
 * imports to the checkout's install: a second Solid beside the target's, and
 * no Roku SDK for the Roku host's sources.
 */
export function frameworkDeps(root) {
  const dependencies = json(path.join(root, 'package.json')).dependencies ?? {};
  const absent = required.filter((name) => !dependencies[name]);
  if (absent.length)
    throw new CliError(
      `package.json: the app's dependencies need ${absent.join(', ')}.`,
    );
  const real = realpathSync(root);
  // Every target project is two levels below the app.
  const relative = (to) =>
    path
      .relative(path.join(real, 'targets', 'target'), to)
      .split(path.sep)
      .join('/');
  const realDir = (dir, name, spec) => {
    try {
      return realpathSync(dir);
    } catch {
      throw new CliError(
        spec.startsWith('workspace:')
          ? `package.json: ${name} is a workspace package; install the workspace (corepack pnpm install) first.`
          : `package.json: ${name} is ${spec}, which does not exist.`,
      );
    }
  };
  const result = {};
  for (const [name, spec] of Object.entries(dependencies)) {
    if (!shared.includes(name)) continue;
    result[name] = spec.startsWith('file:')
      ? 'file:' + relative(path.resolve(real, spec.slice(5)))
      : spec.startsWith('link:')
        ? 'file:' +
          relative(realDir(path.resolve(real, spec.slice(5)), name, spec))
        : spec.startsWith('workspace:')
          ? 'file:' +
            relative(realDir(path.join(real, 'node_modules', name), name, spec))
          : spec;
  }
  return result;
}

/** Writes targets/<target> for the app in `root`. */
export function scaffoldTarget(root, target) {
  const dest = path.join(root, 'targets', target);
  const name = project(root).name;
  if (target === 'desktop') {
    // The desktop target has no Node dependencies: its host package and
    // runtime are installed separately with `solid-platform add desktop`.
    write(path.join(dest, 'pnpm-workspace.yaml'), "packages:\n  - '.'\n");
    writeJson(path.join(dest, 'package.json'), {
      name: 'desktop-host',
      packageManager: packageManager(),
      private: true,
      type: 'module',
    });
    return;
  }
  const dependencies = frameworkDeps(root);
  if (target !== 'web' && !tvBrowsers.includes(target))
    return device(root, target, dependencies);
  writeJson(path.join(dest, 'package.json'), {
    name: 'web-host',
    private: true,
    type: 'module',
    packageManager: packageManager(),
    scripts: { build: 'vite build', dev: 'vite' },
    dependencies,
    devDependencies: {
      vite: '8.0.13',
      'vite-plugin-solid': '2.11.12',
      ...(tvBrowsers.includes(target)
        ? { '@vitejs/plugin-legacy': '8.2.4', terser: '5.51.2' }
        : {}),
      ...(target === 'webos' ? { '@webos-tools/cli': '3.2.6' } : {}),
    },
  });
  write(
    path.join(dest, 'pnpm-workspace.yaml'),
    'onlyBuiltDependencies:\n  - esbuild\n',
  );
  for (const file of ['index.html', 'vite.config.mjs', 'manifest.webmanifest'])
    write(
      path.join(dest, file),
      template(
        'web/' +
          (file === 'vite.config.mjs' && tvBrowsers.includes(target)
            ? target === 'ps4'
              ? 'ps4-vite.config.mjs'
              : 'tv-vite.config.mjs'
            : file),
        { APP_NAME: name, TARGET: target },
      ),
    );
  copy(
    path.join(framework, 'cli/templates/web/icon.png'),
    path.join(dest, 'public/icon.png'),
  );
  copy(
    path.join(framework, 'cli/templates/web/sw.js'),
    path.join(dest, 'public/sw.js'),
  );
}

/** A device target, from the example of its family. */
function device(root, target, dependencies) {
  const origin = path.join(
    framework,
    'examples',
    target === 'ios'
      ? 'apple-tv'
      : target === 'android'
        ? 'android-tv'
        : target,
  );
  const dest = path.join(root, 'targets', target);
  const pkg = json(path.join(origin, 'package.json'));
  Object.assign(pkg.dependencies, dependencies);
  pkg.name = 'host-' + target;
  delete pkg.description;
  writeJson(path.join(dest, 'package.json'), pkg);
  for (const file of ['pnpm-workspace.yaml', 'tsconfig.json'])
    copy(path.join(origin, file), path.join(dest, file));
  if (target === 'roku') {
    copy(
      path.join(origin, 'package-zip.py'),
      path.join(dest, 'package-zip.py'),
    );
    copy(path.join(origin, 'src'), path.join(dest, 'src'));
    // Roku draws text with a font file, not the SDF atlas the other targets
    // load from assets/fonts: the starter app's family (Lato) as a TTF, with
    // its licence, kept with this target.
    copy(
      path.join(framework, 'cli/templates/roku/fonts'),
      path.join(dest, 'fonts'),
    );
    write(
      path.join(dest, 'roku-config.ts'),
      `import { rokuConfig } from '@solid-multiplatform/platform/roku/preset';
export default rokuConfig({ title: ${JSON.stringify(project(root).name)}, entry: 'work/main.ts', assets: 'work/assets' });
`,
    );
    pkg.devDependencies.brighterscript = '0.73.8';
    writeJson(path.join(dest, 'package.json'), pkg);
    return;
  }
  const copyResource = (file) =>
    copy(path.join(origin, file), path.join(dest, file));
  if (target === 'android-tv' || target === 'android') {
    for (const file of [
      'App_Resources/Android/src/main/AndroidManifest.xml',
      'App_Resources/Android/src/main/res',
    ])
      copyResource(file);
    const resource = path.join(dest, 'App_Resources/Android');
    if (target === 'android') {
      copy(
        path.join(framework, 'hosts/android/AndroidManifest.xml'),
        path.join(resource, 'src/main/AndroidManifest.xml'),
      );
      // A phone keeps its status bar: only a television is fullscreen. The
      // scene draws behind the bar and `viewport().insets` says where it is.
      const styles = path.join(resource, 'src/main/res/values/styles.xml');
      write(
        styles,
        readFileSync(styles, 'utf8').replace(
          /\s*<item name="android:windowFullscreen">[^<]*<\/item>/,
          '',
        ),
      );
    }
    const base = readFileSync(
      path.join(origin, 'App_Resources/Android/app.gradle'),
      'utf8',
    ).split('// Android installs native executables')[0];
    write(
      path.join(resource, 'app.gradle'),
      base +
        "\napply from: file(getAppResourcesPath().toString() + '/Android/plugins.gradle')\n",
    );
    write(
      path.join(resource, 'settings.gradle'),
      "apply from: new File(settingsDir, '../../work/plugins.settings.gradle')\n",
    );
    write(
      path.join(resource, 'plugins.gradle'),
      "apply from: new File(rootProject.projectDir, '../../work/plugins.app.gradle')\n",
    );
  } else {
    copyResource('App_Resources');
    copyResource('svg-compat');
  }
  const appName = project(root).name;
  const bundleId = 'dev.solidapp.a' + appName.replaceAll('-', '');
  const config = readFileSync(
    path.join(origin, 'nativescript.config.ts'),
    'utf8',
  ).replaceAll('dev.solidmultiplatform.fixture', bundleId);
  const appleConfig =
    target === 'ios' || target === 'apple-tv'
      ? config.replace(
          'export default {',
          `export default {\n  ${target === 'ios' ? 'ios' : 'tvos'}: { NativeSource: [{ name: 'SolidPlugins', path: './work/swift/*.swift' }] },`,
        )
      : config;
  write(path.join(dest, 'nativescript.config.ts'), appleConfig);
  const webpack = readFileSync(
    path.join(origin, 'webpack.config.js'),
    'utf8',
  ).replace('../../tests/webgl/fonts', 'work/fonts');
  write(path.join(dest, 'webpack.config.js'), webpack);
  const fn =
    target === 'android-tv'
      ? 'runAndroidTV'
      : target === 'android'
        ? 'runAndroid'
        : target === 'ios'
          ? 'runIOS'
          : 'runAppleTV';
  write(
    path.join(dest, 'app/app.ts'),
    `import { ${fn} } from '@solid-multiplatform/platform/${target}';\n${fn}(async host => { const app = await import('../work/main'); return { mount: () => app.mount(host) }; });\n`,
  );
}

/** Whether targets/<target> holds a project. */
export const scaffolded = (root, target) =>
  existsSync(path.join(root, 'targets', target, 'package.json'));

/**
 * `solid-platform add target <name>`: lists the target in a JSON config and
 * writes its project. Returns the lines to print.
 */
export function addTarget(root, target) {
  if (!available.includes(target))
    throw new CliError(
      `Unknown target: ${target}. Targets: ${available.join(', ')}`,
    );
  const config = project(root);
  const lines = [];
  if (!config.targets.includes(target)) {
    const targets = [...config.targets, target];
    if (!config.source.endsWith('.json'))
      throw new CliError(
        `${config.source} is a module: change its targets to \`targets: [${targets.map((t) => `'${t}'`).join(', ')}],\` then run \`solid-platform add target ${target}\` again.`,
      );
    const file = path.join(root, config.source);
    const raw = json(file);
    raw.targets = targets;
    validateConfig(raw, config.source);
    writeJson(file, raw);
    lines.push(`Added ${target} to the targets in ${config.source}.`);
  }
  if (scaffolded(root, target))
    lines.push(`targets/${target} exists; it is kept as it is.`);
  else {
    scaffoldTarget(root, target);
    lines.push(
      `Created targets/${target}. Build it with \`solid-platform build ${target}\`.`,
    );
  }
  return lines;
}
