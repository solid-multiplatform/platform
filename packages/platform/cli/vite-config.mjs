// @ts-check
// The Vite project of a browser build, written into targets/<target>/work by
// every build: the config and the page, from the target, the backend that
// draws and the oldest engine the bundle must parse on. Of targets/<target>
// the build reads only node_modules and public/.
import path from 'node:path';
import { CliError } from './context.mjs';
import { write } from './files.mjs';
import { tvBrowsers } from './variants.mjs';

/** @typedef {import('./config.d.ts').SolidPlatformConfig} Config */
/** @typedef {'webgl' | 'canvas'} Backend */
/**
 * @typedef {object} BuildProfile
 * @property {Backend} backend what draws the scene
 * @property {number | undefined} floor the oldest Chromium the bundle parses
 *   on; undefined for the web (Vite's default) and the PS4 (ES2017)
 * @property {'dist' | 'dist-legacy'} outDir
 */

/**
 * The Chromium major of each TV OS version's web engine, oldest first: the
 * one table behind `tizen.minVersion`, `webos.minVersion` and Tizen's
 * `required_version`. Tizen 2.3 and 2.4 (2015 and 2016 TVs) run WebKit and
 * are not in it.
 * @type {{ tizen: ReadonlyArray<readonly [string, number]>, webos: ReadonlyArray<readonly [string, number]> }}
 */
export const engines = {
  tizen: [
    ['3.0', 47],
    ['4.0', 56],
    ['5.0', 63],
    ['5.5', 69],
    ['6.0', 76],
    ['6.5', 85],
  ],
  webos: [
    ['3', 38],
    ['4', 53],
    ['5', 68],
    ['6', 79],
    ['22', 87],
  ],
};

/**
 * The floor of a TV build when the config names no older TV, and the lowest
 * floor esbuild alone builds for. Below it the build adds plugin-legacy's
 * syntax transforms and the polyfills the floor lacks.
 */
export const defaultFloor = 85;
/** `--legacy`: the Canvas 2D build for the oldest engine (webOS 3). */
export const legacyFloor = 38;

/**
 * What a browser build of `target` is: its backend, its syntax floor and
 * where it goes. `--legacy` is the Canvas 2D build at the Chromium 38 floor
 * in dist-legacy; `--backend` alone changes only the backend.
 * @param {string} target
 * @param {Config} config
 * @param {{ legacy?: boolean, backend?: Backend }} [options]
 * @returns {BuildProfile}
 */
export function buildProfile(target, config, { legacy = false, backend } = {}) {
  const tv = tvBrowsers.includes(target);
  if (legacy && !tv)
    throw new CliError('--legacy requires a browser TV or PS4 target');
  if (backend && !tv)
    throw new CliError(
      '--backend chooses what draws a browser TV or PS4 build; other targets have one backend',
    );
  if (legacy && backend === 'webgl')
    throw new CliError(
      '--legacy is the Canvas 2D build for Chromium 38. For WebGL on an older TV set tizen.minVersion or webos.minVersion in the config.',
    );
  /** @type {number | undefined} */
  let floor;
  if (legacy) floor = legacyFloor;
  else if (target === 'tizen' || target === 'webos') {
    const version = config[target]?.minVersion;
    floor =
      version === undefined
        ? defaultFloor
        : engines[target].find(([name]) => name === version)?.[1];
    if (floor === undefined)
      throw new CliError(`${target}.minVersion: unknown version ${version}`);
  } else if (target === 'vizio') floor = defaultFloor;
  return {
    backend: legacy ? 'canvas' : (backend ?? 'webgl'),
    floor,
    outDir: legacy ? 'dist-legacy' : 'dist',
  };
}

/**
 * The text of work/vite.config.mjs. `dir` is targets/<target>; `host` is the
 * address a dev server listens on (`dev web --host`).
 * @param {{ target: string, dir: string, profile: BuildProfile, dev: boolean, host?: string }} build
 */
export function viteConfig({ target, dir, profile, dev, host }) {
  const { backend, floor, outDir } = profile;
  const polyfilled = floor !== undefined && floor < defaultFloor;
  const syntax =
    floor !== undefined
      ? polyfilled
        ? undefined
        : `chrome${floor}`
      : target === 'ps4'
        ? // The PS4 browser is an old WebKit, not a Chromium.
          'es2017'
        : undefined;
  const conditions = tvBrowsers.includes(target)
    ? [...(backend === 'canvas' ? ['canvas'] : []), 'browser', 'import']
    : undefined;
  const at = (/** @type {string} */ file) =>
    JSON.stringify(path.join(dir, file));
  return `// Written by solid-platform on every build of ${target}: change the app's
// config or the build's flags, not this file.
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
${polyfilled ? "import legacy from '@vitejs/plugin-legacy';\n" : ''}import { variantUpdates } from '@solid-multiplatform/platform/cli/variants';
export default defineConfig({
  root: ${at('work')},
  base: './',
  publicDir: ${at('public')},
  envDir: ${JSON.stringify(dir)},
  build: {
    outDir: ${at(outDir)},
    emptyOutDir: true,${syntax ? `\n    target: '${syntax}',` : ''}
  },
  define: { SOLIDTV_DOM_RENDERING: false, __DEV__: ${dev} },${dev && host !== undefined ? `\n  server: { host: ${JSON.stringify(host)} },` : ''}
  plugins: [
    variantUpdates(${JSON.stringify(target)}${polyfilled ? `, ${floor}` : ''}),
    solid({
      hot: false,
      solid: {
        generate: 'universal',
        moduleName: '@solid-multiplatform/platform',
      },
    }),${polyfilled ? `\n    legacy({ targets: ['chrome >= ${floor}'], renderModernChunks: false }),` : ''}
  ],
  // The framework ships JSX for the app's Solid compiler; the dev server's
  // dependency bundler would serve it uncompiled.
  optimizeDeps: {
    exclude: ['@solid-multiplatform/platform', '@solid-multiplatform/renderer'],
  },
  resolve: {${conditions ? `\n    conditions: ${JSON.stringify(conditions)},` : ''}
    dedupe: [
      'solid-js',
      '@solid-multiplatform/platform',
      '@solid-multiplatform/renderer',
    ],
  },
});
`;
}

/** @param {string} text */
const html = (text) =>
  text.replace(
    /[&<>"]/g,
    (c) =>
      /** @type {Record<string, string>} */ ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
      })[c] ?? c,
  );

/**
 * The text of work/index.html. The web page links the manifest the build
 * keeps in public/.
 * @param {{ target: string, title: string }} page
 */
export function indexHtml({ target, title }) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta
      name="viewport"
      content="width=device-width,initial-scale=1,viewport-fit=cover"
    />
    <title>${html(title)}</title>
${target === 'web' ? '    <link rel="manifest" href="/manifest.webmanifest" />\n' : ''}    <meta name="theme-color" content="#0b1118" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
    <link rel="apple-touch-icon" href="./icon.png" />
    <style>
      html,
      body,
      #app {
        width: 100%;
        height: 100%;
        overflow: hidden;
      }
      body {
        background: #000;
        margin: 0;
      }
    </style>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
`;
}

/**
 * Writes the Vite project of one build into targets/<target>/work and
 * returns the `vite` arguments that run it there.
 * @param {{ target: string, dir: string, profile: BuildProfile, dev: boolean, host?: string, title: string }} build
 * @returns {string[]}
 */
export function writeViteProject(build) {
  const work = path.join(build.dir, 'work');
  write(path.join(work, 'vite.config.mjs'), viteConfig(build));
  write(path.join(work, 'index.html'), indexHtml(build));
  return [
    ...(build.dev ? [] : ['build']),
    '--config',
    path.join('work', 'vite.config.mjs'),
  ];
}
