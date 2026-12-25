# Showreel

The reference app of Solid Multiplatform: a streaming app over a generated catalogue, and the framework's Labs. One source runs on every target, and each platform family gets the navigation its platform expects. It is built only by the `solid-platform` CLI and is not released.

So far it has the shell, the routes, stable ids and the automation core (app-u01), and the generated catalogue, the committed media, the smoke tour and the Diagnostics lab (app-u02). The product screens and the other labs are placeholders that say which unit and which framework milestones they wait for; the Labs screen lists them.

## Build

From `apps/showreel`, after `corepack pnpm install` and `corepack pnpm build` in the repository root:

```sh
corepack pnpm build:web        # or any target: build:roku, build:android, build:desktop, ...
corepack pnpm check            # tsc --noEmit
corepack pnpm exec solid-platform check ios   # the sources a target selects, type-checked
```

Every script calls `solid-platform build <target>`; the CLI writes `targets/<target>`, which is not committed. `solid-platform explain <target> shell/Chrome` prints the file a target builds with.

The CLI stages the app's own assets into each target: the fonts of `app.fonts`, the icons, and `assets/media` (see below). What each build leaves:

| Target                        | Output                                                                                                            |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| web, tizen, webos, vizio, ps4 | `targets/<target>/dist`, with `media/` beside the bundle                                                          |
| roku                          | `targets/roku/dist-roku/solid-multiplatform.zip` (under 4 MiB; media at `pkg:/media`, Roboto from `assets/fonts`) |
| android, android-tv           | the debug APK under `targets/<target>/platforms/android/app/build/outputs/apk`, media at `file:///app/media`      |
| desktop                       | `targets/desktop/work/bundle` (`app.hbc` with `fonts/`, `icons/`, `media/`)                                       |
| ios, apple-tv                 | built on macOS only; `solid-platform check ios` and `check apple-tv` run anywhere                                 |

The first desktop build compiles the desktop runtime, which needs a Hermes checkout and build: `HERMES_SRC` and `HERMES_BUILD` (see `packages/host-desktop`).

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
| `tour`       | a scripted tour to run: `smoke`, `probe` or `input`                 |         |
| `probe`      | `1` runs the services probe once and reports it                     | off     |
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
- a link with `op=` runs a command: `showreel://cmd?op=press&key=Down`, `op=go&route=%2Flabs`, `op=tap&id=labs.motion`, `op=focus&id=...`, `op=back`, `op=snapshot`, `op=state`, `op=waitIdle&ms=200` (the current route is mounted, no image is on its way, and no frame for that long), `op=mark&name=...`, `op=audit` (the framework's overflow audit of the scene as it is: the findings, one line each, and how many texts were never measured; `state()` keeps the last one), `op=probe` (the services probe). Each is answered with an `APP_RESULT` line, step `cmd:<n>`.

The app reports on the console, one line per message (`src/automation/protocol.ts`): the browser console, the desktop runtime's stdout, logcat (tag `JS`) on Android, the device log on iOS and the debug console (port 8085) on Roku. Production builds strip `console.*` calls on the NativeScript targets and Roku; the protocol writes through `globalThis.console`, which they keep (`tests/unit/protocol.test.ts` holds that through Terser):

```
APP_EVENT  {"v":1,"run":"r1","seq":3,"type":"route","path":"/labs","id":"labs","pending":false}
APP_RESULT {"v":1,"run":"r1","seq":9,"step":"cmd:7","ok":true,"data":{...}}
APP_SHOT   {"v":1,"run":"r1","seq":10,"name":"smoke-home"}
APP_DONE   {"v":1,"run":"r1","seq":40,"tour":"smoke","ok":true,"failed":[],"pending":["smoke/home"]}
APP_PART   {"id":"r1.9","i":1,"n":3} <the first 800 characters of the line>
```

Lines are ASCII (other characters are escaped as `\uXXXX`). A line longer than 800 characters goes as `APP_PART` lines, which a reader joins by id in order (`readLines`).

`snapshot()` lists every node with an id: its rect in root units, the rect of its clip, whether it is focused, whether any of it can be seen, its role, label and text.

## Tours

`tour=<name>` runs a scripted tour once the first screen is still (`src/automation/tour.ts`; the tours are in `src/automation/tours`). A tour is a list of cases, each a list of steps: `go`, `press`, `tap`, `waitIdle`, `snapshot`, `audit`, `probe`, `mark` (an `APP_SHOT`, then a hold of `shotHoldMs` for a screenshot) and `expect` (the route, the focus, that the focus can be seen, that an id can be seen, the text an id shows, that the last audit found nothing and left no text unmeasured). Every step is answered with an `APP_RESULT` line named `<tour>/<case>/<step>`, and the tour ends with `APP_DONE`: `failed` lists the cases with a failed step, and `pending` the cases that passed on a route still marked pending (a placeholder screen), which is not a failure. `ok` is true when nothing failed.

- `smoke` visits every route at its sample path, then every other built lab: it waits for the scene to be still, takes a snapshot, expects the route and a visible focus, audits the scene for overflow (no finding, no unmeasured text), and marks a shot `smoke-<route>`.
- `probe` opens the Services lab, runs every unattended service probe and audits the lab with its rows filled in.
- `input` walks the Input lab with the keys every target has: the controls, the context menu, the virtual list.

```sh
# web: open the build with
?automation=1&tour=smoke&run=ci
# desktop, under Xvfb on Linux:
xvfb-run -a packages/host-desktop/native/target/release/solid-desktop \
  apps/showreel/targets/desktop/work/bundle/app.hbc 'showreel://open?tour=smoke&automation=1&run=ci'
```

## Data and media

- `src/data/catalog.ts`: the catalogue, generated from a seed (`seed=`, 1 by default): 2,400 titles, 240 people, rails, pages, search. Every title is a pure function of its seed and index, so tests pin titles by id. The service answers like a network one (pages, a rail that fails once, abort), with no network.
- `src/data/words.ts`: the words titles and people are made of, ASCII only.
- `src/data/art.ts`: the art pool (posters, backdrops, logos, avatars, rank numerals, the wordmark), each picture's palette and motif, and `artUrl(id, displayWidth, { base, density })`, which picks the smallest staged width that covers the picture at the screen's density. `useArt()` (`src/data/useArt.ts`) gives the base and density of the running target.
- `assets/media`: the pictures of the pool at every width, `art.json`, and an 8 s test clip, generated by `tools/generate-media.mjs` and committed; the CLI copies the folder to every target and the app reads the base with `useMediaBase()`. How it is made and checked: `assets/media/README.md`.

## Labs

`/labs` lists the labs; `/lab/<id>` opens one. Built so far:

- `diagnostics`: what the build runs on (version, target, inputs, width class, viewport, framebuffer, design space, safe area, reduced motion, renderer effects, fonts, installed services), and one poster at each staged width loaded from the media base, each labelled `loaded` or `failed` from the image's own events (`diagnostics.art.<width>`). "Load again" mounts the posters afresh.
- `services`: one row for every service the packages declare (`src/labs/services/table.ts`, a `Record<ServiceName, ...>`), with its live state on this target. The button at the top runs every probe that needs no person, as `probe=1` does; a row runs its own, prompts included. An unattended probe that is not answered in 10 s reads `failed`, so the report always arrives. The probe says a service answers, not that it behaves.
- `input`: controls that hover, a context menu (right-click or Enter), a virtual list of 200 rows for the wheel, a paragraph a drag selects and Control+C copies, and status lines for the focus ring and the last action.

## Tests

```sh
cd ../../packages/platform && npx vitest run --project showreel
# after `solid-platform build web` and `build tizen`, from the repository root:
node apps/showreel/tests/web.e2e.mjs chromium      # or firefox, webkit
```

The unit tests mount every entry of `tests/routes.corpus.tsx` (each route's sample, every lab, the scrolled ends, the context menu, the probed services) at every profile of `packages/platform/tests/verify/profiles.ts` and audit it for overflow. A new route state belongs in that corpus.

`web.e2e.mjs` runs on real WebGL. The smoke tour (`?automation=1&tour=smoke&run=ci`) opens the web build at the phone, landscape, tablet and desktop core profiles and the Tizen build at the three TV ones, and fails on: an `APP_DONE` that is not ok or a failed step, an overflow finding or an unmeasured text, a page error or a "Shader type" warning, a request the server could not answer, any animation frame in the 2 s after a route settles (each `APP_SHOT`), and a Diagnostics poster that does not read `loaded`. A real keyboard and mouse then walk the Input lab with the ARIA mirror checked at every step, the window is resized from 1280x720 to 390x844 (rail to tab bar, focus kept), and `?probe=1` must answer. CI runs it per engine in the `showreel` job of `.github/workflows/test.yml`.

`data.test.ts` pins catalogue titles, art URLs at each density, and holds the committed media to its manifest; `glyphs.test.ts` fails on a character of the UI copy or the catalogue that the Roboto atlases cannot draw; `tour.test.tsx` runs the smoke tour in jsdom and reads its protocol lines.

They mount the shell on the DOM backend in jsdom at the viewport profiles of `packages/platform/tests/verify/profiles.ts` (phones in both orientations, tablets, desktop windows from 480 to 2560 wide, TVs at 720p, 1080p and 4K), the one profile table. `overflow.test.tsx` audits every route under its target's chrome at every profile. Three cases in `chrome.test.tsx` are expected to fail until the layout track lands core-engine-v04: the shell keeps its first size when the window or the orientation changes.

## Assets

- `assets/fonts`: Roboto Regular and Bold, as MSDF atlases (`*.msdf.{json,png}`, the same files as `packages/platform/bench/public/fonts`) and as TrueType (`*.ttf`) for the native text targets. Roboto: Copyright 2011 Google Inc., Apache License 2.0 (`Roboto-Regular-LICENSE.txt`); the Bold file is from the Roboto Project, SIL Open Font License 1.1 (`Roboto-Bold-OFL.txt`).
- UI copy uses only the atlases' glyphs: printable ASCII and `’ “ ”` (`tests/unit/glyphs.test.ts`).
- `assets/icons/*.svg`: the navigation icons, drawn for this app, white on transparent. The PNGs the build stages are made from them:

  ```sh
  for f in assets/icons/*.svg; do
    rsvg-convert -w 96 -h 96 "$f" -o "assets/icons/png/$(basename "$f" .svg).png"
  done
  ```
