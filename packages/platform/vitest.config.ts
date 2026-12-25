import { readFileSync } from 'node:fs';
import { configDefaults, defineConfig } from 'vitest/config';
import solidPlugin from 'vite-plugin-solid';

// Every renderer subpath resolves to its TypeScript source, so a test sees a
// renderer edit without a rebuild. Most of the renderer's exports name only
// the built file; its source has the same path without `dist/`.
const renderer = new URL('../renderer/', import.meta.url);
const rendererExports = JSON.parse(
  readFileSync(new URL('package.json', renderer), 'utf8'),
).exports as Record<string, string | { default: string }>;
export const rendererSources = Object.entries(rendererExports).map(
  ([subpath, target]) => ({
    find: new RegExp(`^@solid-multiplatform/renderer${subpath.slice(1)}$`),
    replacement: new URL(
      (typeof target === 'string' ? target : target.default)
        .replace(/^\.\/dist\//, './')
        .replace(/\.js$/, '.ts'),
      renderer,
    ).pathname,
  }),
);

// The same for this package's subpaths that name only the built file
// (`./input`, `./semantics`): an app test that imports one must get the
// module the source condition gives everything else, not a second copy of
// the focus manager from dist.
const platformExports = JSON.parse(
  readFileSync(new URL('package.json', import.meta.url), 'utf8'),
).exports as Record<string, unknown>;
const platformSources = Object.entries(platformExports).flatMap(
  ([subpath, target]) =>
    typeof target === 'string' && /^\.\/dist\/src\/.*\.js$/.test(target)
      ? [
          {
            find: new RegExp(
              `^@solid-multiplatform/platform${subpath.slice(1)}$`,
            ),
            replacement: new URL(
              target.replace(/^\.\/dist\//, './').replace(/\.js$/, '.ts'),
              import.meta.url,
            ).pathname,
          },
        ]
      : [],
);

const shared = [
  ...configDefaults.exclude,
  // Real-renderer tests run in a browser: vitest.webgl.config.ts.
  'tests/webgl/**',
  'tests/native/**',
  'tests/cli/**',
  'examples/**',
  'bench/**',
  // node:test files: scripts/lab/gates.sh runs them with node --test.
  'tests/verify/**/*.test.mjs',
  // .claude/** holds nested git worktrees with their own copies of tests.
  '.claude/**',
];

export default defineConfig(() => ({
  define: {
    __DEV__: false,
    SOLIDTV_DOM_RENDERING: true,
  },
  plugins: [
    solidPlugin({
      hot: false,
      solid: {
        moduleName: '@solid-multiplatform/platform',
        generate: 'universal',
        builtIns: [],
      },
    }),
  ],
  test: {
    watch: false,
    exclude: shared,
    passWithNoTests: true,
    environment: 'jsdom',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          exclude: [...shared, 'tests/host/**'],
          // One renderer for every file in a worker: tests/setup.ts.
          isolate: false,
          // Shared scene state is put back after every file.
          setupFiles: ['./tests/reset.ts'],
        },
      },
      {
        extends: true,
        // The reference app's own tests (apps/showreel/tests/unit), so every
        // landing runs them. Each file is isolated: the app mounts a whole
        // shell, and this project must not share the unit project's scene.
        resolve: { alias: platformSources },
        test: {
          name: 'showreel',
          dir: new URL('../../apps/showreel', import.meta.url).pathname,
          include: ['tests/unit/**/*.test.{ts,tsx}'],
          isolate: true,
          setupFiles: ['./tests/reset.ts'],
        },
      },
      {
        extends: true,
        test: {
          // Each file starts its own app on its own host.
          name: 'host',
          include: ['tests/host/**/*.test.{ts,tsx}'],
          isolate: true,
          // Packages of a device build, for a test that loads a host's
          // launcher and mocks what it uses of them.
          alias: {
            '@nativescript/core': new URL(
              './tests/stubs/nativescript.ts',
              import.meta.url,
            ).pathname,
            '@nativescript/canvas': new URL(
              './tests/stubs/nativescript.ts',
              import.meta.url,
            ).pathname,
            '@nativescript/canvas-polyfill': new URL(
              './tests/stubs/nativescript.ts',
              import.meta.url,
            ).pathname,
          },
        },
      },
    ],
  },
  resolve: {
    dedupe: ['solid-js'],
    conditions: ['@solidtv/source', 'browser', 'development'],
    alias: [
      ...rendererSources,
      // @solidjs/router resolves to untranspiled .jsx under the
      // `@solidtv/source` condition, which vitest can't load. Tests only
      // need <Route> to exist.
      {
        find: '@solidjs/router',
        replacement: new URL('./tests/stubs/solidjs-router.ts', import.meta.url)
          .pathname,
      },
      {
        find: '@roku-sdk/solid',
        replacement: new URL('./tests/stubs/roku-solid.mjs', import.meta.url)
          .pathname,
      },
      // The SDK packages the Roku anchor (hosts/roku/anchor.tsx) imports.
      {
        find: /^@roku-sdk\/(rsg-ts|components)$/,
        replacement: new URL('./tests/stubs/roku-sdk.mjs', import.meta.url)
          .pathname,
      },
      // The Roku host's services (tests/host, tests/host-roku) read the
      // firmware through it; each test mocks what it uses.
      {
        find: '@roku-sdk/rsg-ts/runtime',
        replacement: new URL(
          './tests/webgl/scenegraph-sdk/runtime.ts',
          import.meta.url,
        ).pathname,
      },
    ],
  },
}));
