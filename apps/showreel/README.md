# Showreel

The reference app of Solid Multiplatform: a streaming app over a generated catalogue, and the framework's Labs. One source runs on every target, and each platform family gets the navigation its platform expects. It is built only by the `solid-platform` CLI and is not released.

This is the skeleton (app-u01): the shell, the routes, stable ids and the automation core. The product screens and the labs are placeholders that say which unit and which framework milestones they wait for; the Labs screen lists them.

## Build

From `apps/showreel`, after `corepack pnpm install` and `corepack pnpm build` in the repository root:

```sh
corepack pnpm build:web        # or any target: build:roku, build:android, build:desktop, ...
corepack pnpm check            # tsc --noEmit
```

Every script calls `solid-platform build <target>`; the CLI writes `targets/<target>`, which is not committed. `solid-platform explain <target> shell/Chrome` prints the file a target builds with.

## The shell

`src/shell/Shell.tsx` puts the framework `Screen` (safe area, TV design scale) around a platform family's chrome and the route outlet. The CLI picks the chrome by file name (`Chrome.<target>.tsx`, then `Chrome.<family>.tsx`, then `Chrome.tsx`):

| File                  | Targets                                    | Navigation                                                                                 |
| --------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `Chrome.tsx`          | web, android                               | Material: a navigation bar below 600 wide, a rail below 960, a rail with labels from 960   |
| `Chrome.ios.tsx`      | ios                                        | A tab bar at the bottom, 49 pt                                                             |
| `Chrome.desktop.tsx`  | desktop                                    | A WinUI navigation pane, 48 wide below 960 and 320 from 960, and the framework's title bar |
| `Chrome.tv.tsx`       | roku, android-tv, tizen, webos, vizio, ps4 | A focus-expanding rail; Back at a tab root goes to the rail, then to Home, then asks       |
| `Chrome.apple-tv.tsx` | apple-tv                                   | A tab bar at the top, 46 pt from the screen's top, that switches on focus                  |

The chrome and the outlet sit in a `Frame` (`src/shell/Frame.tsx`), a Row or Column that never scrolls. Every route renders in a `RouteScroller` (`src/shell/RouteScroller.tsx`), the one file that knows how a route scrolls. Screens place things by layout only; `tests/unit/guards.test.ts` checks that no screen uses a literal position or size, the viewport or the platform.

## Routes and ids

The route is the state (`src/routes.ts`): `/`, `/browse`, `/search`, `/library`, `/settings`, `/title/:id`, `/play/:id`, `/labs`, `/lab/:lab`. `?focus=<id>` focuses that id once the route is mounted. A tab switch returns to the path and focus the tab was left at.

Ids are stable and are what the automation addresses:

- `screen:<routeId>`: a route's root;
- `nav`, `nav.<tab>`: the chrome;
- `<routeId>.<control>`: a control on a route (`labs.heading`, `home.labs`);
- `<listId>.<itemKey>`: an item of a list;
- `lab:<labId>`: a lab's root.

## Launch parameters

Read once at start from the host's launch link (`src/automation/launch.ts`):

| Target           | Where they come from                                                             |
| ---------------- | -------------------------------------------------------------------------------- |
| web, browser TVs | the page URL: `?route=%2Fbrowse&automation=1`                                    |
| Android, iOS     | the launch link: `showreel://open?route=%2Fbrowse`                               |
| desktop          | a link among the arguments: `-- showreel://open?route=%2Fbrowse`                 |
| Roku             | the deep link: `contentId=showreel&mediaType=special&route=%2Flab%2Fdiagnostics` |

| Key          | Meaning                                                             | Default |
| ------------ | ------------------------------------------------------------------- | ------- |
| `route`      | the path to open, query included                                    | `/`     |
| `automation` | `1` installs the command channel                                    | off     |
| `tour`       | a scripted tour to run (app-u02)                                    |         |
| `probe`      | `1` runs the services probe (app-u03)                               | off     |
| `seed`       | the catalogue's seed                                                | `1`     |
| `hud`        | `1` shows the performance HUD (app-u04)                             | off     |
| `motion`     | `reduce` (read; applied once the framework can force it)            |         |
| `theme`      | `dark` (Booth) or `light` (Daylight); the system's scheme otherwise |         |
| `run`        | an id echoed on every protocol line                                 |         |
| `shotHoldMs` | how long a tour holds still for a screenshot                        | `1500`  |

## Automation

Without `automation=1`, `tour` or `probe` the app prints nothing and listens to nothing: no global, no link subscription, no frame listener (`tests/unit/idle.test.tsx`).

With `automation=1`:

- `globalThis.__showreel` has `run(command)`, `state()` and `snapshot()` (Playwright's `evaluate` on the web);
- a link with `op=` runs a command: `showreel://cmd?op=press&key=Down`, `op=go&route=%2Flabs`, `op=tap&id=labs.motion`, `op=focus&id=...`, `op=back`, `op=snapshot`, `op=state`, `op=waitIdle&ms=200`, `op=mark&name=...`. Each is answered with an `APP_RESULT` line, step `cmd:<n>`.

The app reports on the console, one line per message (`src/automation/protocol.ts`):

```
APP_EVENT  {"v":1,"run":"r1","seq":3,"type":"route","path":"/labs","id":"labs","pending":false}
APP_RESULT {"v":1,"run":"r1","seq":9,"step":"cmd:7","ok":true,"data":{...}}
APP_SHOT   {"v":1,"run":"r1","seq":10,"name":"smoke-home"}
APP_DONE   {"v":1,"run":"r1","seq":40,"tour":"smoke","ok":false,"failed":["home"]}
APP_PART   {"id":"r1.9","i":1,"n":3} <the first 800 characters of the line>
```

Lines are ASCII (other characters are escaped as `\uXXXX`). A line longer than 800 characters goes as `APP_PART` lines, which a reader joins by id in order (`readLines`).

`snapshot()` lists every node with an id: its rect in root units, the rect of its clip, whether it is focused, whether any of it can be seen, its role, label and text.

## Tests

```sh
cd ../../packages/platform && npx vitest run --project showreel
```

They mount the shell on the DOM backend in jsdom at the viewport profiles of `packages/platform/tests/verify/profiles.ts` (phones in both orientations, tablets, desktop windows from 480 to 2560 wide, TVs at 720p, 1080p and 4K), the one profile table. `overflow.test.tsx` audits every route under its target's chrome at every profile. Three cases in `chrome.test.tsx` are expected to fail until the layout track lands core-engine-v04: the shell keeps its first size when the window or the orientation changes.

## Assets

- `assets/fonts`: Roboto Regular and Bold, as MSDF atlases (`*.msdf.{json,png}`, the same files as `packages/platform/bench/public/fonts`) and as TrueType (`*.ttf`) for the native text targets. Roboto: Copyright 2011 Google Inc., Apache License 2.0 (`Roboto-Regular-LICENSE.txt`); the Bold file is from the Roboto Project, SIL Open Font License 1.1 (`Roboto-Bold-OFL.txt`).
- UI copy uses only the atlases' glyphs: printable ASCII and `’ “ ”`.
- `assets/icons/*.svg`: the navigation icons, drawn for this app, white on transparent. The PNGs the build stages are made from them:

  ```sh
  for f in assets/icons/*.svg; do
    rsvg-convert -w 96 -h 96 "$f" -o "assets/icons/png/$(basename "$f" .svg).png"
  done
  ```
