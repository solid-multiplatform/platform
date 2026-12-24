#!/usr/bin/env bash
# An app that depends on this checkout's packages through link: paths and
# holds nothing but its sources, its fonts and its config: no init, no
# vendor archives. The CLI creates each target's project when the target is
# first built or added, and the build runs the starter against the
# workspace packages. Run from packages/platform after `corepack pnpm build`.
#
# Android TV is built when ANDROID_HOME and JDK 21 are present, else skipped
# with one line.
set -euo pipefail
framework=$(pwd)
cli=$framework/cli/main.mjs
scratch=$(mktemp -d)
# KEEP_SCRATCH=1 keeps the app (and its APK) for a device check.
trap '[[ -n ${KEEP_SCRATCH:-} ]] || rm -rf "$scratch"' EXIT
app=$scratch/link-app
mkdir -p "$app/src" "$app/assets"
cd "$app"
# One absolute link and one relative link.
renderer=$(node -e 'console.log(require("node:path").relative(process.argv[1], process.argv[2]))' "$app" "$framework/../renderer")
cat >package.json <<JSON
{
  "name": "link-app",
  "private": true,
  "type": "module",
  "dependencies": {
    "@solid-multiplatform/platform": "link:$framework",
    "@solid-multiplatform/renderer": "link:$renderer",
    "solid-js": "1.9.17",
    "@solidjs/router": "0.16.1"
  }
}
JSON
cat >solid-platform.config.json <<'JSON'
{
  "id": "dev.solidapp.alinkapp",
  "name": "link-app",
  "version": "0.1.0",
  "targets": ["web"]
}
JSON
sed 's/__APP_NAME__/link-app/g' "$framework/cli/templates/app/app.tsx" >src/app.tsx
cp -r "$framework/tests/webgl/fonts" assets/fonts
# browser-smoke presses the plugin's button.
node "$cli" plugin new greeting
cat >plugins/greeting/web/index.mjs <<'JS'
export async function run() { document.documentElement.dataset.pluginResult = 'greeting'; return 'greeting'; }
JS

# web: listed in the config, created by its first build.
node "$cli" build web | tee "$scratch/web.log"
grep -Fx 'Created targets/web: solid-platform.config.json lists web and the app had no project for it.' "$scratch/web.log"
node "$framework/tests/cli/browser-smoke.mjs" targets/web/dist
# Again, with the lockfile and the installed copies the first build left: the
# copies are removed and installed afresh, and the app still runs.
test -f targets/web/pnpm-lock.yaml
node "$cli" build web
node "$framework/tests/cli/browser-smoke.mjs" targets/web/dist

# roku: added after the fact.
node "$cli" add target roku
node "$cli" build roku
test -f targets/roku/dist-roku/solid-multiplatform.zip

java=${JAVA_HOME:+$JAVA_HOME/bin/}java
if [[ -n ${ANDROID_HOME:-} && -d ${ANDROID_HOME:-} ]] && "$java" -version 2>&1 | grep -q 'version "21'; then
  node "$cli" add target android-tv
  node "$cli" build android-tv
  test -f targets/android-tv/platforms/android/app/build/outputs/apk/debug/app-debug.apk
  echo "android-tv APK: $app/targets/android-tv/platforms/android/app/build/outputs/apk/debug/app-debug.apk"
else
  echo 'android-tv build skipped: needs ANDROID_HOME and JDK 21'
fi

# Every target links the checkout's packages, and nothing was vendored.
node --input-type=module - "$framework" <<'JS'
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
const framework = realpathSync(process.argv[2]);
const expected = {
  '@solid-multiplatform/platform': framework,
  '@solid-multiplatform/renderer': realpathSync(path.join(framework, '../renderer')),
};
for (const target of readdirSync('targets')) {
  const dir = path.join('targets', target);
  const { dependencies } = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  for (const [name, real] of Object.entries(expected)) {
    assert.match(dependencies[name], /^file:\.\.\//, `${target} ${name}`);
    assert.equal(realpathSync(path.resolve(dir, dependencies[name].slice(5))), real);
  }
}
JS
test ! -e vendor
test -z "$(find . -name node_modules -prune -o -name platforms -prune -o -name '*.tgz' -print)"
echo 'workspace smoke passed'
