# Web

Target name: `web`.

## What it is built from

- Backend: WebGL (`@solid-multiplatform/renderer`), drawing on a canvas inside a page element.
- Host: `webHost` from `@solid-multiplatform/platform/host/web`. It supplies DOM key events, pointer and touch input, native text fields, the browser viewport, the browser service providers and router history over `window.history` and `location.hash`.
- CLI target: a Vite project in `targets/web`. The generated `work/main.ts` installs the services, binds the viewport and pointer input, registers the service worker in production builds and starts the app through `startApp(webHost(...))`.

## Build and run

```sh
corepack pnpm dev web                  # Vite dev server; --host serves it to the network
corepack pnpm build web                # targets/web/dist
corepack pnpm platform run web --host  # build, then serve dist to the network
```

The build needs the define `SOLIDTV_DOM_RENDERING: false` and Solid in universal mode with `moduleName: '@solid-multiplatform/platform'`. The Vite config each build writes, `targets/web/work/vite.config.mjs`, sets both. `SOLIDTV_DOM_RENDERING` is a legacy name and will be renamed before 1.0.

## How it is tested

- `unit` job: the platform test suite runs on the DOM backend in jsdom. This covers `ElementNode`, flex layout, focus, the primitives and the SDK functions with fake ports. It is not evidence for the WebGL backend.
- `browser` job: `packages/platform/tests/webgl/*.test.tsx` run in headless Chromium on real WebGL and Canvas: the scene conformance cases, the shared app fixture, borders, flex with text, resize. `tests/visual/run.mjs` then compares Canvas and WebGL pixels.
- `showreel` job: `apps/showreel/tests/web.e2e.mjs` drives the showreel as the CLI builds it. The smoke tour audits every route for overflow with real MSDF text at the phone, landscape phone, tablet and desktop profiles; a real keyboard and mouse walk the Input lab with the ARIA mirror checked at every step (focus ring, cursor, context menu, wheel, selection and copy); the window is resized from 1280x720 to 390x844 without a reload; `?probe=1` answers; and the scene must request no frame for two seconds once settled.
- `projects` job: `tests/cli/projects-smoke.sh` creates an app with `init`, builds `web`, serves `targets/web/dist` and drives it in Chromium with `tests/cli/browser-smoke.mjs`, including a real pointer and the ARIA button.
- `tests/host/start-app.test.tsx` runs `startApp` on the DOM host, including service install and teardown.

Chromium is the only browser engine in CI.

## Services

The web host installs the browser providers listed in [Services](/services.md). A service the browser does not have reports `unavailable`.

## Not verified

- Firefox and WebKit: the showreel runs in both (`showreel` job), but the generated app is only driven in Chromium.
- Services that need a person or a permission prompt are reported `unverified` by the services probe (`?probe=1`, the showreel's Services lab) and stay `preview` in the feature matrix. The `showreel` job checks only that the probe answers for every installed service and that none failed; its checks are of shape, not behaviour, so it is no evidence for the web cells.
