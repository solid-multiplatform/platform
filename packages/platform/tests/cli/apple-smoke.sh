#!/usr/bin/env bash
# Exercise the generated Swift command through NativeScript on a real simulator runtime.
# The services whose check fails this job: ../native-device/apple-probe/check.mjs
# and check_ios_links below. Not listed: what the probe only warns about
# (secureStorage refused by an unsigned build, links and orientation without a
# live delegate hook, openExternal on tvOS without links) or only finds
# installed (share). scripts/feature-matrix.mjs reads these lines.
# feature-matrix verifies on ios, apple-tv: colorScheme, connectivity, deviceInfo
# feature-matrix verifies on ios, apple-tv: fileSystem, keepAwake, lifecycle, locale
# feature-matrix verifies on ios, apple-tv: mediaSession, memory, settings
# feature-matrix verifies on ios: openExternal, links, appReview, battery, biometrics
# feature-matrix verifies on ios: clipboard, geolocation, haptics, notifications, systemBars
# feature-matrix verifies on apple-tv: keyEvents
set -euo pipefail
target="${1:?expected ios or apple-tv}"
# A fixed model, so the safe areas tested do not depend on the runner image:
# the iPhone with the Dynamic Island, the current Apple TV. SOLID_SIM_MODEL
# picks another.
case "$target" in
  ios) runtime=iOS; device=iPhone; model="${SOLID_SIM_MODEL:-iPhone 16 Pro}" ;;
  apple-tv) runtime=tvOS; device='Apple TV'; model="${SOLID_SIM_MODEL:-Apple TV 4K (3rd generation)}" ;;
  *) exit 2 ;;
esac
phase="${2:-all}"
probe="$(pwd)/tests/native-device/apple-probe"
if [[ "$phase" == all ]]; then scratch=$(mktemp -d)
else scratch="${RUNNER_TEMP:?}/solid-swift-$target"; mkdir -p "$scratch"; fi
if [[ "$phase" != launch ]]; then
framework=$(pwd)
node cli/main.mjs init "$scratch/swift-probe" --targets "$target"
cd "$scratch/swift-probe"
corepack pnpm install
corepack pnpm platform plugin new greeting
archive=$(cd "$framework/../video" && npm pack --silent --pack-destination "$scratch")
corepack pnpm platform add video "$scratch/$archive"
# One build, two launches: the Swift and playback check, then the services probe.
cp "$framework/tests/cli/apple-media-fixture.tsx" src/media-fixture.tsx
cp "$probe/app.ts" src/app.tsx
cp "$probe/services-probe.ts" src/services-probe.ts
cp "$probe/edge-back-probe.ts" src/edge-back-probe.ts
cp "$probe/remote-probe.tsx" src/remote-probe.tsx
cp "$probe/incoming-links.ts" src/incoming-links.ts
cp "$probe/../mobile-scene/app.tsx" src/mobile-scene.tsx
cp "$probe/semantics.mjs" src/semantics.mjs
node --input-type=module - <<'JS'
import fs from 'node:fs';
const file = 'solid-platform.config.json';
const config = JSON.parse(fs.readFileSync(file, 'utf8'));
config.deepLinks = { schemes: ['solidprobe'], hosts: ['links.example.test'] };
fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
JS
for plist in "targets/$target"/App_Resources/*/Info.plist; do
  /usr/libexec/PlistBuddy -c 'Add :NSLocationWhenInUseUsageDescription string Services probe' "$plist"
done
cp "$framework/tests/cli/media/clip.mp4" "targets/$target/clip.mp4"
node --input-type=module - "$target" <<'JS'
import fs from 'node:fs';
const file='targets/'+process.argv[2]+'/webpack.config.js';
fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('chainSolidTV(config);',`chainSolidTV(config);
config.plugin('CopyWebpackPlugin').tap(args=>{args[0].patterns.push({from:path.resolve(__dirname,'clip.mp4'),to:'clip.mp4'});return args;});`));
if (process.argv[2] === 'ios') {
  const path='solid-platform.config.json';
  const config=JSON.parse(fs.readFileSync(path,'utf8'));
  config.video={ ...config.video, backgroundPlayback: true };
  fs.writeFileSync(path,JSON.stringify(config,null,2)+'\n');
}
JS
corepack pnpm build "$target"
if [[ "$phase" == build ]]; then exit; fi
fi
cd "$scratch/swift-probe"
app=$(find "targets/$target/platforms" -path '*/Debug-*simulator/*.app' -type d | head -1)
test -d "$app"
bundle=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Info.plist")
# The newest runtime's simulator of that model; if the image has none, its
# first simulator of the family, with a warning.
udid=$(xcrun simctl list devices available -j | python3 -c '
import json,sys
data=json.load(sys.stdin)["devices"]
for runtime in reversed(sorted(data)):
    if ("."+sys.argv[1]+"-") not in runtime: continue
    family=[device for device in data[runtime] if device["name"].startswith(sys.argv[2])]
    if not family: continue
    for device in family:
        if device["name"] == sys.argv[3]:
            print(device["udid"])
            sys.exit(0)
    print("::warning::No "+sys.argv[3]+" simulator in "+runtime+"; using "+family[0]["name"], file=sys.stderr)
    print(family[0]["udid"])
    sys.exit(0)
raise SystemExit("Simulator unavailable")
' "$runtime" "$device" "$model")
xcrun simctl boot "$udid" || xcrun simctl bootstatus "$udid" -b
xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" "$app"
stdout="$scratch/app-stdout.log"
stderr="$scratch/app-stderr.log"
trap 'code=$?; if ((code)); then tail -100 "$stdout" "$stderr" 2>/dev/null || true; fi' EXIT
if [[ "$target" == ios ]]; then
  data=$(xcrun simctl get_app_container "$udid" "$bundle" data)
  report="$data/Documents/mobile-scene.json"
  rm -f "$report"
  SIMCTL_CHILD_SOLID_LAYOUT_PROBE=1 xcrun simctl launch --stdout="$stdout" --stderr="$stderr" "$udid" "$bundle"
  for _ in {1..45}; do test -s "$report" && break; sleep 1; done
  xcrun simctl io "$udid" screenshot "$scratch/mobile-scene.png"
  node "$probe/../mobile-scene/check.mjs" "$report" "$scratch/mobile-scene.png"
  xcrun simctl terminate "$udid" "$bundle" || true
  # Pre-warm Settings so switching away from the video app during the
  # background-playback check happens well before the 32 s clip ends.
  xcrun simctl launch "$udid" com.apple.Preferences || true
fi
xcrun simctl launch --stdout="$stdout" --stderr="$stderr" "$udid" "$bundle"
container=$(xcrun simctl get_app_container "$udid" "$bundle" data)
check_ios_links() {
  local link_report="$container/Documents/incoming-links.json"
  local entitlements
  entitlements=$(find "targets/ios/platforms" -name '*.entitlements' -type f | head -1)
  test "$(/usr/libexec/PlistBuddy -c 'Print :com.apple.developer.associated-domains:0' "$entitlements")" = 'applinks:links.example.test'
  local url_types
  url_types=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes' "$app/Info.plist")
  grep -q 'solidprobe' <<< "$url_types"
  await_link() {
    local expected="$1"
    for _ in {1..30}; do
      if grep -Fq "$expected" "$link_report" 2>/dev/null; then return; fi
      sleep 1
    done
    echo "Expected $expected in $link_report"
    cat "$link_report" || true
    return 1
  }

  xcrun simctl terminate "$udid" "$bundle" || true
  rm -f "$link_report"
  SIMCTL_CHILD_SOLID_CUSTOM_LINKS_PROBE=1 xcrun simctl launch "$udid" "$bundle"
  await_link '"initial":"solidprobe://links/cold","warm":["solidprobe://links/warm"]'
  echo 'Custom scheme delivered through the running UIKit delegate to both sides of the links port'

  xcrun simctl terminate "$udid" "$bundle"
  rm -f "$link_report"
  SIMCTL_CHILD_SOLID_UNIVERSAL_LINKS_PROBE=1 xcrun simctl launch "$udid" "$bundle"
  await_link '"initial":"https://links.example.test/cold","warm":["https://links.example.test/warm"]'
  echo 'Simulated universal-link activities reached both sides of the links port'
}
backgrounded=
for attempt in {1..90}; do
  if [[ "$target" == ios && -z "$backgrounded" ]] && grep -q '^awaiting background$' "$container/Documents/media-progress.txt" 2>/dev/null; then
    backgrounded=1
    xcrun simctl launch "$udid" com.apple.Preferences
  fi
  if test -s "$container/Documents/plugin-result.txt"; then
    result=$(cat "$container/Documents/plugin-result.txt")
    echo "Swift bridge returned: $result"
    test "$result" = "greeting Swift"
    # Second launch of the same build: every device service, through the registry.
    xcrun simctl terminate "$udid" "$bundle" || true
    report="$container/Documents/services-probe.json"
    rm -f "$report"
    if [[ "$target" == ios ]]; then
      # The location prompt cannot be answered here: grant it, and choose the place.
      xcrun simctl privacy "$udid" grant location "$bundle"
      xcrun simctl location "$udid" set 48.8584,2.2945
    fi
    SIMCTL_CHILD_SOLID_SERVICES_PROBE=1 xcrun simctl launch --stdout="$stdout" --stderr="$stderr" "$udid" "$bundle"
    linked=
    themed=
    for tick in {1..180}; do
      if [[ -z "$themed" ]] && grep -q '"awaitingAppearance":true' "$report" 2>/dev/null; then
        themed=1
        if [[ "$(xcrun simctl ui "$udid" appearance 2>/dev/null)" == dark ]]; then next=light; else next=dark; fi
        xcrun simctl ui "$udid" appearance "$next" || true
      fi
      if [[ -z "$linked" ]] && grep -q '"awaitingLink":true' "$report" 2>/dev/null; then
        linked=1
        xcrun simctl openurl "$udid" 'solidprobe://services/probe?from=simctl' || true
      fi
      if grep -q '"done":true' "$report" 2>/dev/null; then
        node "$probe/check.mjs" "$target" "$report"
        if [[ "$target" == ios ]]; then check_ios_links; fi
        exit
      fi
      sleep 1
    done
    echo "Services probe did not finish. Results so far:"
    cat "$report" || true
    break
  fi
  sleep 1
done
cat "$container/Documents/media-progress.txt" || true
xcrun simctl spawn "$udid" log show --last 3m --predicate 'process == "SolidMultiplatform"' > "$scratch/app.log" || true
# JavaScript console output first: a startup error is otherwise buried under UIKit lifecycle lines.
grep -iE 'startup failed|error|exception|CONSOLE' "$scratch/app.log" | grep -v 'Event Timing Profile' | tail -40 || true
tail -40 "$scratch/app.log"
exit 1
