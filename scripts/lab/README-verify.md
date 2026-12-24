# Verification playbook

How to prove a screen keeps its content in view, and what the fast lab gates
check. Paths are from the repository root.

## Assert no overflow

The overflow audit (`packages/platform/src/core/overflowAudit.ts`) reports
content a person cannot read or reach: text, pointer targets and images. A clip
that crops decoration is doing its job and is not reported. One walk over the
`ElementNode` tree applies scale and rotation about the pivot, clip margins,
scroll axes and the safe area. Its rules:

| Rule            | Reported when                                                                                                                                                                                                                       |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cut-off`       | text or a pointer target leaves its clip (the viewport, narrowed by each `clipping` ancestor). Content past a scroll axis is exempt on that axis only, unless the scroller clips its own box (it moves that clip with its content). |
| `spill`         | content not cut off leaves the nearest panel: a non-clipping ancestor that paints an opaque color, a gradient or a border.                                                                                                          |
| `unsafe`        | text or a pointer target that is on screen leaves the safe area. Tests only; the development audit skips it.                                                                                                                        |
| `text-overflow` | a contained text's measured lines run past its `maxWidth`, or past `maxHeight` with `contain="both"`.                                                                                                                               |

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

| Step         | Proves                                                                                    | Time on the lab host |
| ------------ | ----------------------------------------------------------------------------------------- | -------------------- |
| `prod-strip` | the development overflow audit is not in a production app bundle built by Vite (rolldown) | about 0.4 s          |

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
