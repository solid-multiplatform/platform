/**
 * The one Firefox launch used by every browser test in this repository:
 * `vitest.webgl.config.ts` (WebGL and Canvas in Firefox) and
 * `apps/showcase/tests/showcase.e2e.mjs` (the app-level walk).
 *
 * A Linux runner has no GPU. Firefox (142) then creates a WebGL context
 * through Mesa's llvmpipe only when it has an X display: without DISPLAY,
 * even headless, every context fails with "tryNativeGL ()" and
 * FEATURE_FAILURE_WEBGL_EXHAUSTED_DRIVERS. CI runs both callers under
 * `xvfb-run -a`, after running Firefox's GL probe once: Firefox gives the
 * probe 4 s at start-up, and a fresh runner's first GL program can take
 * longer (see test.yml). Keep them on this object: when they drifted apart the
 * showcase failed while the WebGL suite passed.
 */
export function firefoxLaunch() {
  return {
    headless: true,
    firefoxUserPrefs: {
      'webgl.disabled': false,
      'webgl.force-enabled': true,
      'webgl.out-of-process': false,
      'gfx.webrender.software': true,
      'layers.acceleration.disabled': true,
    },
    env: {
      ...process.env,
      LIBGL_ALWAYS_SOFTWARE: '1',
      // Mesa's software rasteriser by name, so every machine draws alike.
      GALLIUM_DRIVER: 'llvmpipe',
      MESA_LOADER_DRIVER_OVERRIDE: 'llvmpipe',
      MOZ_ENABLE_WAYLAND: '0',
    },
  };
}
