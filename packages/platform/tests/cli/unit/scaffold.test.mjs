// What a target project holds (cli/scaffold.mjs): the files init wrote for
// each target before the writer moved out of it, and the dependencies an app
// that links the workspace gets instead of vendor archives.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  frameworkDeps,
  scaffoldTarget,
} from '../../../cli/scaffold.mjs';
import { scratch } from './helpers.mjs';

const framework = fileURLToPath(new URL('../../../', import.meta.url));
const source = (file) => readFileSync(path.join(framework, file));
const sourceText = (file) => source(file).toString();
const pnpm = JSON.parse(sourceText('examples/roku/package.json'))
  .packageManager;

/** Every file under `dir`, by its path relative to `dir`. */
function files(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory()
      ? files(full, base)
      : [path.relative(base, full).split(path.sep).join('/')];
  });
}

/** `dir`'s files, as `prefix/<file>` paths with their bytes. */
const tree = (dir, prefix) =>
  Object.fromEntries(
    files(path.join(framework, dir)).map((file) => [
      `${prefix}/${file}`,
      source(`${dir}/${file}`),
    ]),
  );

function assertTree(dir, expected) {
  assert.deepEqual(files(dir).sort(), Object.keys(expected).sort(), dir);
  for (const [file, content] of Object.entries(expected))
    assert.deepEqual(
      readFileSync(path.join(dir, file)),
      Buffer.from(content),
      file,
    );
}

const json = (value) => JSON.stringify(value, null, 2) + '\n';

// The package.json and config init writes for `demo-app`.
const vendorApp = {
  'package.json': JSON.stringify({
    name: 'demo-app',
    dependencies: {
      '@solid-multiplatform/platform':
        'file:vendor/solid-multiplatform-platform-0.3.0.tgz',
      '@solid-multiplatform/renderer':
        'file:vendor/solid-multiplatform-renderer-0.3.0.tgz',
      'solid-js': '1.9.17',
      '@solidjs/router': '0.16.1',
    },
    devDependencies: { typescript: '7.0.2' },
  }),
  'solid-platform.config.json': JSON.stringify({
    id: 'dev.solidapp.ademoapp',
    name: 'demo-app',
    version: '0.1.0',
    targets: ['web', 'tizen', 'roku', 'android-tv'],
  }),
};
const vendorDeps = {
  '@solid-multiplatform/platform':
    'file:../../vendor/solid-multiplatform-platform-0.3.0.tgz',
  '@solid-multiplatform/renderer':
    'file:../../vendor/solid-multiplatform-renderer-0.3.0.tgz',
  'solid-js': '1.9.17',
  '@solidjs/router': '0.16.1',
};

function browser(target, vite, devDependencies) {
  const values = (file) =>
    sourceText(`cli/templates/web/${file}`)
      .replaceAll('__APP_NAME__', 'demo-app')
      .replaceAll('__TARGET__', target);
  return {
    'package.json': json({
      name: 'web-host',
      private: true,
      type: 'module',
      packageManager: pnpm,
      scripts: { build: 'vite build', dev: 'vite' },
      dependencies: vendorDeps,
      devDependencies: {
        vite: '8.0.13',
        'vite-plugin-solid': '2.11.12',
        ...devDependencies,
      },
    }),
    'pnpm-workspace.yaml': 'onlyBuiltDependencies:\n  - esbuild\n',
    'index.html': values('index.html'),
    'vite.config.mjs': values(vite),
    'manifest.webmanifest': values('manifest.webmanifest'),
    'public/icon.png': source('cli/templates/web/icon.png'),
    'public/sw.js': source('cli/templates/web/sw.js'),
  };
}

function example(target, changes) {
  const pkg = JSON.parse(sourceText(`examples/${target}/package.json`));
  Object.assign(pkg.dependencies, vendorDeps);
  pkg.name = 'host-' + target;
  delete pkg.description;
  changes?.(pkg);
  return {
    'package.json': json(pkg),
    'pnpm-workspace.yaml': source(`examples/${target}/pnpm-workspace.yaml`),
    'tsconfig.json': source(`examples/${target}/tsconfig.json`),
  };
}

test('a target project is what init wrote for it: web, tizen, roku, android-tv', (t) => {
  const root = scratch(t, vendorApp);
  for (const target of ['web', 'tizen', 'roku', 'android-tv'])
    scaffoldTarget(root, target);
  const at = (target) => path.join(root, 'targets', target);

  assertTree(at('web'), browser('web', 'vite.config.mjs', {}));
  assertTree(
    at('tizen'),
    browser('tizen', 'tv-vite.config.mjs', {
      '@vitejs/plugin-legacy': '8.2.4',
      terser: '5.51.2',
    }),
  );
  assertTree(at('roku'), {
    ...example('roku', (pkg) => {
      pkg.devDependencies.brighterscript = '0.73.8';
    }),
    'package-zip.py': source('examples/roku/package-zip.py'),
    ...tree('examples/roku/src', 'src'),
    ...tree('cli/templates/roku/fonts', 'fonts'),
    'roku-config.ts': `import { rokuConfig } from '@solid-multiplatform/platform/roku/preset';
export default rokuConfig({ title: "demo-app", entry: 'work/main.ts', assets: 'work/assets' });
`,
  });
  const android = 'App_Resources/Android';
  assertTree(at('android-tv'), {
    ...example('android-tv'),
    [`${android}/src/main/AndroidManifest.xml`]: source(
      `examples/android-tv/${android}/src/main/AndroidManifest.xml`,
    ),
    ...tree(`examples/android-tv/${android}/src/main/res`, `${android}/src/main/res`),
    [`${android}/app.gradle`]:
      sourceText(`examples/android-tv/${android}/app.gradle`).split(
        '// Android installs native executables',
      )[0] +
      "\napply from: file(getAppResourcesPath().toString() + '/Android/plugins.gradle')\n",
    [`${android}/settings.gradle`]:
      "apply from: new File(settingsDir, '../../work/plugins.settings.gradle')\n",
    [`${android}/plugins.gradle`]:
      "apply from: new File(rootProject.projectDir, '../../work/plugins.app.gradle')\n",
    'nativescript.config.ts': sourceText(
      'examples/android-tv/nativescript.config.ts',
    ).replaceAll('dev.solidmultiplatform.fixture', 'dev.solidapp.ademoapp'),
    'webpack.config.js': sourceText(
      'examples/android-tv/webpack.config.js',
    ).replace('../../tests/webgl/fonts', 'work/fonts'),
    'app/app.ts':
      "import { runAndroidTV } from '@solid-multiplatform/platform/android-tv';\nrunAndroidTV(async host => { const app = await import('../work/main'); return { mount: () => app.mount(host) }; });\n",
  });
});

test('an app that links the workspace installs the same package directories in each target', (t) => {
  const renderer = path.join(framework, '../renderer');
  const root = scratch(t, {
    'solid-platform.config.json': JSON.stringify({
      id: 'com.example.linked',
      name: 'linked',
      targets: ['web', 'roku', 'android-tv'],
    }),
  });
  // An absolute link, a relative one, and a workspace dependency, which
  // pnpm installs as a link in node_modules.
  const video = path.join(root, 'checkout/video');
  mkdirSync(video, { recursive: true });
  mkdirSync(path.join(root, 'node_modules/@solid-multiplatform'), {
    recursive: true,
  });
  symlinkSync(
    video,
    path.join(root, 'node_modules/@solid-multiplatform/video'),
  );
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'linked',
      dependencies: {
        '@solid-multiplatform/platform': 'link:' + framework,
        '@solid-multiplatform/renderer':
          'link:' + path.relative(root, renderer),
        '@solid-multiplatform/video': 'workspace:*',
        'solid-js': '1.9.17',
        'left-pad': '1.3.0',
      },
    }),
  );
  for (const target of ['web', 'roku', 'android-tv']) {
    scaffoldTarget(root, target);
    const dir = path.join(root, 'targets', target);
    const { dependencies } = JSON.parse(
      readFileSync(path.join(dir, 'package.json'), 'utf8'),
    );
    for (const [name, real] of [
      ['@solid-multiplatform/platform', framework],
      ['@solid-multiplatform/renderer', renderer],
      ['@solid-multiplatform/video', video],
    ]) {
      const spec = dependencies[name];
      // A directory pnpm installs as it installs an archive (scaffold.mjs).
      assert.match(spec, /^file:\.\.\//, `${target} ${name}: ${spec}`);
      assert.equal(
        realpathSync(path.resolve(dir, spec.slice(5))),
        realpathSync(real),
        `${target} ${name}`,
      );
    }
    assert.equal(dependencies['solid-js'], '1.9.17');
    // Only the framework and Solid: the app's other dependencies are its own.
    assert.equal(dependencies['left-pad'], undefined);
  }
});

test('the dependencies a target cannot get are one line each', (t) => {
  const app = (dependencies) =>
    scratch(t, { 'package.json': JSON.stringify({ dependencies }) });
  assert.throws(
    () => frameworkDeps(app({ 'solid-js': '1.9.17' })),
    {
      message:
        "package.json: the app's dependencies need @solid-multiplatform/platform, @solid-multiplatform/renderer.",
    },
  );
  const base = {
    '@solid-multiplatform/renderer': 'file:vendor/r.tgz',
    'solid-js': '1.9.17',
  };
  assert.throws(
    () =>
      frameworkDeps(
        app({ ...base, '@solid-multiplatform/platform': 'link:../missing' }),
      ),
    {
      message:
        'package.json: @solid-multiplatform/platform is link:../missing, which does not exist.',
    },
  );
  assert.throws(
    () =>
      frameworkDeps(
        app({ ...base, '@solid-multiplatform/platform': 'workspace:*' }),
      ),
    {
      message:
        'package.json: @solid-multiplatform/platform is a workspace package; install the workspace (corepack pnpm install) first.',
    },
  );
});
