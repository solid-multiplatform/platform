#!/usr/bin/env bash
# Reuse the generated project and booted simulator from apple-smoke.sh.
set -euo pipefail
cli="$PWD/cli/main.mjs"
cd "${RUNNER_TEMP:?}/solid-swift-ios/swift-probe"
udid=$(xcrun simctl list devices booted -j | python3 -c '
import json,sys
print(next(d["udid"] for group in json.load(sys.stdin)["devices"].values() for d in group if d["state"]=="Booted" and d["name"].startswith("iPhone")))
')
app=$(find targets/ios/platforms -name '*.app' -type d -print -quit)
bundle=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Info.plist")
log="$RUNNER_TEMP/solid-ios-dev.log"
write_variant() {
  cat >src/app.ios.tsx <<APP
import { File, knownFolders } from '@nativescript/core';
export function mount() {
  File.fromPath(knownFolders.documents().path + '/reload.txt').writeTextSync('$1');
  return () => {};
}
APP
}
write_variant first
node "$cli" dev ios --device "$udid" >"$log" 2>&1 &
session=$!
stop() {
  kill -TERM "$session" 2>/dev/null || true
  wait "$session" || true
  rm -f src/app.ios.tsx
}
trap stop EXIT
wait_for() {
  for _ in {1..240}; do
    local data
    data=$(xcrun simctl get_app_container "$udid" "$bundle" data 2>/dev/null || true)
    if [[ -n "$data" && -f "$data/Documents/reload.txt" ]] && grep -qx "$1" "$data/Documents/reload.txt"; then return; fi
    if ! kill -0 "$session" 2>/dev/null; then break; fi
    sleep 2
  done
  tail -100 "$log"
  return 1
}
wait_for first
write_variant second
wait_for second
echo 'iOS simulator loaded the edited source during a single dev session.'
