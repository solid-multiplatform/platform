import { nativeDev } from './native-dev.mjs';
import { stageSources, tvBrowsers } from './variants.mjs';
import { CliError } from './context.mjs';
import { requireHostDesktopCli } from './host-desktop.mjs';
import {
  NATIVE_FORMS,
  appModule,
  appSettings,
  desktopComponent,
  mountComponent,
  nativeComponent,
  videoEngine,
  rokuComponentEntry,
} from './app-entry.mjs';
import {
  hasMedia,
  iconPlace,
  mediaPlace,
  stageIcons,
  stageMedia,
} from './icons.mjs';
import { buildWithPhoneBranding, pick } from './phone-branding.mjs';
import { buildProfile, writeViteProject } from './vite-config.mjs';
import { applyAndroidConfig } from './android-manifest.mjs';
import { syncNativeAppLinks } from './native-links.mjs';
import { applyAppleConfig } from './apple-plist.mjs';
import { scaffoldTarget, scaffolded } from './scaffold.mjs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  command,
  copy,
  framework,
  json,
  project,
  targets,
  template,
  validateName,
  write,
  writeJson,
} from './files.mjs';

function pluginsFor(root, target) {
  const dir = path.join(root, 'plugins');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => {
      const name = validateName(e.name);
      const plugin = json(path.join(dir, name, 'plugin.json'));
      if (plugin.name !== name)
        throw new Error('Plugin name must match its directory: ' + name);
      targets(plugin.targets.join(','), project(root).targets);
      return plugin;
    })
    .filter((p) => p.targets.includes(target))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// The desktop runtime's own build tool, from the app's dependencies or the
// workspace. Node is the build tool; what runs the app is the Rust binary.

function android(root, work, plugins, target) {
  const modules = plugins.map(({ name }) => {
    const relative = path
      .relative(
        path.join(root, 'targets', target, 'platforms/android'),
        path.join(root, 'plugins', name, target),
      )
      .split(path.sep)
      .join('/');
    return `include ':plugin-${name}'\nproject(':plugin-${name}').projectDir = new File(settingsDir, '${relative}')`;
  });
  write(path.join(work, 'plugins.settings.gradle'), modules.join('\n') + '\n');
  const pluginPaths = plugins.map(({ name }) => `':plugin-${name}'`);
  const dependencies = [
    '    solidPluginPaths.each { implementation project(it) }',
  ];
  const host = json(path.join(root, 'targets', target, 'package.json'));
  if (host.dependencies?.['@solid-multiplatform/video']) {
    // Match the Media3 engine supplied by the Android canvas-media plugin.
    dependencies.push(
      "    implementation 'androidx.media3:media3-exoplayer-hls:1.4.0'",
      "    implementation 'androidx.media3:media3-exoplayer-dash:1.4.0'",
    );
  }
  write(
    path.join(work, 'plugins.app.gradle'),
    `def solidPluginPaths = [${pluginPaths.join(', ')}]\n` +
      `dependencies {\n${dependencies.join('\n')}\n}\n` +
      template('android/plugin-metadata.gradle', {}) +
      (plugins.some((p) => p.androidKind === 'sidecar')
        ? 'android.packaging.jniLibs.useLegacyPackaging = true\n'
        : ''),
  );
}

function roku(work, plugins, dir) {
  mkdirSync(path.join(work, 'assets'), { recursive: true });
  if (!plugins.length) return;
  const source = path.join(work, 'bsc');
  for (const { name } of plugins) {
    const from = path.join(work, 'plugins', name, 'components');
    if (existsSync(from)) copy(from, path.join(source, 'components', name));
  }
  // Compile all plugins together so duplicate component names fail in one build.
  writeJson(path.join(work, 'bsconfig.json'), {
    rootDir: 'bsc',
    files: ['components/**/*'],
    stagingDir: 'assets',
    createPackage: false,
    copyToStaging: true,
    retainStagingDir: true,
    autoImportComponentScript: false,
  });
  command(
    'corepack',
    ['pnpm', 'exec', 'bsc', '--project', 'work/bsconfig.json'],
    dir,
  );
}

// Browser targets start through startApp on the web host, or on its Canvas
// 2D form; browser TVs wrap it for the fixed stage and the remote. `app` is
// how src/app starts: a component (its default export), or the `App` and
// `appOptions` exports of an app written before that. `remoteKeys` are the
// Tizen keys the config registers besides the media keys.
export function browserEntry(
  target,
  backend,
  { name, remoteKeys = [] },
  fonts,
  app,
  settings,
) {
  const tv = tvBrowsers.includes(target);
  const keys =
    target === 'tizen' && remoteKeys.length
      ? `, remoteKeys: ${JSON.stringify(remoteKeys)}`
      : '';
  const options = `{ target: '${target}', namespace: ${JSON.stringify(name)}${keys} }`;
  const base = backend === 'canvas' ? 'canvasHost' : 'webHost';
  const host =
    target === 'ps4'
      ? `ps4Host(${base}, ${options})`
      : tv
        ? `tvHost(${base}, ${options})`
        : `${base}(${options})`;
  return `import { onCleanup } from 'solid-js';
${app.component ? "import { appEntry } from '@solid-multiplatform/platform/app/entry';" : "import { createComponent } from '@solid-multiplatform/platform';"}
import { startApp } from '@solid-multiplatform/platform/host';
${
  backend === 'canvas'
    ? "import { canvasHost } from '@solid-multiplatform/platform/browser-tv/canvas';"
    : "import { webHost } from '@solid-multiplatform/platform/host/web';"
}
${target === 'ps4' ? "import { ps4Host } from '@solid-multiplatform/platform/browser-tv/input';" : tv ? "import { tvHost } from '@solid-multiplatform/platform/browser-tv/input';" : "import { registerServiceWorker } from '@solid-multiplatform/platform/pwa';"}
import { attachPlugins } from '@solid-multiplatform/platform/plugins';
${app.component ? `import App${app.options ? ', { options }' : ''} from './src/app';` : "import { App, appOptions } from './src/app';"}
import { plugins } from './plugins.mjs';
export function mount(host = { target: '${target}' }) {
  ${app.component ? `const entry = appEntry(App, plugins, ${settings}${app.options ? ', options' : ''});` : ''}
  return startApp(
    ${host},
    (context) => {
      // Plugins attach once the host's services exist and detach before they go.
      onCleanup(attachPlugins(plugins, host));
      return ${app.component ? 'entry.root()' : 'createComponent(App, { plugins, host: context })'};
    },
    ${app.component ? 'entry.options' : `appOptions(${fonts})`},
  );
}
mount();
${tv ? '' : "if (import.meta.env.PROD && 'serviceWorker' in navigator) void registerServiceWorker({ url: './sw.js' });\n"}`;
}

// assets/fonts holds the MSDF atlases WebGL draws text from and the font
// files Canvas 2D draws it from (and Roku, from targets/roku/fonts). A build
// stages the font files only where they are loaded. `dest` is the build's
// own: what an earlier build staged there (a Canvas build's font file, a
// font since removed from assets/fonts) does not ship.
function stageFonts(root, dest, canvas) {
  rmSync(dest, { recursive: true, force: true });
  const source = path.join(root, 'assets/fonts');
  if (!existsSync(source)) return;
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(source, dest, {
    recursive: true,
    filter: (file) => canvas || !/\.(ttf|otf|woff2?)$/i.test(file),
  });
}

/** The targets `solid-platform dev` runs. */
export const devTargets = ['web', 'desktop', 'android', 'ios'];

function buildTarget(root, target, { dev, legacy, backend, device, host }) {
  // Checks --legacy and --backend before anything is written.
  const profile = buildProfile(target, project(root), { legacy, backend });
  const canvas = profile.backend === 'canvas';
  const dir = path.join(root, 'targets', target);
  const work = path.join(dir, 'work');
  if (existsSync(work) && !existsSync(path.join(work, '.generated')))
    throw new Error('Unmanaged directory: ' + work);
  rmSync(work, { recursive: true, force: true });
  write(
    path.join(work, '.generated'),
    'Generated by solid-platform. Edit src or plugins in the project root.\n',
  );
  syncNativeAppLinks(dir, target, project(root).deepLinks);
  const plugins = pluginsFor(root, target);
  const imports = [];
  const entries = [];
  for (const [i, { name }] of plugins.entries()) {
    const src = path.join(root, 'plugins', name, target);
    const dest = path.join(work, 'plugins', name);
    // Native Android modules remain in their source directories and are compiled by Gradle.
    if (target === 'android-tv' || target === 'android')
      copy(path.join(src, 'index.mjs'), path.join(dest, 'index.mjs'));
    else copy(src, dest);
    const ext = target === 'roku' ? 'ts' : 'mjs';
    imports.push(
      `import * as plugin${i} from './plugins/${name}/index.${ext}';`,
    );
    entries.push(`  '${name}': plugin${i}`);
  }
  write(
    path.join(work, 'plugins.mjs'),
    imports.join('\n') +
      '\nexport const plugins = {\n' +
      entries.join(',\n') +
      '\n};\n',
  );
  const staged = stageSources(
    path.join(root, 'src'),
    path.join(work, 'src'),
    target,
  );
  if (target === 'desktop') {
    // The host package is the build tool and the runtime's launcher, both
    // from the app's dependencies. Node is never what runs the app.
    const cli = requireHostDesktopCli(root);
    const out = path.join(work, 'bundle');
    const fonts = path.join(work, 'fonts');
    stageFonts(root, fonts, false);
    const hasFonts = existsSync(fonts);
    if (dev === 'plugins') {
      // The plugin command fixture, run by the runtime without a window.
      write(
        path.join(work, 'plugins-entry.mjs'),
        "import { plugins } from './plugins.mjs';\n(async () => {\n  for (const [name, plugin] of Object.entries(plugins)) console.log(name, await plugin.run());\n  globalThis.__solid.exit(0);\n})();\n",
      );
      command(
        process.execPath,
        [cli, 'build', path.join(work, 'plugins-entry.mjs'), '--out', out],
        work,
      );
      command(
        process.execPath,
        [cli, 'run', path.join(out, 'app.js'), '--headless'],
        work,
      );
      return;
    }
    const app = appModule(work);
    if (!app.component)
      throw new CliError(
        'The desktop target runs a component app: src/app.tsx must default-export the app component (as the starter does).',
      );
    // One component, one startApp call: the runtime bundles the entry and
    // runs it.
    // The icons and the media go beside the script as the fonts do: one
    // more `--assets` each.
    const icons = stageIcons(root, 'desktop');
    const media = stageMedia(root, 'desktop');
    const settings = appSettings(
      root,
      'desktop',
      "'./fonts'",
      icons.base,
      undefined,
      media?.base,
    );
    write(
      path.join(work, 'entry.tsx'),
      settings.imports +
        '\n' +
        desktopComponent(settings.settings, app.options),
    );
    command(
      process.execPath,
      [
        cli,
        'build',
        path.join(work, 'entry.tsx'),
        '--out',
        out,
        ...(hasFonts ? ['--assets', fonts] : []),
        '--assets',
        icons.dir,
        ...(media ? ['--assets', media.dir] : []),
        ...(dev === true ? [] : ['--bytecode', '--minify']),
      ],
      work,
    );
    // A dev build is the script alone; bytecode is made only without dev.
    if (dev === true)
      command(
        process.execPath,
        [
          cli,
          'run',
          path.join(out, 'app.js'),
          ...(hasFonts ? ['--assets', fonts] : []),
          '--assets',
          icons.dir,
          ...(media ? ['--assets', media.dir] : []),
        ],
        work,
      );
    return;
  }
  if (target === 'web') {
    const publicDir = path.join(dir, 'public');
    const { name: appName, displayName } = project(root);
    if (!existsSync(path.join(publicDir, 'sw.js')))
      copy(
        path.join(framework, 'cli/templates/web/sw.js'),
        path.join(publicDir, 'sw.js'),
      );
    if (!existsSync(path.join(publicDir, 'manifest.webmanifest')))
      write(
        path.join(publicDir, 'manifest.webmanifest'),
        template('web/manifest.webmanifest', {
          // The value goes inside JSON strings.
          APP_NAME: JSON.stringify(displayName ?? appName).slice(1, -1),
        }),
      );
    if (!existsSync(path.join(publicDir, 'icon.png')))
      copy(
        path.join(framework, 'cli/templates/web/icon.png'),
        path.join(publicDir, 'icon.png'),
      );
  }
  const browser = target === 'web' || tvBrowsers.includes(target);
  // Roku draws text with font files. The starter's (targets/roku/fonts, from
  // init) is imported by the generated entry, which registers it under the
  // family the app names; the Roku preset packages the file and its layout
  // table.
  const rokuFont =
    target === 'roku' && existsSync(path.join(dir, 'fonts/Lato-Regular.ttf'));
  const fonts =
    target === 'roku'
      ? "'pkg:/fonts'"
      : browser
        ? "'./fonts'"
        : "'file:///app/fonts'";
  const app = appModule(work);
  // An app with the video package gets the target's engine installed.
  const video = json(path.join(dir, 'package.json')).dependencies?.[
    '@solid-multiplatform/video'
  ]
    ? videoEngine(target)
    : '';
  // Android, Android TV, iOS and tvOS run a component through `startApp` on
  // their `HostDefinition`; Roku installs its renderer and mounts directly.
  const nativeForm = NATIVE_FORMS[target];
  // Where this target serves the icons and the app's media: the app's
  // settings carry the bases, as they do the fonts. The files are staged
  // further down.
  const settings = app.component
    ? appSettings(
        root,
        target,
        fonts,
        iconPlace(target).base,
        profile.backend,
        hasMedia(root) ? mediaPlace(target).base : undefined,
      )
    : undefined;
  // Canvas 2D draws text from a font file; without one the TV's sans-serif
  // lays the text out, with other widths than the WebGL build's.
  if (canvas && settings?.fonts === 0)
    console.warn(
      `${target} (Canvas 2D): no font file (.ttf, .otf, .woff, .woff2) in assets/fonts, so text is drawn in the TV's sans-serif. Add the app's font there (\`init\` copies Lato-Regular.ttf).`,
    );
  write(
    path.join(work, 'main.ts'),
    video +
      (browser
        ? browserEntry(
            target,
            profile.backend,
            {
              name: project(root).name,
              remoteKeys: project(root).tizen.remoteKeys,
            },
            // An app from before the component API loads atlases itself.
            canvas ? 'undefined' : fonts,
            app,
            settings?.settings,
          )
        : app.component && target === 'roku'
          ? // Roku starts the host itself: one startApp call, the app's
            // default export, and the remote's media keys in the key map.
            `${settings.imports}\n${rokuComponentEntry(
              settings.settings,
              app.options,
              project(root).name,
            )}`
          : app.component
            ? // The app is a component: the entry wires it to the host. The same
              // text on Roku; the same shape on the four NativeScript targets.
              `${settings.imports}
${target === 'roku' ? "import { setRendererFactory } from '@solid-multiplatform/platform'; import { rokuHost } from '@solid-multiplatform/platform/roku';" : ''}
import App${app.options ? ', { options }' : ''} from './src/app';
import { appEntry } from '@solid-multiplatform/platform/app/entry';
${
  nativeForm
    ? "import { startApp } from '@solid-multiplatform/platform/host';\nimport { nativeHost } from '@solid-multiplatform/platform/nativescript/host';"
    : "import { mountApp } from '@solid-multiplatform/platform/host';"
}
import { attachPlugins } from '@solid-multiplatform/platform/plugins';
import { plugins } from './plugins.mjs';
export function mount(host = { target: '${target}' }) {
  const detach = attachPlugins(plugins, host);
  try {
    ${
      nativeForm
        ? nativeComponent(settings.settings, app.options, nativeForm)
        : mountComponent(settings.settings, app.options)
    }
    return () => { try { ${nativeForm ? 'stop?.()' : 'dispose()'}; } finally { detach(); } };
  } catch (error) { detach(); throw error; }
}
`
            : `${rokuFont ? "import { loadFonts } from '@solid-multiplatform/platform'; import lato from '../fonts/Lato-Regular.ttf';" : ''}
${target === 'roku' ? "import { setRendererFactory } from '@solid-multiplatform/platform'; import { rokuHost } from '@solid-multiplatform/platform/roku';" : ''}
import { mount as start } from './src/app';
import { attachPlugins } from '@solid-multiplatform/platform/plugins';
import { plugins } from './plugins.mjs';
export function mount(host = { target: '${target}' }) {
  const detach = attachPlugins(plugins, host);
  ${rokuFont ? "void loadFonts([{ fontFamily: 'Lato', fontUrl: lato }]).catch((error) => console.error(error));" : ''}
  try {
    const dispose = start(plugins, ${fonts}, host.input, host);
    return () => { try { dispose?.(); } finally { detach(); } };
  } catch (error) { detach(); throw error; }
}
`) +
      (target === 'roku' && !app.component
        ? // An app written before the component API: its own mount() builds
          // the renderer the host supplies when the scene exists.
          `rokuHost({ namespace: ${JSON.stringify(project(root).name)} }).launch((context) => { setRendererFactory((settings) => context.createRenderer(settings), context.loadFonts); return mount({ target: 'roku', ...context }); });\n`
        : ''),
  );
  if (target !== 'roku')
    stageFonts(
      root,
      browser ? path.join(dir, 'public/fonts') : path.join(work, 'fonts'),
      canvas,
    );
  if (target === 'android-tv' || target === 'android') {
    android(root, work, plugins, target);
    // The manifest entries the app's config asks for.
    const manifest = applyAndroidConfig(root, target, project(root));
    // The manifest is the app's own file: say what the build put in it.
    if (manifest.added.length)
      console.log(
        `Added to ${path.relative(root, manifest.file)}, for solid-platform.config.json: ${manifest.added.join(', ')}`,
      );
    if (manifest.removed.length)
      console.log(
        `Removed from ${path.relative(root, manifest.file)}, for solid-platform.config.json: ${manifest.removed.join(', ')}`,
      );
    if (manifest.unavailable.length)
      console.warn(
        `solid-platform.config.json: ${target} has no provider for ${manifest.unavailable.join(', ')}`,
      );
  }
  // A package installed from a directory (an app that links a checkout) is a
  // copy, which pnpm does not refresh in a hoisted node_modules (the
  // NativeScript targets), and a frozen lockfile keeps the dependencies it
  // had. Remove the copies and resolve again: every build installs the
  // packages as they are now.
  const directories = Object.entries(
    json(path.join(dir, 'package.json')).dependencies ?? {},
  )
    .filter(
      ([, spec]) =>
        spec.startsWith('file:') &&
        statSync(path.resolve(dir, spec.slice(5)), {
          throwIfNoEntry: false,
        })?.isDirectory(),
    )
    .map(([name]) => name);
  for (const name of directories)
    rmSync(path.join(dir, 'node_modules', name), {
      recursive: true,
      force: true,
    });
  command(
    'corepack',
    [
      'pnpm',
      'install',
      existsSync(path.join(dir, 'pnpm-lock.yaml')) && !directories.length
        ? '--frozen-lockfile'
        : '--no-frozen-lockfile',
    ],
    dir,
  );
  if (target === 'roku') roku(work, plugins, dir);
  // What follows goes into `work/assets` on Roku, after the plugin compile:
  // that is its staging directory, which it empties before it fills it.
  if (rokuFont && existsSync(path.join(dir, 'fonts/Lato-OFL.txt')))
    // The licence travels with the font into the package.
    copy(
      path.join(dir, 'fonts/Lato-OFL.txt'),
      path.join(work, 'assets/fonts/Lato-OFL.txt'),
    );
  // The framework's icons and the app's own, and the app's media.
  stageIcons(root, target);
  stageMedia(root, target);
  if (target === 'apple-tv' || target === 'ios') {
    // What every Apple app needs and the app's config asks for. Info.plist
    // is the app's own file: say what the build put in it.
    const plist = applyAppleConfig(root, target, project(root));
    const file = path.relative(root, plist.file);
    if (plist.added.length)
      console.log(`Added to ${file}: ${plist.added.join(', ')}`);
    if (plist.removed.length)
      console.log(`Removed from ${file}: ${plist.removed.join(', ')}`);
    if (plist.unavailable.length)
      console.warn(
        `solid-platform.config.json: ${target} has no provider for ${plist.unavailable.join(', ')}`,
      );
    const swiftDir = path.join(work, 'swift');
    mkdirSync(swiftDir, { recursive: true });
    if (
      json(path.join(dir, 'package.json')).dependencies?.[
        '@solid-multiplatform/video'
      ]
    ) {
      const app = createRequire(path.join(dir, 'package.json'));
      copy(
        app.resolve('@solid-multiplatform/video/swift'),
        path.join(swiftDir, 'SolidPlayback.swift'),
      );
    }
    for (const { name } of plugins) {
      const from = path.join(root, 'plugins', name, 'apple');
      for (const file of readdirSync(from).filter((f) =>
        f.endsWith('.swift'),
      )) {
        if (existsSync(path.join(swiftDir, file)))
          throw new Error('Duplicate Swift source: ' + file);
        copy(path.join(from, file), path.join(swiftDir, file));
      }
    }
  }
  if (dev === true && (target === 'android' || target === 'ios'))
    return nativeDev(root, target, device, staged);
  if (target === 'apple-tv' || target === 'ios')
    buildWithPhoneBranding(root, dir, target, [
      'pnpm',
      'exec',
      'ns',
      'build',
      target === 'ios' ? 'ios' : 'tvos',
      '--emulator',
      '--env.production',
      '--no-hmr',
    ]);
  else if (!browser)
    buildWithPhoneBranding(root, dir, target, ['pnpm', dev ? 'dev' : 'build']);
  else {
    // The launcher icon the Tizen and webOS manifests name: the app's own,
    // else the template's that Vite copies from public/. Checked before the
    // build so a wrong setting fails fast.
    const icon =
      (target === 'tizen' || target === 'webos') &&
      pick(project(root).icons, target);
    if (icon && !(/\.png$/i.test(icon) && existsSync(path.resolve(root, icon))))
      throw new Error(
        `${project(root).source}: icons: the ${target} launcher icon must be a PNG file in the app: ${icon}`,
      );
    // The Vite config and the page are the build's own, in work/; what an
    // older init wrote beside them is not read.
    const stale = [
      'vite.config.mjs',
      'index.html',
      'manifest.webmanifest',
    ].filter((file) => existsSync(path.join(dir, file)));
    if (stale.length)
      console.log(
        `targets/${target}: ${stale.join(', ')} ${stale.length > 1 ? 'are' : 'is'} no longer read; each build writes its own into targets/${target}/work. Delete ${stale.length > 1 ? 'them' : 'it'}.`,
      );
    const { displayName, name } = project(root);
    const vite = writeViteProject({
      target,
      dir,
      profile,
      dev: dev === true,
      host,
      title: displayName ?? name,
    });
    command('corepack', ['pnpm', 'exec', 'vite', ...vite], dir);
    if (icon)
      copy(
        path.resolve(root, icon),
        path.join(dir, profile.outDir, 'icon.png'),
      );
  }
}

// A build holds targets/<target>/.solid-build.lock, with its process id in
// it, from start to end. A process writes its id right after it creates the
// lock, so a lock without one that is older than this was left by a CLI
// from before the id, or by a process killed in between.
const lockWithoutId = 10_000;

function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Takes the target's build lock, or says who holds it. Returns the release. */
export function lockTarget(root, target) {
  const lock = path.join(root, 'targets', target, '.solid-build.lock');
  const shown = `targets/${target}/.solid-build.lock`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      mkdirSync(lock);
      writeFileSync(path.join(lock, 'pid'), String(process.pid));
      return () => rmSync(lock, { recursive: true, force: true });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    let pid, age;
    try {
      const text = readFileSync(path.join(lock, 'pid'), 'utf8').trim();
      if (/^[1-9]\d*$/.test(text)) pid = Number(text);
    } catch {
      // No id yet, or the lock is gone: its age says which.
    }
    try {
      age = Date.now() - statSync(lock).mtimeMs;
    } catch {
      continue; // released meanwhile
    }
    if (pid === undefined ? age < lockWithoutId : running(pid))
      throw new CliError(
        `Build already active${pid === undefined ? '' : ` (pid ${pid})`}: ${shown}. Wait for it to end, or stop it.`,
      );
    rmSync(lock, { recursive: true, force: true });
    console.log(
      `Removed ${shown}: ${pid === undefined ? 'an interrupted build left it' : `pid ${pid} is no longer running`}.`,
    );
  }
  throw new CliError(`Build already active: ${shown}.`);
}

/**
 * Builds `target` of the app in `root`. `options`: `dev` serves or launches
 * it after the build (`plugins` runs the desktop plugins); `legacy` and
 * `backend` choose a browser TV's build; `device` is the phone a dev session
 * runs on.
 */
export function build(root, target, options = {}) {
  const config = project(root);
  if (!config.targets.includes(target))
    throw new Error('Unknown target: ' + target);
  if (!scaffolded(root, target)) {
    scaffoldTarget(root, target);
    console.log(
      `Created targets/${target}: ${config.source} lists ${target} and the app had no project for it.`,
    );
  }
  const unlock = lockTarget(root, target);
  // Ctrl+C reaches the whole foreground process group: the tool running now
  // stops too, and with a listener this process outlives it to release the
  // lock. A listener cannot run while spawnSync blocks, so SIGTERM keeps its
  // default: caught, a SIGTERM sent to this process alone would wait for the
  // whole build. It ends the process and leaves a lock the next build takes.
  // Once: a second Ctrl+C, while a dev session shuts down, ends the process.
  let signal;
  const interrupt = (name) => (signal = name);
  process.once('SIGINT', interrupt);
  const release = () => {
    process.off('SIGINT', interrupt);
    unlock();
  };
  const stopped = (error) => {
    const by = signal ?? error?.signal;
    // The shell's code for a process a signal ended: 130 for Ctrl+C.
    return by
      ? new CliError(`Stopped (${by}).`, 128 + constants.signals[by])
      : error;
  };
  let session;
  try {
    session = buildTarget(root, target, options);
  } catch (error) {
    release();
    throw stopped(error);
  }
  if (!session) return release();
  return session.then(
    () => {
      release();
      if (signal) throw stopped();
    },
    (error) => {
      release();
      throw stopped(error);
    },
  );
}
