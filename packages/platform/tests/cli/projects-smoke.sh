#!/usr/bin/env bash
set -euo pipefail
framework=$(pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
corepack pnpm pack --pack-destination "$scratch"
tar -xzf "$scratch"/solid-multiplatform-platform-*.tgz -C "$scratch"
node "$scratch/package/cli/main.mjs" init "$scratch/smoke-app" --targets web,desktop,roku,tizen,webos,vizio,ps4
cd "$scratch/smoke-app"
test -f solid-platform.config.json
# Each build writes its own Vite config and page; init copies none, and the
# Canvas 2D build's font file comes with the starter.
test ! -e "$framework/cli/templates/web/tv-vite.config.mjs"
test ! -e "$framework/cli/templates/web/ps4-vite.config.mjs"
for tv in web tizen webos vizio ps4; do
  test ! -e "targets/$tv/vite.config.mjs"
  test ! -e "targets/$tv/index.html"
done
test -f assets/fonts/Lato-Regular.ttf
test -f assets/fonts/Lato-OFL.txt
# A command a target does not implement is refused with exit code 2.
code=0; node "$scratch/package/cli/main.mjs" logs web 2>"$scratch/refused.log" || code=$?
[[ $code -eq 2 ]] && grep -Fq 'web does not implement logs' "$scratch/refused.log"
node "$scratch/package/cli/main.mjs" doctor web tizen webos vizio
# logs and screenshot of Tizen and webOS read the TV's web inspector: the
# packed client against a DevTools endpoint, current Chromium and the
# protocol 1.1 of Chromium 38 (webOS 3).
node "$framework/tests/cli/tv-inspector-smoke.mjs" --client "$scratch/package/cli/tv-inspector.mjs"
if [[ "$(uname -s)/$(uname -m)" == Linux/x86_64 ]]; then
  bash "$framework/tests/cli/chromium38.sh" --inspector --client "$scratch/package/cli/tv-inspector.mjs"
fi
node --input-type=module -e '
  import assert from "node:assert/strict";
  import {readFileSync} from "node:fs";
  const manifest = path => JSON.parse(readFileSync(path));
  const expected = manifest("targets/roku/package.json").packageManager;
  assert.match(expected, /^pnpm@[\d.]+$/);
  for (const file of ["package.json", "targets/web/package.json", "targets/desktop/package.json"])
    assert.equal(manifest(file).packageManager, expected);
'
video=$(cd "$framework/../video" && npm pack --silent --ignore-scripts --pack-destination "$scratch")
node "$scratch/package/cli/main.mjs" add video "$scratch/$video"
cp src/app.tsx src/starter.tsx
for tv in tizen webos; do
  cp "$framework/tests/cli/browser-tv-video-fixture.tsx" "src/tv-video.$tv.tsx"
  cat > "src/app.$tv.tsx" <<'TS'
import Starter from './starter';
import TVVideo from './tv-video';
export default function App() {
  return location.search === '?video' ? <TVVideo /> : <Starter />;
}
TS
  mkdir -p "targets/$tv/public"
  cp "$framework/../video/tests/media/green.webm" "targets/$tv/public/green.webm"
done
corepack pnpm install
# The desktop target's build tool is the host package, installed into the app
# as an optional release, and its runtime compiles the bytecode. Both are
# skipped with one line when this machine has no runtime.
desktop_runtime=${SOLID_DESKTOP_RUNTIME:-}
if [[ -z "$desktop_runtime" ]]; then
  built_runtime=$framework/../host-desktop/native/target/release/solid-desktop
  if [[ -x "$built_runtime" ]]; then desktop_runtime=$built_runtime; fi
fi
desktop=no
if [[ -n "$desktop_runtime" ]]; then
  host_scratch=$scratch/host
  mkdir -p "$host_scratch"
  (cd "$framework/../host-desktop" && corepack pnpm pack --pack-destination "$host_scratch" >/dev/null)
  node "$scratch/package/cli/main.mjs" add desktop "$host_scratch"/solid-multiplatform-host-desktop-*.tgz
  corepack pnpm install --no-frozen-lockfile
  desktop=yes
else
  echo 'desktop build skipped: no runtime (set SOLID_DESKTOP_RUNTIME, or build packages/host-desktop/native)'
fi
corepack pnpm platform plugin new greeting
if corepack pnpm platform plugin new greeting; then exit 1; fi
corepack pnpm check
if [[ $desktop == yes ]]; then
  SOLID_DESKTOP_RUNTIME=$desktop_runtime corepack pnpm platform plugins run desktop | tee "$scratch/desktop.log"
  grep -Fx 'greeting greeting desktop' "$scratch/desktop.log"
fi
# Observe a command called by the real starter via keyboard input in Chromium.
cat > plugins/greeting/web/index.mjs <<'JS'
export async function run() { document.documentElement.dataset.pluginResult = 'greeting'; return 'greeting'; }
JS
# An icon of the app's own is staged with the framework's set, on every target.
mkdir -p assets/icons/png
cp "$scratch/package/assets/icons/png/check.png" assets/icons/png/app-own.png
# Package metadata from the config: a display name that needs escaping, a
# vendor, a privilege, and a webOS launcher icon of the app's own. Tizen
# remote keys beyond the media keys reach the generated entry.
cp "$scratch/package/assets/icons/png/close.png" assets/tv-icon.png
node --input-type=module -e '
  import {readFileSync, writeFileSync} from "node:fs";
  const config = JSON.parse(readFileSync("solid-platform.config.json"));
  Object.assign(config, {
    displayName: "Smoke & \"Co\" <TV>",
    icons: { webos: "assets/tv-icon.png" },
    tizen: {
      privileges: ["http://developer.samsung.com/privilege/productinfo"],
      remoteKeys: ["ColorF0Red", "ChannelUp"],
    },
    webos: { vendor: "Smoke & Co" },
  });
  writeFileSync("solid-platform.config.json", JSON.stringify(config, null, 2));
'
# A TV launcher icon that is not a PNG in the app fails before Vite runs.
cp solid-platform.config.json "$scratch/config.json"
node --input-type=module -e '
  import {readFileSync, writeFileSync} from "node:fs";
  const config = JSON.parse(readFileSync("solid-platform.config.json"));
  config.icons.tizen = "assets/tv-icon.svg";
  writeFileSync("solid-platform.config.json", JSON.stringify(config, null, 2));
'
if corepack pnpm build tizen >"$scratch/icon.log" 2>&1; then exit 1; fi
grep -Fq 'the tizen launcher icon must be a PNG file in the app: assets/tv-icon.svg' "$scratch/icon.log"
test ! -e targets/tizen/dist
cp "$scratch/config.json" solid-platform.config.json
tv_check=$framework/tests/cli/tv-manifest-check.mjs
corepack pnpm build web
node "$framework/tests/cli/browser-smoke.mjs" targets/web/dist
# The framework's icons travel in the packed package and are served beside
# the fonts; the generated entry names the base in the app's settings.
for icon in check chevron-down chevron-left chevron-right close app-own; do
  test -f "targets/web/dist/icons/$icon.png"
done
grep -Fq 'icons: "./icons"' targets/web/work/main.ts
cp plugins/greeting/web/index.mjs plugins/greeting/tizen/index.mjs
corepack pnpm build tizen
grep -Fq 'remoteKeys: ["ColorF0Red","ChannelUp"]' targets/tizen/work/main.ts
# `build` makes the app directory; `package` writes the manifest and packs it.
test ! -e targets/tizen/dist/config.xml
node "$framework/tests/cli/browser-smoke.mjs" targets/tizen/dist --tv
test -f targets/tizen/dist/icons/close.png
test -f targets/tizen/dist/icons/app-own.png
# No signing profile in CI: the unsigned app directory, with its config.xml.
corepack pnpm platform package tizen
node "$tv_check" targets/tizen/dist
grep -Fq 'required_version="6.5"' targets/tizen/dist/config.xml
grep -Fq '<name>Smoke &amp; &quot;Co&quot; &lt;TV&gt;</name>' targets/tizen/dist/config.xml
grep -Fq '<tizen:privilege name="http://developer.samsung.com/privilege/productinfo"/>' targets/tizen/dist/config.xml
# tizen.minVersion lowers the syntax floor of the WebGL build to that TV's
# engine, and the package requires that Tizen.
set_min_version() {
  node --input-type=module -e '
    import {readFileSync, writeFileSync} from "node:fs";
    const config = JSON.parse(readFileSync("solid-platform.config.json"));
    config[process.argv[1]].minVersion = process.argv[2];
    writeFileSync("solid-platform.config.json", JSON.stringify(config, null, 2));
  ' "$@"
}
set_min_version tizen 4.0
corepack pnpm build tizen
grep -Fq "chrome >= 56" targets/tizen/work/vite.config.mjs
node "$framework/tests/cli/browser-smoke.mjs" targets/tizen/dist --tv
corepack pnpm platform package tizen
grep -Fq 'required_version="4.0"' targets/tizen/dist/config.xml
cp "$scratch/config.json" solid-platform.config.json
corepack pnpm build tizen --legacy
node "$framework/tests/cli/browser-smoke.mjs" targets/tizen/dist-legacy --tv --video
if [[ "$(uname -s)/$(uname -m)" == Linux/x86_64 ]]; then
  bash "$framework/tests/cli/chromium38.sh" targets/tizen/dist-legacy --font Lato
fi
for tv in webos vizio; do
  cp plugins/greeting/web/index.mjs "plugins/greeting/$tv/index.mjs"
  corepack pnpm build "$tv"
  if [[ $tv == webos ]]; then
    node "$framework/tests/cli/browser-smoke.mjs" "targets/$tv/dist" --tv --video
  else
    node "$framework/tests/cli/browser-smoke.mjs" "targets/$tv/dist" --tv
  fi
done
test ! -e targets/webos/dist/appinfo.json
test ! -e targets/webos/dist-package
# The configured launcher icon replaces the template's.
cmp assets/tv-icon.png targets/webos/dist/icon.png
# The webOS package is an .ipk named by the id and version in the config.
corepack pnpm platform package webos
ipk=targets/webos/dist-package/dev.solidapp.asmokeapp_0.1.0_all.ipk
test -f "$ipk"
# What a TV installs: the modern .ipk's app directory, checked and driven.
if command -v ar >/dev/null; then
  package_root="$scratch/webos-package"
  mkdir -p "$package_root"
  ar p "$ipk" data.tar.gz | tar xz -C "$package_root"
  manifest=$(find "$package_root" -name appinfo.json -print -quit)
  test -n "$manifest"
  node "$tv_check" "$(dirname "$manifest")"
  node --input-type=module -e '
    import assert from "node:assert/strict";
    import {readFileSync} from "node:fs";
    const app = JSON.parse(readFileSync(process.argv[1]));
    assert.equal(app.title, "Smoke & \"Co\" <TV>");
    assert.equal(app.vendor, "Smoke & Co");
  ' "$manifest"
  cmp assets/tv-icon.png "$(dirname "$manifest")/icon.png"
  node "$framework/tests/cli/browser-smoke.mjs" "$(dirname "$manifest")" --tv --video
  echo "webOS .ipk extracted, checked and driven: $ipk"
else
  echo 'webOS .ipk not extracted: no ar on this machine'
fi
if [[ "$(uname -s)/$(uname -m)" == Linux/x86_64 ]]; then
  corepack pnpm platform package webos --legacy
  ipk=(targets/webos/dist-legacy-package/*.ipk)
  package_root="$scratch/webos-legacy-package"
  mkdir -p "$package_root"
  ar p "${ipk[0]}" data.tar.gz | tar xz -C "$package_root"
  manifest=$(find "$package_root" -name appinfo.json -print -quit)
  test -n "$manifest"
  node "$tv_check" "$(dirname "$manifest")"
  bash "$framework/tests/cli/chromium38.sh" "$(dirname "$manifest")" --font Lato
fi
# WebGL at the webOS 3 floor: the bundle parses on Chromium 38 and the host
# starts; it paints where the engine offers WebGL.
set_min_version webos 3
corepack pnpm build webos --backend webgl
node "$framework/tests/cli/browser-smoke.mjs" targets/webos/dist --tv
if [[ "$(uname -s)/$(uname -m)" == Linux/x86_64 ]]; then
  bash "$framework/tests/cli/chromium38.sh" targets/webos/dist --webgl
fi
cp "$scratch/config.json" solid-platform.config.json
# Canvas 2D at the default floor, in the TV's font.
corepack pnpm build vizio --backend canvas
grep -Fq "fontUrl: './fonts'" targets/vizio/work/main.ts
test -f targets/vizio/dist/fonts/Lato-Regular.ttf
node "$framework/tests/cli/browser-smoke.mjs" targets/vizio/dist --tv
# The PS4's empty-space click is Select, not a no-op.
cp plugins/greeting/web/index.mjs plugins/greeting/ps4/index.mjs
corepack pnpm build ps4
node "$framework/tests/cli/browser-smoke.mjs" targets/ps4/dist --tv --empty-selects
corepack pnpm build roku
python3 - <<'PY'
from zipfile import ZipFile
with ZipFile("targets/roku/dist-roku/solid-multiplatform.zip") as app:
    assert b'pkg:/components/greeting/PGreetingTask.brs' in app.read('components/greeting/PGreetingTask.xml')
    assert b'greeting Roku' in app.read('components/greeting/PGreetingTask.brs')
    # The font's licence ships with it. (This app has a plugin, whose compile
    # empties the staging directory: the licence used to be lost there.)
    assert 'fonts/Lato-OFL.txt' in app.namelist()
    # The icons are in the package root's `icons`, which is `pkg:/icons`.
    for icon in ('check', 'chevron-down', 'chevron-left', 'chevron-right', 'close', 'app-own'):
        assert 'icons/%s.png' % icon in app.namelist(), icon
PY
grep -Fq 'icons: "pkg:/icons"' targets/roku/work/main.ts
if [[ $desktop == yes ]]; then
  # Build only: desktop-smoke.sh opens a window and proves a frame.
  SOLID_DESKTOP_RUNTIME=$desktop_runtime corepack pnpm build desktop
  test -f targets/desktop/work/bundle/app.hbc
  test -f targets/desktop/work/bundle/fonts/Lato-Regular.msdf.json
  test -f targets/desktop/work/bundle/icons/close.png
  test -f targets/desktop/work/bundle/icons/app-own.png
fi
# An app created before solid-platform.config.json has only solid-platform.json
# (name and targets) and must keep building.
node --input-type=module -e '
  import {readFileSync, rmSync, writeFileSync} from "node:fs";
  const {name, targets} = JSON.parse(readFileSync("solid-platform.config.json"));
  writeFileSync("solid-platform.json", JSON.stringify({name, targets}));
  rmSync("solid-platform.config.json");
'
corepack pnpm build web
node "$framework/tests/cli/browser-smoke.mjs" targets/web/dist
corepack pnpm platform package tizen
grep -Fq 'version="0.2.0"' targets/tizen/dist/config.xml
node "$tv_check" targets/tizen/dist
