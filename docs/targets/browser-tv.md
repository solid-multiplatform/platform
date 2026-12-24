# Browser TVs

Target names: `tizen` (Samsung), `webos` (LG), `vizio`.

These TVs run a browser engine, so they use the web backends and the web service providers with a TV-specific viewport and remote input. The phone's services (`haptics`, `orientation`, `systemBars`) are not installed and report `unavailable`. `keepAwake` is installed only where the engine has the Screen Wake Lock API or, on Tizen, where the app loads Samsung's `$WEBAPIS/webapis/webapis.js` (it then turns the TV's screen saver off); elsewhere it reports `unavailable` ([services](../services.md)).

## What it is built from

- Backend: WebGL by default. `build <target> --legacy` builds a Canvas 2D variant for old engines: it resolves the `canvas` package condition, calls `useCanvas()` from `@solid-multiplatform/platform/browser-tv/canvas` and compiles for Chrome 38 and later with `@vitejs/plugin-legacy`.
- Host: the browser host with the TV's `target` (`webHost({ target: 'tizen' })`). The capability defaults differ per TV: `tizen` and `vizio` declare a remote only; `webos` declares a remote and a pointer. Router history comes from the host over `window.history`.
- CLI target: a Vite project in `targets/<target>`. The generated `work/main.ts` binds the TV viewport (`bindTVViewport`) and remote input (`bindBrowserTV`) from `@solid-multiplatform/platform/browser-tv/input`. The scene is a 1920×1080 logical stage, scaled to fit the display and centred.

## Build and package

```sh
corepack pnpm build tizen                       # the app directory: targets/tizen/dist
corepack pnpm build tizen --legacy              # targets/tizen/dist-legacy
corepack pnpm platform package tizen            # build, then config.xml and the .wgt
corepack pnpm platform package webos --legacy   # build, then appinfo.json and the .ipk
```

`build` makes the app directory only. `package` builds it, writes the vendor's manifest into it and runs the vendor's packaging tool:

- Tizen: `config.xml`. When `signing.tizen.profile` (or the environment variable `TIZEN_SECURITY_PROFILE`) names a signing profile, `tizen package -t wgt` makes the signed `.wgt` in the same directory. Without one you get the unsigned app directory.
- webOS: `appinfo.json`, then `ares-package --no-minify` (Vite has minified the bundle already). The `.ipk` lands in `dist-package` (or `dist-legacy-package`).
- Vizio: the output is the web assets in `dist`. There is no packaging step.

`dev` is not available for these targets. Package, then install with the vendor's tools.

### What the manifests declare

The manifests come from `solid-platform.config.json`:

| Setting                                                                               | Tizen `config.xml`                                                                                                       | webOS `appinfo.json`    |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------- |
| `id`                                                                                  | the widget id `http://<id>/`, and the package id: ten letters and digits derived from `id`                               | `id`                    |
| `name`                                                                                | the application id `<package id>.<name without hyphens>`                                                                 |                         |
| `displayName` (default `name`)                                                        | `<name>`                                                                                                                 | `title`                 |
| `version` (a prerelease suffix is dropped)                                            | `version`, at most `255.255.65535`                                                                                       | `version`               |
| `icons` (the `tizen` or `webos` entry, else `default`, else the largest `NxN`; a PNG) | `icon.png` in the build                                                                                                  | `icon.png` in the build |
| `tizen.packageId`                                                                     | replaces the derived package id                                                                                          |                         |
| `tizen.access` (default `["*"]`)                                                      | one `<access>` per origin: `*`, `https://api.example.com`, or `https://*.example.com` for the host and its subdomains    |                         |
| `tizen.privileges`                                                                    | added to `http://tizen.org/privilege/internet` and `http://tizen.org/privilege/tv.inputdevice`, which every app declares |                         |
| `webos.vendor` (default `Application developer`)                                      |                                                                                                                          | `vendor`                |

Every webOS app also gets `disableBackHistoryAPI: true`, so Back reaches the app as key 461 and the framework decides what it does (an open modal's `onBack`, then the screen history, then exit), and `resolution: "1920x1080"`, the stage size. A Tizen app without the internet privilege and an `<access>` origin loads nothing from the network. When `webos` is a target, `id` may hold only lowercase letters, digits, `-` and `.`, and must not be under LG's reserved `com.palm`, `com.palmdts`, `com.webos` or `com.lge` ([LG appinfo.json](https://webostv.developer.lge.com/develop/references/appinfo-json)); the config check fails otherwise.

The package id used to be derived from the app name. It now comes from `id`, so renaming the app keeps it, but a TV treats a package built before this change as a different app: uninstall the old one, or set `tizen.packageId` to the id it had (the `package` attribute in its `config.xml`).

### Which TVs a build runs on

Each build parses on a minimum Chromium, and Tizen's `required_version` is the oldest Tizen whose web engine has it. `package` prints both.

| Build      | Syntax floor | Tizen `required_version` |
| ---------- | ------------ | ------------------------ |
| default    | Chromium 85  | 6.5 (2022 TVs and later) |
| `--legacy` | Chromium 38  | 3.0 (2017 TVs and later) |

The table of Tizen versions and their Chromium is `tizenEngines` in `cli/tv-package.mjs`: Tizen 3.0 runs Chromium 47, 4.0 56, 5.0 63, 5.5 69, 6.0 76 and 6.5 85. Tizen 2.3 and 2.4 (2015 and 2016 TVs) run a WebKit engine and are not supported by either build. `appinfo.json` has no minimum-version field.

## How it is tested

- `projects` job: `tests/cli/projects-smoke.sh` builds `tizen`, `tizen --legacy`, `webos` and `vizio` from a generated app and drives each build in desktop Chromium with `tests/cli/browser-smoke.mjs --tv`. That script checks the stage scaling at several display sizes and pixel ratios, a plugin command through keyboard input, and pointer clicks through four viewport sizes. It then runs `package tizen` and `package webos`: `tests/cli/tv-manifest-check.mjs` checks the written `config.xml` and the `appinfo.json` inside each extracted `.ipk` (id grammars, privileges, access origins, `required_version`, the required webOS keys and `disableBackHistoryAPI`, and that the files they name exist), and the modern `.ipk`'s app directory is driven in Chromium like the build. No Tizen signing profile exists in CI, so `tizen package` itself does not run.
- `browser` job: the WebGL and Canvas backends themselves, in Chromium, Firefox and WebKit (see [Web](/targets/web.md)). The Vitest config's projects `chromium`, `firefox` and `webkit` run the same `tests/webgl` suite in each engine; Chromium alone is launched on SwiftShader because its headless build has no GPU; Firefox runs under `xvfb-run`, since it creates no WebGL context without an X display.
- `showcase (chromium|firefox|webkit)` job: a matrix that builds the showcase once per engine and runs `apps/showcase/tests/showcase.e2e.mjs dist/web web <engine>` in each. It walks the app with a real keyboard and mouse, checks the ARIA mirror at every step, probes every installed service, and requires the two-second idle rule on home and each of the twelve screens. The engine differences the walk records are browser policy, not the framework: Chromium grants the clipboard through the test context, while unattended Firefox and WebKit refuse a clipboard write and a wake lock.
- Device procedure: `node apps/showcase/tests/showcase.e2e.mjs dist/tizen tizen <engine>` runs a browser-TV bundle's probe mode and the two-second idle check in a desktop engine. It is not part of CI for the TV targets. Run on 2026-11-19 against a Tizen bundle in Chromium, Firefox and WebKit: every probe and the idle check passed in all three, with only the engine-policy differences recorded above. This is a desktop browser running the TV bundle, not television evidence.

## Which engine stands for which screen

The TV vendors' runtimes are all Chromium-derived, so Tizen, webOS and Vizio stay on the Chromium runs. The other two engines are insurance against a Chromium-only API or behavior reaching the framework:

| Engine   | Backs                                                                                                                                  |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Chromium | Tizen, webOS and Vizio (their web engines are Chromium-based), plus desktop Chrome/Edge                                                |
| WebKit   | Safari on iPad and Mac; TV browsers embedding WebKit; it is the closest engine to the TVs' shared Chromium that is not Chromium itself |
| Firefox  | Firefox-based TV and set-top browsers, and a second independent implementation of the same web APIs                                    |

None of this is television hardware: it runs the same bundles in a desktop browser. WebKit is the engine most likely to expose a missing API, and Firefox the second.

What this does not cover:

- No test runs on Tizen, webOS or Vizio hardware, or in a vendor emulator. Remote key codes, the signed Tizen package, old-engine behaviour, the network access the Tizen manifest grants and Back with `disableBackHistoryAPI` on a real TV are unverified by this project. The generated builds run in desktop browsers, which is why the feature matrix keeps their scene, input and service cells `preview`.

## Launch links

On Tizen the links service reads the app-control URI, or the Smart Hub preview PAYLOAD, at launch and on an appcontrol event. On webOS it reads launchParams and the details of webOSLaunch and webOSRelaunch. A string URL or an object with a url field passes through. Other parameter objects become a target URI such as `webos://deeplink?episode=12`. The web location remains available when the app starts without vendor parameters. [Samsung Smart Hub preview](https://developer.samsung.com/smarttv/develop/guides/smart-hub-preview/implementing-public-preview.html) and [LG app lifecycle](https://webostv.developer.lge.com/develop/guides/app-lifecycle-management).

The Linux projects check runs the Tizen legacy assets and the extracted webOS legacy IPK in Chromium 38.0.2125.0 under Xvfb. It checks for painted Canvas 2D pixels and activates a rendered plugin button. Vendor launch parameters are covered separately with simulated events.
