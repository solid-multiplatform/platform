# Targets

A target is a name the CLI and the SDK both know: `web`, `tizen`, `webos`, `vizio`, `ps4`, `roku`, `android`, `android-tv`, `ios`, `apple-tv`, `desktop`.

Each page below says what the target is built from, how it is tested, and what is still in progress. The per-feature status is in the [feature matrix](/features.md), which is generated from `docs/features.json`.

- [Web](/targets/web.md): `web`
- [Browser TVs](/targets/browser-tv.md): `tizen`, `webos`, `vizio`
- [PlayStation 4](/targets/ps4.md): `ps4`
- [Roku](/targets/roku.md): `roku`
- [Android and Android TV](/targets/android.md): `android`, `android-tv`
- [iOS and tvOS](/targets/apple.md): `ios`, `apple-tv`
- [Desktop](/targets/desktop.md): `desktop`

## The words used here

- **Tested**: an automated test in this repository exercises the feature on that target, and a blocking pull-request CI job runs it; the page names the test and the CI job. `pnpm docs:check` fails a `tested` cell whose test no such job runs.
- **Device**: a recorded run on a physical device, an emulator or a simulator verified the feature outside CI. The matrix cell cites a redacted record of the run under [`docs/evidence/`](/evidence/README.md).
- **Preview**: the code is on `main`, but no automated test runs it on that target.
- **In progress**: the work is in an open pull request, not on `main`.
- **Unavailable**: not implemented on that target.

## What this project cannot verify today

- Physical Apple devices. CI uses the iOS and tvOS simulators.
- Tizen, webOS and Vizio hardware. CI runs the browser TV builds in desktop Chromium.
- Desktop on Windows and macOS.
- Push notifications end to end.

A test that needs a physical device is not run by CI. The raw output of the device runs recorded by hand (Roku TV and Android emulators) is kept outside the repository; a redacted record of each run under [`docs/evidence/`](/evidence/README.md) is the evidence for `device` cells. The device procedures are described in [Performance](/performance.md) and the per-target pages.

## CI jobs

The workflow `test.yml` ("Foundation") runs on every push to `main` and every pull request:

- `lint`: Prettier, oxlint, and a syntax check of every host, CLI and video module.
- `renderer`: builds and tests `packages/renderer`.
- `unit`: the platform unit tests in jsdom on the DOM backend, the CLI variant tests, the frame-timeline parser tests, `tests/native/*.test.mjs`, and the video package tests.
- `browser`: the WebGL suite (`tests/webgl`) in headless Chromium, Firefox and WebKit (WebGL, Canvas and the Roku backend on a fake SDK), then the Canvas against WebGL pixel comparison. Firefox runs under `xvfb-run`: without an X display it creates no WebGL context.
- `showreel`: the showreel as the CLI builds it for web and Tizen, once per engine (Chromium, Firefox and WebKit): the smoke tour at every core profile with an overflow audit of every route, a keyboard and mouse walk with the ARIA mirror checked at every step, a resize from a desktop window to a phone, and the two-second idle rule.
- `projects`: `tests/cli/projects-smoke.sh`. It packs the platform, runs `init`, and builds and checks web, Tizen (modern and legacy), webOS, Vizio, PS4 and Roku. The browser builds are driven in desktop Chromium. The desktop steps (adding the host, `plugins run desktop`, `build desktop`) run only on a machine with a desktop runtime; this job builds none, so they are skipped here, and the `linux` job of `desktop-runtime.yml` runs the same script with a runtime. It then type-checks the gallery (`apps/gallery`) and builds it for the web and Tizen.
- `apple`: `tests/cli/apple-smoke.sh` for `ios` and `apple-tv` on macOS: builds the generated app, launches it in the simulator, then runs the services probe.

The workflow `android.yml` ("Android plugins") has three jobs: `android` builds the generated Android TV app and the generated phone app (one matrix entry each) and inspects each APK, and on a TV emulator runs the service probe; `android-services` runs the service probe on a phone emulator; `android-video` runs the video checks on another phone emulator. A rerun of a red Android job needs a linked issue that names the failing row ([Android](android.md), "How it is tested").

The workflow `desktop-runtime.yml` ("Desktop runtime") also runs on every push to `main` and every pull request. Its `linux` job builds the runtime and runs the desktop host suite (`packages/host-desktop/tests/run.sh`), `tests/cli/desktop-smoke.sh`, `tests/cli/projects-smoke.sh` with the runtime (so the desktop plugin runs and the desktop target builds), and the gallery's first frame. The `macos` and `windows` jobs run on a pull request only when `packages/host-desktop` or the workflow changed.

`apple-artifacts.yml` runs only when started by hand. It produces downloadable packages and is not test evidence.
