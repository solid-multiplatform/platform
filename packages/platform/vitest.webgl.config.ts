// Real-renderer tests: Vitest browser mode in headless Chromium, Firefox and
// WebKit, drawing through @solid-multiplatform/renderer (WebGL, SDF text), not
// the DOM renderer.
//
//   pnpm test:webgl   (vitest run --config=vitest.webgl.config.ts)
//
// Needs Playwright's three engines: `npx playwright install chromium firefox webkit`.
// The default `vitest run` (vitest.config.ts, jsdom) excludes tests/webgl.
import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import solid from 'vite-plugin-solid';
import { firefoxLaunch } from './tests/webgl/firefox-launch.mjs';
import { serviceCommands } from './tests/webgl/service-commands.ts';
import { rendererSources } from './vitest.config.ts';
import { videoFixtures } from '../video/tests/media/server.mjs';

// Every engine runs the same suite. Chromium's headless build has no GPU, so
// it alone is launched on SwiftShader; Firefox and WebKit provide software
// WebGL themselves and reject Chromium's switches. Firefox's launch is shared
// with the showreel e2e (tests/webgl/firefox-launch.mjs), so the two cannot
// drift apart.
function launch(name: 'chromium' | 'firefox' | 'webkit') {
  if (name === 'chromium')
    return {
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    };
  if (name === 'firefox') return firefoxLaunch();
  return {};
}

// Chromium's pages are cross-origin isolated, which makes their clock 5 µs.
// Any other page's event times are rounded to 0.1 ms at random (Blink's
// TimeClamper), up to 0.7% of a finger's speed at 120 Hz: real touches
// (tests/verify/traces/touch.ts) would fling a different distance every run.
// `credentialless` still loads cross-origin images.
const ISOLATED = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

// All pages draw through the browser's one GPU process, in software. With
// vitest's 12 pages at once they wait on each other for up to a second, and
// tests that time an animation fail on a busy machine; half as many pages get
// through the suite as fast.
const PAGES = Math.max(1, Math.min(6, availableParallelism() - 1));

function engine(name: 'chromium' | 'firefox' | 'webkit') {
  return {
    extends: true as const,
    server: { headers: name === 'chromium' ? ISOLATED : {} },
    test: {
      name,
      maxWorkers: PAGES,
      browser: {
        enabled: true,
        headless: true,
        // A failure's screenshot of the canvas says nothing the assertion
        // does not, and would litter the tree with __screenshots__.
        screenshotFailures: false,
        // https://vitest.dev/guide/browser/playwright
        provider: playwright({
          launchOptions: launch(name),
          // The PS4 test is pointer-only: no touch, as the console's browser
          // reports a mouse. A desktop context is the same by default; this
          // makes it explicit for every engine.
          contextOptions: { hasTouch: false },
        }),
        instances: [{ browser: name }],
        // Offline, colour scheme, permissions and routed requests, for the
        // web services' behaviour tests.
        commands: serviceCommands,
      },
    },
  };
}

export default defineConfig({
  define: {
    // Solid: build without the DOM renderer, as a WebGL app does.
    SOLIDTV_DOM_RENDERING: false,
    // Renderer build flags (src/common/flags.ts): production build, no
    // inspector, no bounds events, as the bench and the demo app build it.
    __DEV__: false,
    __enableInspector__: false,
    __emitBoundsEvents__: false,
    __enableCompressedTextures__: false,
  },
  plugins: [
    solid({
      hot: false,
      solid: {
        moduleName: '@solid-multiplatform/platform',
        generate: 'universal',
        builtIns: [],
      },
    }),
    // The streaming fixtures under /__video/ (packages/video/tests/media).
    videoFixtures(),
  ],
  test: {
    include: ['tests/webgl/**/*.test.tsx'],
    watch: false,
    projects: [engine('chromium'), engine('firefox'), engine('webkit')],
  },
  resolve: {
    alias: [
      ...rendererSources,
      {
        find: '@roku-sdk/solid',
        replacement: new URL(
          './tests/webgl/scenegraph-sdk/nodes.ts',
          import.meta.url,
        ).pathname,
      },
      {
        find: '@roku-sdk/rsg-ts/runtime',
        replacement: new URL(
          './tests/webgl/scenegraph-sdk/runtime.ts',
          import.meta.url,
        ).pathname,
      },
    ],
    conditions: ['@solidtv/source', 'browser', 'development'],
    dedupe: ['solid-js', 'solid-js/universal', 'solid-js/store'],
  },
});
