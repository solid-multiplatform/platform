# Getting started

This page takes you from an empty directory to a running web build. The `init`, install, `check`, `plugin new` and `build` steps are the ones the CLI smoke test runs in CI: `packages/platform/tests/cli/projects-smoke.sh`.

## Prerequisites

- Node 24. CI runs every job on Node 24.
- pnpm through Corepack. The version is pinned in `packageManager` (`pnpm@10.33.4`); `corepack pnpm` picks it up.
- Per target, the device toolchain: see the [target pages](/targets/README.md). The web target needs nothing else.

## Get the CLI

The CLI is `solid-platform`. It is the `bin` of `@solid-multiplatform/platform` and lives in `packages/platform/cli`.

Releases are published as package archives on GitHub Releases, and on npm when the repository has a token. Until you install from one of those, run the CLI from a checkout:

```sh
git clone https://github.com/solid-multiplatform/platform.git
cd platform
corepack pnpm install
corepack pnpm build
```

`init` refuses to run from a checkout that has not been built.

## Create an app

```sh
node packages/platform/cli/main.mjs init ../living-room --targets web,tizen,roku
cd ../living-room
corepack pnpm install
```

- The directory must not exist. Its name becomes the app name: lowercase letters, digits and hyphens, starting with a letter, at most 50 characters.
- `--targets` is a comma-separated list of `web`, `tizen`, `webos`, `vizio`, `ps4`, `roku`, `android-tv`, `android`, `apple-tv`, `ios`, `desktop`. The default is `web`. A `desktop` app additionally needs its host and runtime: run `solid-platform add desktop <release.tgz>` (or `add desktop none` for the runtime only) and then `corepack pnpm install`.
- `init` packs the platform and renderer packages into the app's `vendor/` directory and depends on them by file path. The app builds without a registry. From a source checkout it packs both packages again on every run, so a new app always has the checkout's current renderer.

Inside the app, the CLI is the `platform` script. `build`, `dev` and `check` have their own scripts:

```sh
corepack pnpm platform --help
corepack pnpm check
corepack pnpm build web
corepack pnpm dev web
```

## The app

The whole starter is `src/app.tsx`: one component, default-exported.

```tsx
import {
  Button,
  List,
  Screen,
  Text,
  createSignal,
  usePlugins,
} from '@solid-multiplatform/platform/app';

export default function App() {
  const plugins = usePlugins<{ run(): Promise<string> }>();
  const [message, setMessage] = createSignal('living-room');
  const [count, setCount] = createSignal(0);
  const run = (name: string) =>
    void plugins[name]!.run().then(setMessage, (error) =>
      setMessage(String(error)),
    );
  return (
    <Screen>
      <Text size="title">{message()}</Text>
      <Button onPress={() => setCount(count() + 1)}>
        {`Pressed ${count()} times`}
      </Button>
      <List each={Object.keys(plugins)} onSelect={run}>
        {(name) => <Button>{name}</Button>}
      </List>
    </Screen>
  );
}
```

- `Screen` fills the viewport, keeps its children inside the safe area and the focused one above the software keyboard, and stacks them. No coordinates and no viewport arithmetic: the same file runs on a TV, in a browser window and on a phone.
- `Button` is as wide as its label. A remote's OK key, Enter, a mouse click and a tap all call `onPress`, and a screen reader sees a button with that label.
- `List` moves focus through its items with the arrow keys and reports the one that was activated.
- `usePlugins` gives the plugins of the target being built. Nothing is passed into `App`.
- `TextField` is a labelled field: press Enter (OK on a remote) or tap it and the host's keyboard takes over. `SearchField` is the same with a search keyboard. No `Controls` wrapper and no coordinates.

There is no `mount` function. The CLI generates each target's entry in `targets/<target>/work`, and that entry starts the component on the target's host with the fonts, design size and theme from `solid-platform.config.json`. Roku is no exception: its entry calls `startApp(rokuHost(...), App, options)` and adds the remote's media keys to the key map. [The app API](/app-api.md) lists every component, hook and setting.

## Project layout

```text
living-room/
  solid-platform.config.json  name, targets, and the app's fonts, design size and theme
  package.json                scripts: platform, check, build, dev
  tsconfig.json               jsxImportSource: @solid-multiplatform/platform
  src/
    app.tsx                   the app: a default-exported component
  assets/fonts/               Lato: the MSDF atlas every WebGL build loads, and the .ttf a Canvas 2D build loads
  plugins/                    created by "plugin new"
  vendor/                     the packed platform and renderer archives (init)
  targets/
    web/                      package.json, public/
    <target>/work/            generated on every build; do not edit
```

You write code in `src/` and `plugins/`. Each `targets/<target>` directory is a small project of its own with its own install. The CLI regenerates `targets/<target>/work` on every build and refuses to delete a `work` directory it did not create. For `web` and the browser TVs that includes the Vite config and the page (`work/vite.config.mjs`, `work/index.html`); a `vite.config.mjs` or `index.html` an older `init` left in `targets/<target>` is not read, and the build prints one line saying so.

### Target variants

One adaptive screen is the default. When a target needs its own layout, add a file with a suffix next to the shared one, such as `app.tv.tsx` beside `app.tsx`, or `screens/Home.mobile.tsx` beside `screens/Home.tsx`, and import the module as usual (`./screens/Home`). Before a build, the CLI copies `src/` into the target's `work/src` and picks one file per module by suffix:

- the exact target first (`Home.roku.tsx`),
- then its family: `tv` for `roku`, `apple-tv`, `android-tv`, `tizen`, `webos`, `vizio` and `ps4`; `mobile` for `android` and `ios`; `desktop` for a desktop build,
- then the file without a suffix.

`web` has no family: it takes `Home.web.tsx` or the file without a suffix. Ask the CLI which file a target gets:

```sh
corepack pnpm platform explain roku app
```

`corepack pnpm check` type-checks the selected sources of every configured target. `corepack pnpm check roku` checks one.

## Build a target

Run `corepack pnpm build <target>` from the app directory. The target must be listed in `solid-platform.config.json`. A listed target without a project in `targets/<target>` gets one on its first build, which prints one line saying so.

- `web` runs `vite build --config work/vite.config.mjs` in `targets/web`. Output: `targets/web/dist`.
- `tizen`, `webos`, `vizio` and `ps4` run the same Vite build. Output: the app directory `targets/<target>/dist`. Vizio's is the web assets it serves. The bundle parses on Chromium 85 (2022 TVs) unless `tizen.minVersion` or `webos.minVersion` names an older TV, and WebGL draws it unless `--backend canvas` picks Canvas 2D; see [Browser TVs](/targets/browser-tv.md#what-it-is-built-from).
- `corepack pnpm platform package tizen` and `package webos` build, then package. Tizen gets a `config.xml`; when `signing.tizen.profile` (or `TIZEN_SECURITY_PROFILE`) names a signing profile, the Tizen CLI produces a signed WGT. webOS gets an `appinfo.json` and `ares-package` writes an IPK to `dist-package`. The manifests take `id`, `displayName`, `version`, `icons` and the `tizen` and `webos` settings from `solid-platform.config.json`; see [Browser TVs](/targets/browser-tv.md#what-the-manifests-declare).
- `build <tizen|webos|vizio|ps4> --legacy` (and `package <tizen|webos> --legacy`) builds Canvas 2D for Chromium 38, the oldest webOS engine, into `dist-legacy`. `--legacy` and `--backend` are rejected for every other target.
- `roku` runs the Roku SDK build and zips it. Output: `targets/roku/dist-roku/solid-multiplatform.zip`. It needs `python3`. The manifest takes `version`, `icons` and `splash` from `solid-platform.config.json` (Roku needs exact image sizes), and `corepack pnpm platform package roku` signs the build on the configured Roku; see [Roku](/targets/roku.md#build).
- `android` and `android-tv` run `ns build android`. They need JDK 21 and the Android SDK.
- `ios` and `apple-tv` run `ns build ios` or `ns build tvos` for the simulator. They need macOS and Xcode.
- `desktop` builds `targets/desktop/work/bundle/app.hbc` with the desktop host's CLI, then runs it in the native Hermes runtime. Install the host first with `solid-platform add desktop`; see [Desktop](/targets/desktop.md).

Run `corepack pnpm dev android --device emulator-5554` or `corepack pnpm dev ios --device <simulator-udid>` from the app directory. The CLI stages the selected platform and family variants, starts NativeScript on that device, and reloads the app when files in `src/` change. Stop the session with Ctrl-C. Restart it after changing plugins or the project configuration. The web target serves through Vite and desktop builds and opens its runtime. `dev` runs on `web`, `desktop`, `android` and `ios`; for any other target it exits with code 2 and names these.

Only one build or dev session per target runs at a time. It holds `targets/<target>/.solid-build.lock`, which records its process id. Ctrl-C stops it, removes the lock and exits with code 130. A lock whose process is no longer running (a killed or crashed build) is removed by the next build, which prints one line saying so. A lock whose process is still running stops the next build with its process id.

## Add a target

```sh
corepack pnpm platform add target webos
```

`add target` lists the target in `solid-platform.config.json` and creates `targets/<target>`, the same project `init` writes for it, with the framework packages the app depends on. A config written as a module (`solid-platform.config.mjs` or `.js`) is not edited: the command prints the `targets` value to put in it, and once it is there, the next `add target` or build of that target creates the project. A target that is already listed and has a project is left as it is.

## An app in a source checkout

An app does not have to come from `init`. One that depends on a checkout's packages builds the same way:

```json
{
  "dependencies": {
    "@solid-multiplatform/platform": "link:../platform/packages/platform",
    "@solid-multiplatform/renderer": "link:../platform/packages/renderer",
    "solid-js": "1.9.17"
  }
}
```

`link:` and `workspace:*` (an app inside the repository's pnpm workspace; install the workspace first) both work. The app needs `src/app.tsx`, `solid-platform.config.json` and, for text, the fonts in `assets/fonts`; the first build of each target creates its project. A target's project installs each of these packages from its directory as pnpm installs a `file:` directory: a copy of the packed files. Every build removes the copies and installs them again, with their dependencies resolved again, so the next build picks up a rebuilt package; a running `dev` session does not. The app's `@solid-multiplatform/video`, `solid-js` and `@solidjs/router` versions are the targets' too. `packages/platform/tests/cli/workspace-smoke.sh` builds such an app for web and Roku, and for Android TV where the SDK is installed.

## Run the web target

```sh
corepack pnpm dev web
```

This runs the Vite dev server in `targets/web`. `corepack pnpm dev web --host` serves it to the network too, so a phone or a TV on the same network can open it at one of the addresses Vite prints. For a production build, run `corepack pnpm platform run web`: it builds and serves `targets/web/dist` on localhost. The page draws into the element with id `app`.

## Commands per target

Run `corepack pnpm platform <command> <target>` from the app directory. A command a target does not have exits with code 2 and names the targets that have it. `corepack pnpm platform doctor <target>` checks the tools a target needs and says how to install what is missing.

| Target                  | build                | dev             | run                                    | devices                         | logs                    | screenshot             | package                       |
| ----------------------- | -------------------- | --------------- | -------------------------------------- | ------------------------------- | ----------------------- | ---------------------- | ----------------------------- |
| `web`                   | Vite                 | Vite dev server | serves the build                       |                                 |                         |                        |                               |
| `tizen`                 | Vite                 |                 | package, `tizen install`, `tizen run`  | `sdb devices`                   | the TV's web inspector  | the TV's web inspector | `config.xml`, a signed `.wgt` |
| `webos`                 | Vite                 |                 | package, `ares-install`, `ares-launch` | `ares-setup-device`             | the TV's web inspector  | the TV's web inspector | `appinfo.json`, an `.ipk`     |
| `vizio`, `ps4`          | Vite                 |                 | serves the build                       |                                 |                         |                        |                               |
| `roku`                  | Roku SDK, zip        |                 | sideload and launch                    | the configured Roku             | the developer console   | the Roku's screenshot  | signed on the Roku            |
| `android`, `android-tv` | NativeScript         | `android`       | `adb install`, start                   | adb devices and emulators, AVDs | `adb logcat` of the app | `adb screencap`        | a signed release APK          |
| `ios`, `apple-tv`       | NativeScript (macOS) | `ios`           | in a simulator                         | simulators                      |                         |                        |                               |
| `desktop`               | Hermes bytecode      | build and open  | opens the app                          |                                 |                         |                        | an archive                    |

- `run` builds first; `--no-build` uses the last build. `--device <id>` picks a device from `devices`, and is required when more than one is connected. A browser target's `run` takes `--backend` and `--legacy` as `build` does.
- `run web`, `run vizio` and `run ps4` serve the build on localhost (`--port <n>` picks the port). `--host` serves it on every network of this computer and prints a URL for each address, for a TV, a PS4 or a phone on the same network to open; `--host=<address>` serves on one address. The server does nothing between requests.
- `run tizen` and `run webos` package the app, then install and launch it with the vendor's CLI. Tizen needs Tizen Studio (`sdb` and `tizen` on `PATH`, or `TIZEN_STUDIO_HOME`) and a certificate profile in `signing.tizen.profile`; webOS uses LG's CLI, which the first build installs in `targets/webos`. `logs` and `screenshot` read the app through the TV's web inspector. Setting up a TV: [Browser TVs](/targets/browser-tv.md#run-on-a-tv).
- `logs` streams until Ctrl-C, or for `--timeout <seconds>`. `screenshot <target> <file>` writes a PNG.

## Add a plugin

A plugin is app-owned native code behind a named command, one implementation per target.

```sh
corepack pnpm platform plugin new greeting
```

This creates `plugins/greeting` with an implementation for each configured target. Use `--targets` to limit the list, and `--android-kind kotlin|sidecar|service|jni` to choose the Android flavour. The app reads the plugins of the target being built with `usePlugins()`, or one of them with `usePlugin('greeting')`; the starter shows a button for each.

## Next

- [The app API](/app-api.md): components, hooks, services and settings on one page.
- [Architecture](/architecture.md): how the pieces fit.
- [Layout](/flow/layout.md) and [Styling](/essentials/styling.md): writing UI.
- [Services](/services.md): calling device features.
- [Feature matrix](/features.md): what is tested on which target.

## Phone app icon and splash

`icons` and `splash` in `solid-platform.config.json` can name one PNG file or
map `android`, `ios`, and `default` to different files. File paths are relative
to the project root. If the map only has dimensions such as `1024` or
`1024x1024`, the phone build uses the largest entry. The iOS icon must be a
1024 by 1024 PNG. [Apple app icons](https://developer.apple.com/documentation/xcode/configuring-your-app-icon)

```json
{
  "icons": { "default": "art/icon.png" },
  "splash": {
    "android": "art/android-launch.png",
    "ios": "art/iphone-launch.png"
  }
}
```

`solid-platform build` packages these images from staged copies of
`App_Resources`. Your authored launcher and launch-screen resources stay in
place. Changing the path replaces the staged artwork on the next build.
Removing either setting returns that part of the native package to your
authored resources. The Android system controls the splash icon mask on
Android 12 and later. [Android splash screens](https://developer.android.com/develop/ui/views/launch/splash-screen)
