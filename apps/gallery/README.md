# Sona — the gallery

One small music library, built from the framework's primitives, shown through
three shells from one source: a phone app, a ten-foot TV app and a desktop app.
The point is not a grid of components: every primitive appears where a real
product would use it, and the same scene proves the frame budget on each
device.

Run it:

```sh
corepack pnpm install

# web (desktop family in a browser), then open http://127.0.0.1:4173
pnpm --dir apps/gallery build
python3 -m http.server 4173 --directory apps/gallery/dist/web

# browser TV (Tizen/webOS host: the TV family)
pnpm --dir apps/gallery build:tizen

# Android APK (x86_64 for an emulator, --arm64 for a phone)
pnpm --dir apps/gallery build:android
pnpm --dir apps/gallery build:android:arm64

# iPhone simulator (macOS)
node apps/gallery/build.mjs --ios

# native desktop (Rust runtime)
pnpm --dir apps/gallery build:desktop
packages/host-desktop/native/target/release/solid-desktop \
  --script apps/gallery/dist/desktop/app.js
```

A phone browser (coarse pointer, no hover) gets the mobile shell; a TV host
gets the focus rail; a desktop window gets the sidebar. The app decides from
the host's capabilities and the pointer media query — never from the target
name (`src/family.ts`).

## What is here

- **Library** — a hero with the one gradient action, three peeking rails, and
  the album grid as columns of generated covers. `Column`, `Row`, `Cover`
  (gradient + shapes), `Marquee`-safe single-line titles, `GhostButton`,
  `GradientButton`, `IconButton`.
- **Watch** — a studio session on video: one `<Video>` from
  `@solid-multiplatform/video`, with the scene's own controls (play and pause,
  picture-in-picture where the engine has it, a clock and a progress line) and
  the player in the system's media controls. The clip is generated
  (`public/media`). The web build serves it and the Android build bundles it.
  `pnpm run test:video` drives the built web bundle in Chromium. After building
  the Android APK, run `node tests/video-android.e2e.mjs emulator-<port>` from
  this directory with a portrait phone emulator running. The test drives Watch
  playback and picture-in-picture, then checks the media service after Home.
- **Create playlist** — the form in context: `TextField` (single and
  multiline), radio group, palette choice, `DatePicker`, `Select`, a track
  list with selection, `Alert` for discard, `Toast` on create, and every
  button variant in one real flow.
- **Album** — cover, actions (gradient play, shuffle, a more menu, a tooltip),
  a track list, generated release notes in Markdown, a selectable credits
  line, a context menu on the cover, and Back to the library.
- **Settings** — appearance and playback choices, a modal (About, rendered
  from Markdown), an end drawer (Advanced), an anchored popover (what the lab
  measures) and a destructive alert.
- **Performance** — the in-app lab: display rate, FPS, the frame's own cost,
  p50/p99 against the panel's budget, a live frame-time graph drawn from scene
  views, and Capture. It runs a measured loop only while the screen is open;
  leaving it removes the listener and the scene goes idle.

Covers are generated from each album's two palette colours, and icons are
drawn as scene bars (`Glyph`), so the app ships no images and every platform
draws the same thing.

## Fonts

The family is **Roboto**, regular and bold. On the WebGL targets the two MSDF
atlases are registered as `Roboto` and `Roboto700` — the name the scene builds
from `fontWeight: 700` — so bold is a real face, not a synthesised one. A
weight with no face registered parks its text (invisible), which is why the
entry lists exactly the faces it ships.

Roku cannot install fonts; it loads a font file bundled in the channel
(`pkg:/fonts/...`) through a `Font` node. The Roku renderer registers each
bundled file under a family, weight and style with a layout table made at
build time (`packages/renderer/roku/fonts.ts`), and text in an unregistered
family falls back to the system font. A Roku build of the gallery therefore
bundles `Roboto-Regular.ttf` and `Roboto-Bold.ttf` (Apache 2.0; the copies in
`packages/platform/tests/roku-device/fonts/` ship with their licence) and
registers them as family `Roboto`, weights 400 and 700.

## Status

Library, Create, Album, Settings and Performance are built and screenshot-checked in the
desktop, mobile and TV shells. Next: Search (`TextField`, `Select`, empty
states), Settings (modals, drawers, popovers, window chrome), the Components
index that links each primitive to where it is used for real, and the native
Android/TV builds.

## Phone viewport checks

The phone shell fills the display with its background and keeps screen content,
mini-player controls and tabs inside the safe area. The checks rotate the
simulator through portrait and both landscapes and tap between Library and
Settings in each orientation. They inspect the resulting screenshots for
background at each edge and the active tab’s accent.

- Android phone emulator. Build the x86 APK, then run
  `node apps/gallery/tests/android-viewport.mjs <emulator-serial>`. The script
  uses gesture navigation during the check and restores the emulator settings.
- iPhone simulator. With an iPhone booted, run
  `bash apps/gallery/tests/ios-viewport.sh <absolute-result-directory>`. The
  iOS job in `test.yml` runs the XCTest and uploads its screenshots in the
  `gallery-ios-viewport` artifact.
