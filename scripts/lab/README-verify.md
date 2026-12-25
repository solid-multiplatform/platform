# Verification playbook

How to prove a screen keeps its content in view, that a settled screen
schedules nothing, that a framework animation runs natively on Roku, how to
read and burn down a list of expected failures, how to compare motion with a
platform's reference trace, and what the fast lab gates check. Paths are from
the repository root.

## Assert no overflow

The overflow audit (`packages/platform/src/core/overflowAudit.ts`) reports
content a person cannot read or reach: text, pointer targets and images. A clip
that crops decoration is doing its job and is not reported. One walk over the
`ElementNode` tree applies scale and rotation about the pivot, clip margins,
scroll axes and the safe area. Its rules:

| Rule            | Reported when                                                                                                                                                                                                                                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cut-off`       | text or a pointer target leaves its clip (the viewport, narrowed by each `clipping` ancestor). Content past a scroll axis is exempt on that axis only, unless the scroller clips its own box (it moves that clip with its content).                              |
| `spill`         | content not cut off leaves the nearest panel: a non-clipping ancestor that paints an opaque color, a gradient or a border.                                                                                                                                       |
| `unsafe`        | text or a pointer target that is on screen leaves the safe area. A target that crosses the safe area edge to edge (a modal barrier, a drawer or sheet panel, a list row) is judged by the text and targets it holds. Tests only; the development audit skips it. |
| `text-overflow` | a contained text's measured lines run past its `maxWidth`, or past `maxHeight` with `contain="both"`.                                                                                                                                                            |

Findings print as one line each, with a path through the named ancestors
(`id`, then `data.testId`, then `componentName`):

```
[overflow] text "Settings" cut off by 50 right: box 150,0 200x30 at Menu/text
```

### Three entry points

1. **The vitest helper**, `packages/platform/tests/verify/overflow.ts`, for unit
   and WebGL tests:

   ```ts
   import { applyProfile, profile } from './verify/profiles.ts';
   import { expectNoOverflow } from './verify/overflow.ts';

   const restore = applyProfile(profile('phone'));
   // mount the screen and let it settle
   expectNoOverflow({ profile: profile('phone') }); // throws the findings
   restore();
   ```

   `auditScreen` returns the report instead of throwing. `runOverflowMatrix`
   mounts an entry at each profile (by default the 8 `CORE_PROFILES`) and
   returns a report per profile. `overflowKeys` turns a report into burn-down
   keys `<entry>@<scope>:<rule>:<path>`. The viewport classes are the 19 rows
   of `packages/platform/tests/verify/profiles.ts`, the only profile table.

2. **The package export** `auditOverflow(rootNode, { viewport })` from
   `@solid-multiplatform/platform`, with `formatOverflowFinding` for the
   message. Options: `safe` (insets), `tolerance` (default 1 unit) and `rules`.
   Automation hooks and built-page smokes call it; webtv-cli's
   `packages/platform/tests/cli/browser-smoke.mjs` will. A production page
   includes the audit only if it imports it.

3. **The lab's `tree --overflow`** on devices (Roku, Android, desktop). It lists
   every drawing node cut by a clip; the device gates filter it to content
   (text and focusable or clickable nodes) before gating.

### In development builds

`Config.overflowAudit` is `'warn'` in a development build: after each layout
the audit walks only the subtrees that layout touched and logs each new finding
once, by rule, path and label (`'error'` logs with `console.error`; `false`
turns it off). It skips the `unsafe` rule. It adds no timer, microtask or
listener, so an idle scene costs nothing. Production builds do not contain it;
`prod-strip` below proves that for Vite.

It sees what a layout touched: flex containers (Row, Column, `display="flex"`),
including the layout a text's measurement starts in its flex parent, and
Virtual's window shifts. A subtree of absolutely positioned views that no
layout touches is not audited in development; assert it with the helper. The
skip of nodes still animating to their layout target takes effect once
`ElementNode` keeps layout targets (layout-u01); until then the audit judges
what is drawn.

Set `data.overflowAuditIgnore = true` on a node that overflows on purpose (its
subtree is skipped) and name it in the change that adds it.

### Pitfalls

- The unit and WebGL test setups set `Config.overflowAudit = false`, because
  many fixtures overflow on purpose; tests assert overflow through the helper.
  `tests/reset.ts` clears the set of findings already warned.
- jsdom measures text as 0x0. Give a text a box with `contain="both"` and a
  `width` and `height`, and test `text-overflow` in WebGL
  (`packages/platform/tests/webgl/verify/overflow-text.test.tsx`). A report's
  `textUnmeasured` counts texts the backend could not measure.
- WebGL text breaks a first word that is wider than its line in every
  `wordBreak` mode. To make a line overflow, put the long word after another
  word with `wordBreak="overflow"`.
- The DOM test backend drops `data` and `componentName` given before the node
  renders. Name test nodes with `id`, or set those on the rendered node.
- The unit project is `isolate: false`: remove what a test left on `rootNode`.

## Prove a screen is idle

A settled scene schedules nothing: no frame, timer, interval, microtask,
message or idle callback, and no timer left armed (CLAUDE.md rule 5). The
scheduling probe, `packages/platform/tests/verify/scheduling.ts`, proves it on
every backend. It patches `requestAnimationFrame`, `setTimeout`,
`setInterval`, `queueMicrotask`, `MessagePort.prototype.postMessage` and
`requestIdleCallback` (and their cancel functions) on `globalThis`, calling
through to whatever was there before, so it chains to earlier patches such as
`packages/platform/tests/webgl/conformance-harness.ts`.

```ts
import {
  expectSceneIdle,
  installSchedulingProbe,
  settleScene,
} from './verify/scheduling.ts';

const probe = installSchedulingProbe(); // before mounting
// mount the screen, act (press a key, open the overlay)
await settleScene(); // waits out the transitions it started
await expectSceneIdle({ label: 'settings.open' }); // throws the sites
probe.uninstall(); // in afterEach
```

`expectSceneIdle` watches 3 windows of 150 ms, settling between them, and
passes when one window saw nothing (the renderer conformance's `quiet` case,
held for framework scenes): a late one-off wake passes on the next try, a loop
fails every try. A failure names each site, the repository-relative file of
the first stack frame past the probe and vitest (`node_modules/<package>` for a
library a source file did not call):

```
marquee is not idle: in each of 3 windows of 150 ms it scheduled
  packages/renderer/roku/frame-clock.ts: 1 timeout (17 ms) armed before the window, 9 timeout (17 ms)
```

`checkSceneIdle` returns the tries instead of throwing; `scheduleKeys` turns a
try's sites into burn-down keys `<entry>@<backend>:idle:<site-file>`.

The framework corpus, `packages/platform/tests/verify/corpus/framework.tsx`, is
24 scenes with an owning track each: every overlay opened through its own
props, Row, Column, Grid, VirtualRow and VirtualGrid rails of image cards,
controls, a text field, Marquee, long text, focus moved by a key, a screen
pushed with `ScreenTransition`, a `Presence` toggled, and a touch Row after a
fling. It is held idle on four backends:

| File (in `packages/platform/tests/`)      | Backend                                                     | Entries | Test time (wall with vitest and Chromium) |
| ----------------------------------------- | ----------------------------------------------------------- | ------- | ----------------------------------------- |
| `verify/scene-idle-dom.test.tsx`          | the DOM test backend in jsdom (the form a unit test copies) | 3       | about 1 s                                 |
| `webgl/verify/scene-idle-webgl.test.tsx`  | WebGL in Chromium                                           | 24      | about 10 s (13 to 15 s)                   |
| `webgl/verify/scene-idle-canvas.test.tsx` | Canvas 2D in Chromium                                       | 24      | about 10 s (13 to 15 s)                   |
| `webgl/verify/scene-idle-roku.test.tsx`   | `rokuLikeProduction()` on the in-browser SceneGraph fake    | 24      | about 10 s (12 to 15 s)                   |

```sh
cd packages/platform
npx vitest run tests/verify/scheduling.test.ts tests/verify/scene-idle-dom.test.tsx
npx vitest run --config=vitest.webgl.config.ts --project=chromium tests/webgl/verify/
```

Their failures are listed in `packages/platform/tests/verify/burndown/idle.json`
("Read and burn down a list" below).

To add a scene, see "Add a corpus entry" below: the three browser files then
run it on every backend, and the overflow matrix at every viewport class.

Pitfalls:

- Install the probe before mounting: a timer armed before it is not seen.
  Uninstall it and dispose the mount in `afterEach`; the unit project is
  `isolate: false`.
- Call `settleScene()` before the check, and again after acting. It returns
  once nothing is scheduled for 20 ms and no frame or timer is armed that is
  due before its `maxMs` (default 2 s); an interval or a later timer is left
  for the check to report.
- A self-sustaining promise chain cannot be counted, but it starves the event
  loop: the window's own sleep never returns and the test times out. Read a
  timeout in an idle test as a microtask loop.
- jsdom's `requestAnimationFrame` arms its own interval; the probe records the
  frame request and drops jsdom's interval.
- Timers, frames and idle callbacks are tracked by handle in separate maps: a
  browser numbers each from 1, so a timeout and a frame often share a number.
  An interval is armed once; each run of it while recording is reported as an
  `interval tick` from where it was armed.
- Never list a failure the test causes: a toast with a countdown is waiting to
  dismiss, not looping, so the corpus shows it with `duration={0}`.

## Prove an animation is native on Roku

A framework animation on Roku runs on SceneGraph's render thread, not on the
JavaScript clock. `rokuLikeProduction()` in
`packages/platform/tests/verify/backends.ts` builds the renderer as a Roku app
does (`new SceneGraphRenderer({}, createElement('group'),
createRokuMotionHost())`, as `packages/platform/hosts/roku/anchor.tsx` does),
over the in-browser fake of the Roku SDK. It is the one place to change when
the Roku host changes.

`expectNoJsClock(during, { maxCallbacks: 4, maxPerSite: 2 })` records what
JavaScript schedules while `during` runs an animation: at most 4 callbacks for
the whole run (the flushes that send the requests and a deadline timer) and no
site more than twice. A JS-stepped animation re-arms its timer every frame (or
ticks an interval: each tick counts, even for an interval armed before the
run) and fails, naming the site. `measureJsClock` returns the offenders instead of
throwing.

`packages/platform/tests/webgl/verify/native-motion-roku.test.tsx` makes each
move, waits 50 ms for the trigger's own flushes, then measures for 350 ms. It
also takes the time from the move to the renderer's next `idle` (the renderer
holds `idle` while a run is in flight, native or not): a gated move must keep
the scene busy for at least 100 ms, so a move that animated nothing cannot
pass. Keys are `<scenario>.<move>@roku:js-clock:<site>`.

- Gated, against `burndown/native-motion.json`: Row and Column focus scrolls
  both ways, a screen push and pop, `Presence` fades and slides in and out.
- Reported in a printed table, not gated: Modal open and close, Toast,
  SharedElementFlight, a VirtualRow shift, a focus scale and a default spring.
  The roku and motion tracks gate them once they are native. Vitest's default
  reporter hides a passing file's log; print the table (every scenario's
  callbacks, ms until idle and verdict) with
  `npx vitest run --config=vitest.webgl.config.ts --project=chromium tests/webgl/verify/native-motion-roku.test.tsx --reporter=verbose`.
- The control: a test-only scenario that writes `x` from a
  `requestAnimationFrame` loop must fail `expectNoJsClock`.

The fake models SceneGraph's `Animation` nodes and reports each native run's
`stopped` at the end of its duration, so the time until `idle` is the run's
own (about 190 ms for a Row step, 300 ms for a Column step), and the run's end
costs a flush or two inside the measured window. The test builds on scheduling, not on
the host's hooks, so it stays when the roku track replaces the host and the
frame clock. Passing it on the fake makes an animation preview, not shipped
(CLAUDE.md rule 6): record it on a device with the `device-lab` skill.

## Read and burn down a list

A burn-down list holds the failures a gate expects today, each with an owning
track and a finding id or a note:
`packages/platform/tests/verify/burndown/<kind>.json`, for the kinds
`overflow`, `traces`, `idle`, `native-motion` and `fidelity`.

```text
{
  "version": 1,
  "kind": "idle",
  "entries": [
    {"key":"marquee@roku:idle:packages/renderer/roku/frame-clock.ts","owner":"motion","finding":"primitives-14"}
  ]
}
```

Keys are `<entry>@<scope>:<rule>:<path>` and never hold measured numbers. The
check is strict both ways, within the scopes a run covered (a filtered run
judges only its own keys):

- a produced key that is not listed fails as **unexpected**: a new
  regression. Fix it; or, after reading it, accept it under the track that
  will fix it.
- a listed key the run did not produce fails as **fixed**: prune it and commit
  the shorter list.

Each failure prints the command to run. Every `expectBurnDown` call records its
run under `burndown/.runs/` (ignored by git), and the CLI reads those records,
so run the tests first:

```sh
node packages/platform/tests/verify/burndown.mjs check     # shape, owners, finding ids, order
node packages/platform/tests/verify/burndown.mjs owners    # entries per track
node packages/platform/tests/verify/burndown.mjs prune idle --write
node packages/platform/tests/verify/burndown.mjs accept idle --owner motion --finding primitives-14 --scope 'marquee@' --write
```

Without `--write`, `prune` and `accept` print what they would change. `accept`
exits 2 without an owner that is a track, or without `--finding <id>` or
`--note <text>`. A finding id matches `^[a-z-]+-v?\d+$` (`primitives-14`,
`roku-renderer-v01`).

Rules:

- Inspect each failure before listing it, and never list one the test causes.
- The owner is the track that will fix it; name each accepted key in the unit
  report.
- Prune the keys another track fixed; never add them back.
- Lists are one entry per line, sorted by key, so two tracks pruning different
  entries merge cleanly. `check` refuses any other format; `prune --write`
  rewrites a list in it.

## Add a corpus entry

The framework corpus, `packages/platform/tests/verify/corpus/framework.tsx`, is
the one list of framework screens that scene idle, the overflow matrix and the
fidelity checks walk. The primitives track adds an entry for every primitive
it adds, in the commit that adds it. An entry (`CorpusEntry` in
`corpus/index.ts`) has:

- `id`: `<primitive>.<state>` (`menu.open`, `row.images`), the entry part of
  every key;
- `owner`: the track a finding in it points at first;
- `mount(variant)`: the screen, inside `Stage` (the safe area, with its own
  focus manager). In the `long` variant every label and title is
  `longWord(tag)` (40 characters with nowhere to break), every message is
  `longMessage(tag)` (600 characters) and a menu has 50 items;
- `act()`, when the state to check needs one: open the overlay through its own
  props, press keys through the entry's `CorpusKeys` (never `document`), fling
  with a scene pointer;
- `text: true` when it draws text: the overflow matrix then also runs its
  `long` variant and text scale 2. An entry without text has no long content.

Write the entry as an app writes the screen, so that what overflows is the
framework's: content inside `Stage`, sizes taken from `area()` (the safe area)
and never larger than the room, text in the theme's type sizes
(`useTheme().typography`, so the OS text scale reaches it), a form or a list
that can be taller than the screen inside a scroller, only data-URI images
(`IMAGES`). A literal size larger than the screen is the entry's bug, not a
finding. Leave the framework's own geometry alone: a Grid that is not clipped
is a real case (scrollers have no viewport of their own yet).

Then run both runners and read what they report:

```sh
cd packages/platform
npx vitest run tests/verify/overflow-matrix tests/verify/scene-idle-dom.test.tsx
npx vitest run --config=vitest.webgl.config.ts --project=chromium tests/webgl/verify/
```

A new entry's findings fail as unexpected, each printed with its numbers. Fix
what is the entry's; accept the rest under the track whose design fixes the
cause, with its finding id (or a note and a follow-up in the report), and name
the keys in the unit report.

## The overflow matrix workflow

Every corpus entry is audited at rest at the owner's viewport classes, with
adversarial content, against `packages/platform/tests/verify/burndown/overflow.json`:

| File (in `packages/platform/tests/`)                         | Runs on                      | Profiles                                     | Scopes                                                             | Test time   |
| ------------------------------------------------------------ | ---------------------------- | -------------------------------------------- | ------------------------------------------------------------------ | ----------- |
| `verify/overflow-matrix-phone.test.tsx`                      | jsdom                        | `phone-se`, `phone`; `phone` at text scale 2 | `<entry>@phone`, `@phone-long`, `@phone-x2`, `@phone-long-x2`, ... | about 21 s  |
| `verify/overflow-matrix-phone-landscape.test.tsx`            | jsdom                        | `phone-landscape`, also at text scale 2      | `<entry>@phone-landscape[-long][-x2]`                              | about 8 s   |
| `verify/overflow-matrix-tablet-desktop.test.tsx`             | jsdom                        | `tablet`, `desktop-odd`                      | `<entry>@tablet[-long]`, `@desktop-odd[-long]`                     | about 8 s   |
| `verify/overflow-matrix-tv.test.tsx`                         | jsdom                        | `tv-720`, `tv-1080`, `tv-4k`                 | `<entry>@tv-720[-long]`, ...                                       | about 7 s   |
| `webgl/verify/overflow-text-matrix-phone.test.tsx`           | WebGL in Chromium, MSDF text | `phone`, `long` variant                      | `<entry>@webgl-phone`                                              | about 5 s   |
| `webgl/verify/overflow-text-matrix-phone-landscape.test.tsx` | WebGL in Chromium            | `phone-landscape`, `long` variant            | `<entry>@webgl-phone-landscape`                                    | about 3.5 s |
| `webgl/verify/overflow-text-matrix-tv-1080.test.tsx`         | WebGL in Chromium            | `tv-1080`, `long` variant                    | `<entry>@webgl-tv-1080`                                            | about 2.5 s |

One file per profile family, so vitest runs them in parallel. Most of the
phone file's time is `row.touch-fling`: a real fling settles in about 2.6 s,
six times. Each test is one entry: every pass applies the profile with
animations off (`animations: false`, the motion policy's `'off'`: every ui and
scroll run lands on its target at once, so the audit sees the rest state and
its keys never depend on timing; Reduced Motion would not do this, scroll runs
keep running under it), mounts, settles, acts, settles, audits with
`auditScreen({ profile })`, unmounts and puts the profile, text scale and
animations back. The keys of all the entry's passes are checked against
the list, strict both ways, within the scopes that ran
(`tests/verify/overflow-matrix.ts`). jsdom gives text a size only where layout
gives it a box; text past its box or its panel is seen in Chromium.

A key names the entry, the scope, the rule and the named ancestors. Primitives
do not name their nodes today, so `controls@phone-se:cut-off:target` covers
every target cut off in that scope; the failure prints each finding with its
label and numbers.

To burn down a key (the owning track's loop):

1. Reproduce it: run the file of its scope, or audit the one screen:

   ```ts
   import { formatOverflowFinding } from '@solid-multiplatform/platform';
   import { corpusEntry } from './verify/corpus/framework.tsx';
   import { runOverflowMatrix } from './verify/overflow.ts';
   import { profile } from './verify/profiles.ts';

   const phoneSe = profile('phone-se');
   const reports = await runOverflowMatrix(corpusEntry('controls'), [phoneSe], {
     variant: 'long',
     animations: false,
   });
   console.log(reports.get('phone-se')!.findings.map(formatOverflowFinding));
   ```

   Run it with `--reporter=verbose`: the default reporter does not print a
   passing test's console in a non-interactive shell.

2. Fix the cause in the framework: never in the corpus entry, never with
   `data.overflowAuditIgnore` to make it pass.
3. Run both runners: the keys you fixed now fail as fixed.
4. `node packages/platform/tests/verify/burndown.mjs prune overflow --write`,
   and commit the shorter list with the fix.

`accept` is only for keys a landing deliberately introduces (a new corpus
entry, a new rule), each named in that unit's report. A key that appears after
an unrelated change is a regression: fix it.

Pitfalls:

- The unit project is `isolate: false`. `runOverflowMatrix` disposes each
  mount, removes what it left at the root and restores the profile; a test
  that mounts on its own must do the same.
- The WebGL tests' renderer is a 1080p canvas that cannot resize: the WebGL
  files pass `fixedScene: true`, and the content is laid out at the profile's
  size in the canvas's top-left corner.
- A text the renderer has not laid out (a row scrolled far out of its clip)
  has no geometry: a report counts it in `textUnmeasured` and judges it only
  by its box.

## Add a reference trace

A reference trace is what a platform does with a gesture or an animation,
sampled on every frame: a model's prediction, or a recording from a device or
a simulator. An implementation trace is compared with it frame by frame. The
files are under `packages/platform/tests/verify/`:

| File                               | Holds                                                                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reference/provenance.mjs`         | the grades and the gating rule                                                                                                                     |
| `reference/uikit-scroll.mjs`       | UIScrollView: deceleration, the rubber band, the bounce, the hand-off frame, catching, the minimum fling, staleness and the axis lock              |
| `reference/springs.mjs`            | SwiftUI's springs: the damped oscillator, `Spring(duration:bounce:)`, `.spring(response:dampingFraction:)` and the presets                         |
| `reference/android-scroll.mjs`     | Android's OverScroller, EdgeEffect stretch and ViewConfiguration, in Java float arithmetic (goldens only until the scroll track's Android profile) |
| `reference/sheets.mjs`             | a sheet's detents (medium half of large), the detent a release goes to and the settle                                                              |
| `reference/navigation.mjs`         | a navigation stack's push and pop, and whether a released edge swipe pops                                                                          |
| `reference/platform-metrics.mjs`   | the platforms' numbers, each cited: least touch targets, iOS bars, tvOS safe insets and tab bar, Android TV overscan, Roku's safe zones            |
| `traces/format.mjs`                | the `smp-trace/1` format, `validateTrace` and `makeTrace`                                                                                          |
| `traces/scripts.mjs`               | twelve gesture scripts and three paging ones, with event times apart from arrival times, and the display rates (60, 90, 120 Hz, 60 Hz with drops)  |
| `traces/tolerances.mjs`            | the tolerances                                                                                                                                     |
| `traces/compare.mjs`               | `compareTraces`, the CLI and its `--self-test`                                                                                                     |
| `traces/harness.ts`                | harness A: a fake display clock that replays a script into a scroller frame by frame                                                               |
| `traces/subjects/scroll-engine.ts` | the adapter for `createScrollEngine` (the scroll track owns it)                                                                                    |
| `traces/recorder.ts`               | `recordProp`: a node prop on every renderer frame; `recordWorld`: a marker's drawn position on every frame                                         |
| `traces/touch.ts`                  | harness B: real touch through Chromium's DevTools protocol, paced in real time, and what the page received                                         |

The models, `format.mjs`, `scripts.mjs`, `tolerances.mjs` and `compare.mjs` are
plain Node ESM: a device agent runs them without vitest or a TypeScript
loader.

Every model and every component of it has a grade:

| Grade         | Source                                                                       | Fails a test |
| ------------- | ---------------------------------------------------------------------------- | ------------ |
| `primary`     | the platform's source or documentation (AOSP, Apple's SDK and documentation) | yes          |
| `decoded`     | a cited reverse engineering of the platform runtime, naming the symbol       | yes          |
| `measured`    | fitted to a committed device or simulator trace                              | yes          |
| `provisional` | plausible, awaiting a trace                                                  | no: reports  |

A comparison is gated only if every component it used is gated. What is
provisional today is listed under [Wants a trace](#wants-a-trace).

### A model or a component

1. Write it from the cited source, never from the implementation
   (`src/sdk/scroll.ts`, a renderer's solver), and never tune it to make the
   implementation pass: a model that shares the implementation's constants
   proves nothing.
2. Export `{ id, title, provenance: { grade, cite }, constants, components }`.
   Each cite names a `source`; a decoded grade's first cite names the symbol
   (`at`). `validateModel` checks the shape.
3. Give it a `referenceFor(trace, o)` that returns `{ model, valueAt(t),
rest, restAt, components, gated, events }`, with `gated` from
   `isGated(model, used)`, and register it in `MODELS` in `compare.mjs`.
4. Add goldens to `packages/platform/tests/verify/reference.test.ts`. Compute
   each with a `python3 -c` transcription of the source, not of the model
   (emulate Java `float` with `struct` for AOSP), and paste the command and
   what it printed beside the expectation. Goldens hold within 1e-6
   relative.
5. Add the model to the self-test (`validateModel` and a golden) and run it:

```sh
node packages/platform/tests/verify/traces/compare.mjs --self-test
cd packages/platform && npx vitest run tests/verify/reference.test.ts
```

### A device or simulator trace

Write it as `smp-trace/1`: samples `[t ms, value]` from the anchor event, the
unit, the script it replays and `meta` with the device model and OS but never
a serial, a UDID or an address (`validateTrace` refuses them). Commit it under
`traces/fixtures/` with its evidence record and compare:

```sh
node packages/platform/tests/verify/traces/compare.mjs --reference <device.json> --input <impl.json> [--json]
node packages/platform/tests/verify/traces/compare.mjs --model uikit-scroll --input <impl.json> [--layout content,viewport,start] [--json]
node packages/platform/tests/verify/traces/compare.mjs --models
```

Exit 0: within tolerance, or not gated (`"gated": false`, the provisional
components listed). Exit 1: a gated comparison failed. Exit 2: bad arguments
or an invalid trace. A device trace gates unless its `meta.grade` is
`provisional`; once it does, it can replace a provisional component (grade
`measured`, citing the fixture).

| Comparison        | RMS                | Rest               | Settle   |
| ----------------- | ------------------ | ------------------ | -------- |
| scroll, harness A | 1 unit             | 1 unit             | 1 frame  |
| scroll, harness B | 3 units            | 2 units            | 2 frames |
| springs           | 0.5% of the travel | 0.5% of the travel | 1 frame  |

Times are aligned on the actual trace's anchor, the reference is evaluated at
the actual sample times (a dropped frame never counts against the
implementation), and settle is counted in the actual trace's frames.

### Harness A and the renderer's springs

```sh
cd packages/platform
npx vitest run tests/verify/traces-scroll.test.ts
npx vitest run --config=vitest.webgl.config.ts --project=chromium tests/webgl/verify/spring-trace.test.tsx
```

`traces-scroll.test.ts` replays every script into the scroll engine at each
rate, with input delivered on frame boundaries and the clock at the frame's
time, and compares the drawn offset with `uikit-scroll`. The adapter's driver
steps a run as the WebGL renderer does on every touch host (the first step
advances at most one nominal frame, `stop()` leaves the content where it was
last drawn): a subject must draw what production draws, or the comparison
measures the harness. A two-axis script also runs a rail nested in the
scroller, routed by the real scene pointer (`createScenePointer`, slop and
axis lock included), and compares the rail's offset with 0; the same test
checks that a sideways flick goes to the rail, so the 0 is not vacuous.
A gated failure is a `traces` key, `<script>@<rate>:uikit-scroll:<track>`
(rates `60`, `90`, `120`, `60d`; tracks `offset`, `cross`, `rest`), owned by
scroll. `spring-trace.test.tsx` records a spring on the WebGL renderer on
every frame; its key is `spring.<case>@webgl:springs:x`, owned by motion.
Each comparison that differs, gated or not, is a test annotation with its
numbers (`--reporter=verbose` prints them).

### Harness B: real touch in Chromium

```sh
cd packages/platform
npx vitest run --config=vitest.webgl.config.ts --project=chromium tests/webgl/verify/touch-traces.test.tsx
```

`touch-traces.test.tsx` mounts a touch `Column` on the WebGL renderer with the
web host, plays a script as real touch input and records where a row is drawn
on every frame (`recordWorld`). `traces/touch.ts` turns on Chromium's touch
emulation (`Emulation.setTouchEmulationEnabled`) and sends
`Input.dispatchTouchEvent` over the page's DevTools session (`cdp()` from
`vitest/browser`), each event at its script time and stamped with it, scene
coordinates mapped through the canvas and the tester iframe. Chromium's test
pages are cross-origin isolated (`ISOLATED` in `vitest.webgl.config.ts`) for
their 5 µs clock: any other page rounds event times to 0.1 ms at random, and
the flick would then end up to 4 units away from one run to the next
(`openTouch` refuses such a page). The page's pointer events (coalesced moves
included) are logged with the frame they reached, and the model gets those
arrivals (`meta.arrivals`) and the scene's touch slop (`meta.slop`): it
answers the input the browser delivered, when it delivered it. Each script
also runs a reported comparison (`followFromDown`) that starts the drag where
the finger went down, which judges UIKit's undecoded pan hysteresis.

The scripts: a short flick, a flick held still before lifting, a pull past the
edge released and one cancelled, a tap during momentum (it stops the content
and clicks nothing) and a press held 300 ms (no pressed state before 150 ms
from when the page received the touch:
the wait is documented, its length is the framework's choice until a trace
gives UIKit's). Tolerances are harness B's. A gated failure is a `traces` key,
`<script>@cdp:uikit-scroll:offset`, owned by scroll; the tap is
`catch-150@cdp:tap:click` and the press
`press-delay@cdp:pressed:<early|never>`. Firefox and WebKit skip with the
reason: Playwright gives them no DevTools session.

### Record a device trace

Harness C, recording on a device or a simulator, is wave 2. Until then a
device trace is recorded by hand:

1. Replay a script from `traces/scripts.mjs` (or `PAGING_SCRIPTS`) on the
   device: a finger, or the simulator's touch injection, at the script's
   times. Record the content offset on every display frame (a
   `CADisplayLink` callback reading `contentOffset`; a `Choreographer` frame
   callback reading `getScrollY()`), and the touch events with their times.
2. Write `smp-trace/1` (`makeTrace`): samples `[ms from the anchor, value]`,
   `script`, `unit`, and `meta` with the device model, the OS version and the
   display rate. Never a serial, a UDID or an address: `validateTrace`
   refuses them.
3. Commit it under `traces/fixtures/` with an evidence record (what ran,
   where, when), compare it with the model it judges
   (`compare.mjs --reference <device.json> --input <model or impl trace>`),
   and if it agrees within the tolerance, raise the provisional component it
   settles to `measured`, citing the fixture.

### Wants a trace

Every provisional model, component and metric, by `model:component`. A
trace (or, for a metric, a measured screenshot) that settles one moves it to
`measured`; `reference.test.ts` fails if one is missing here.

| Id                                   | What is assumed                                                                                       |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `uikit-scroll:catch-out-of-bounds`   | a caught bounce continues the drag from where it is drawn, with no jump                               |
| `uikit-scroll:snap-curve`            | a snap flies to its slot on an exponential that lands on it                                           |
| `uikit-scroll:pan-hysteresis`        | the content keeps the touched point under the finger once the pan begins (no lag by the slop)         |
| `uikit-scroll:press-delay`           | `delaysContentTouches` holds a touch 150 ms (`pressDelayMs`) before the content sees it               |
| `uikit-scroll:page-limit`            | a paging release moves at most one page from the page the touch went down on                          |
| `uikit-scroll:page-curve`            | a page flies on the snap curve                                                                        |
| `uikit-scroll:fast-scroll`           | the repeated-flick multiplier is decoded but not modelled: a script that reaches it reports           |
| `uikit-scroll-nobounce`              | a scroller that does not bounce decelerates freely and stops at the edge                              |
| `uikit-scroll-nobounce:clamp`        | the deceleration's clamp at the edge (`_getStandardDecelerationOffset`, undecoded)                    |
| `sheets`                             | the release and the settle (the detents themselves are primary)                                       |
| `sheets:detent-choice`               | a release rests at the detent nearest its projection at UIScrollView's normal rate                    |
| `sheets:dismiss`                     | dismissal is a candidate only for a release moving down or at rest                                    |
| `sheets:settle-curve`                | the sheet settles on a critically damped 0.5 s spring carrying the release velocity                   |
| `navigation`                         | the transition's geometry, curve and commit (that an edge swipe pops is primary)                      |
| `navigation:push-geometry`           | the pushed screen enters from the trailing edge; the one under it moves 0.3 of the width (`parallax`) |
| `navigation:transition-curve`        | push and pop run on a critically damped 0.5 s spring                                                  |
| `navigation:edge-follow`             | the top screen follows the finger 1:1 during an edge swipe                                            |
| `navigation:edge-commit`             | a released edge swipe pops when its projection passes half the width (`commitProgress`)               |
| `platform-metrics:ios.navigationBar` | 44 pt                                                                                                 |
| `platform-metrics:ios.largeTitleBar` | 96 pt expanded                                                                                        |
| `platform-metrics:ios.tabBar`        | 49 pt above the home indicator                                                                        |
| `platform-metrics:ios.homeIndicator` | 34 pt bottom inset on a Face ID iPhone in portrait                                                    |

## Platform fidelity

```sh
cd packages/platform
npx vitest run tests/verify/fidelity.test.tsx
```

`fidelity.test.tsx` mounts every corpus entry in jsdom and checks what a
platform asks beyond fitting the screen, with the numbers of
`reference/platform-metrics.mjs`:

- `small-target`: at every touch profile, no pointer target is narrower or
  shorter than 44 pt (iOS) or 48 dp (Android). The audit's `small-target`
  rule runs only when it is given `minTarget` (`auditScreen({ minTarget })`).
- `title-safe`: text and pointer targets stay inside the Android TV guide's 5%
  margin at `tv-1080-android`, and tvOS's 60 by 80 pt safe insets at
  `tv-1080-apple` (published to the layout as the host does). At `tv-1080`,
  text stays inside Roku's title-safe zone (10%).
- `action-safe`: at `tv-1080`, pointer targets stay inside Roku's action-safe
  zone (5%). Roku asks only that text keep to title safe.

Its keys are `<entry>@<profile>:<small-target|title-safe|action-safe>:<path>`, checked
against `burndown/fidelity.json` (strict both ways) and burned down as the
overflow matrix's are. jsdom does not measure text: a target sized by its
label is judged at the size the layout gives it there.

## What gates.sh runs

```sh
corepack pnpm build
bash scripts/lab/gates.sh
```

`gates.sh` holds the checks that need no device, no network and no lease. CI's
`unit` job runs it after `pnpm build` on every pull request and every push to
`main` (`.github/workflows/test.yml`). It times each step: a step over 60 s
warns, a step over 120 s is stopped and fails. Add a step with
`step <name> <command>`.

| Step               | Proves                                                                                                                                                                                | Time on the lab host |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `prod-strip`       | the development overflow audit is not in a production app bundle built by Vite (rolldown)                                                                                             | about 0.4 s          |
| `burndown-check`   | every burn-down list is valid: owners are tracks, findings are ids, keys are sorted, one entry per line                                                                               | under 0.1 s          |
| `burndown-test`    | `node --test packages/platform/tests/verify/burndown.test.mjs`: the lists are strict both ways and the CLI keeps their format                                                         | about 0.1 s          |
| `traces-self-test` | `compare.mjs --self-test`: every model's provenance and goldens, every script, the trace format, each script at each rate against itself and a shifted copy, and the CLI's exit codes | under 0.1 s          |

`prod-strip` (`scripts/lab/checks/prod-strip.mjs`) builds
`packages/platform/tests/verify/fixtures/prod-app`, an app that overflows on
purpose, in production mode against the built package, as an app made by
`solid-platform init` builds. The bundle must contain the fixture's text and
none of the audit's string literals (`[overflow]`, the reporter's verbs and
hint, `overflowAuditIgnore`). It refuses to run against a build older than the
sources it checks, and fails if a marker is no longer in the audit's source.

If it fails, the audit's call site is no longer folded away. Vite 8 does not
fold `isDev` across modules, so the call site in
`packages/platform/src/core/elementNode.ts` spells out
`import.meta.env && import.meta.env.DEV`. With the guard made runtime-only the
check fails naming all four markers; with `isDev` it fails naming
`overflowAuditIgnore` (the walk, about 6 KB, stays in the bundle). The Roku
preset (esbuild) and NativeScript (webpack) pay no runtime cost for the audit,
but their bundles are not checked.
