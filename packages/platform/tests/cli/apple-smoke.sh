#!/usr/bin/env bash
# Exercise the generated Swift command through NativeScript on a real simulator runtime.
# The services whose check fails this job: ../native-device/apple-probe/check.mjs
# and check_ios_links below. Not listed: what the probe only warns about
# (secureStorage refused by an unsigned build, links and orientation without a
# live delegate hook, openExternal on tvOS without links) or only finds
# installed (share). scripts/feature-matrix.mjs reads these lines.
# feature-matrix verifies on ios, apple-tv: colorScheme, connectivity, deviceInfo
# feature-matrix verifies on ios, apple-tv: fileSystem, keepAwake, lifecycle, locale
# feature-matrix verifies on ios, apple-tv: mediaSession, memory, settings, keyEvents
# feature-matrix verifies on ios: openExternal, links, appReview, battery, biometrics
# feature-matrix verifies on ios: clipboard, geolocation, haptics, notifications, systemBars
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
# Phases: build, launch (the Swift, playback and services checks), idle (the
# idle CPU gate), or all of them.
phase="${2:-all}"
probe="$(pwd)/tests/native-device/apple-probe"
if [[ "$phase" == all ]]; then scratch=$(mktemp -d)
else scratch="${RUNNER_TEMP:?}/solid-swift-$target"; mkdir -p "$scratch"; fi
if [[ "$phase" == all || "$phase" == build ]]; then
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
cp "$probe/keys-probe.tsx" src/keys-probe.tsx
cp "$probe/incoming-links.ts" src/incoming-links.ts
cp "$probe/idle-probe.tsx" src/idle-probe.tsx
cp "$probe/../mobile-scene/app.tsx" src/mobile-scene.tsx
cp "$probe/semantics.mjs" src/semantics.mjs
node --input-type=module - <<'JS'
import fs from 'node:fs';
const file = 'solid-platform.config.json';
const config = JSON.parse(fs.readFileSync(file, 'utf8'));
config.deepLinks = { schemes: ['solidprobe'], hosts: ['links.example.test'] };
// What the build writes or checks in Info.plist for these: the iOS build
// fails unless the plist has the usage descriptions added below (the host
// offers biometrics and location only with them; tvOS has neither), and the
// media session adds no background mode.
config.services = [
  ...new Set([...(config.services ?? []), 'geolocation', 'biometrics', 'mediaSession']),
];
fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
JS
for plist in "targets/$target"/App_Resources/*/Info.plist; do
  /usr/libexec/PlistBuddy -c 'Add :NSLocationWhenInUseUsageDescription string Services probe' "$plist"
  /usr/libexec/PlistBuddy -c 'Add :NSFaceIDUsageDescription string Services probe' "$plist"
done
cp "$framework/tests/cli/media/clip.mp4" "targets/$target/clip.mp4"
cp "$framework/bench/public/images/poster-0.png" "targets/$target/idle-poster.png"
node --input-type=module - "$target" <<'JS'
import fs from 'node:fs';
const file='targets/'+process.argv[2]+'/webpack.config.js';
fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('chainSolidTV(config);',`chainSolidTV(config);
config.plugin('CopyWebpackPlugin').tap(args=>{args[0].patterns.push({from:path.resolve(__dirname,'clip.mp4'),to:'clip.mp4'},{from:path.resolve(__dirname,'idle-poster.png'),to:'idle-poster.png'});return args;});`));
if (process.argv[2] === 'ios') {
  const path='solid-platform.config.json';
  const config=JSON.parse(fs.readFileSync(path,'utf8'));
  config.video={ ...config.video, backgroundPlayback: true };
  fs.writeFileSync(path,JSON.stringify(config,null,2)+'\n');
}
JS
corepack pnpm build "$target"
# The probe build, kept aside: later CI steps build into the same platforms
# folder (apple-ui-test.sh's runner app under derived-ui-tests, ios-dev.sh's
# dev variant), and the launch and idle phases must install this one.
built=$(find "targets/$target/platforms" -path '*/Debug-*simulator/*.app' -type d | head -1)
test -d "$built"
rm -rf "$scratch/probe-app"
mkdir -p "$scratch/probe-app"
ditto "$built" "$scratch/probe-app/$(basename "$built")"
if [[ "$phase" == build ]]; then exit; fi
fi
cd "$scratch/swift-probe"
app=$(find "$scratch/probe-app" -mindepth 1 -maxdepth 1 -name '*.app' -type d 2>/dev/null | head -1 || true)
if ! test -d "$app"; then
  echo "::error::No probe build in $scratch/probe-app: run the build phase first"
  exit 1
fi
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
# The launch phase's own log starts here (check_scene_log).
launched_at=$(date '+%Y-%m-%d %H:%M:%S')
stdout="$scratch/app-stdout.log"
stderr="$scratch/app-stderr.log"
# The `simctl ui` settings the services probe needs. One this simulator
# refuses is passed to check.mjs, which leaves its check unverified. Text
# size and contrast are put back when the script ends, for the steps after.
refused_ui=""
ui_changed=
set_ui() {
  ui_changed=1
  if ! xcrun simctl ui "$udid" "$@"; then
    echo "::warning::$target: simctl ui $* was refused"
    refused_ui="$refused_ui $1"
  fi
}
restore_ui() {
  if [[ -z "$ui_changed" ]]; then return 0; fi
  xcrun simctl ui "$udid" content_size large > /dev/null 2>&1 || true
  xcrun simctl ui "$udid" increase_contrast disabled > /dev/null 2>&1 || true
}
trap 'code=$?; restore_ui; if ((code)); then tail -100 "$stdout" "$stderr" 2>/dev/null || true; fi' EXIT

# The CPU seconds `ps` reports for a process ([hh:]mm:ss.cc).
cpu_seconds() {
  ps -o cputime= -p "$1" | awk -F: '{ s = 0; for (i = 1; i <= NF; i++) s = s * 60 + $i; printf "%.2f\n", s }'
}

# An idle scene must leave the app asleep. The idle probe draws text and a
# bundled image, then writes Documents/idle-probe.json with what the renderer
# draws at. From then on nothing should run: over a 20 s window the app may
# use at most 1% CPU, and no display link may fire on its main thread.
# Simulator apps are host processes, so `ps` and `sample` see them. The
# sample and the numbers are kept in $scratch/idle.
check_idle() {
  local out="$scratch/idle" window=20
  mkdir -p "$out"
  local data report launched pid
  data=$(xcrun simctl get_app_container "$udid" "$bundle" data)
  report="$data/Documents/idle-probe.json"
  rm -f "$report"
  xcrun simctl terminate "$udid" "$bundle" 2>/dev/null || true
  launched=$(SIMCTL_CHILD_SOLID_IDLE_PROBE=1 xcrun simctl launch --stdout="$stdout" --stderr="$stderr" "$udid" "$bundle")
  pid=${launched##*: }
  if ! [[ "$pid" =~ ^[0-9]+$ ]]; then
    echo "::error::No pid in the simctl launch output: $launched"
    return 1
  fi
  for _ in {1..90}; do test -s "$report" && break; sleep 1; done
  if ! test -s "$report"; then
    echo "::error::The idle probe wrote no report"
    return 1
  fi
  cp "$report" "$out/idle-probe.json"
  echo "Idle probe: $(cat "$report")"
  if grep -q '"error"' "$report"; then
    echo "::error::The idle probe failed before the scene was idle"
    return 1
  fi
  sleep 2
  if ! ps -p "$pid" > /dev/null; then
    echo "::error::The app (pid $pid) is no longer running"
    return 1
  fi
  local before after used percent
  before=$(cpu_seconds "$pid")
  sleep "$window"
  if ! ps -p "$pid" > /dev/null; then
    echo "::error::The app (pid $pid) exited during the idle window"
    return 1
  fi
  after=$(cpu_seconds "$pid")
  used=$(awk -v a="$before" -v b="$after" 'BEGIN { printf "%.2f", b - a }')
  percent=$(awk -v u="$used" -v w="$window" 'BEGIN { printf "%.2f", 100 * u / w }')
  echo "Idle CPU: $used s in $window s ($percent%), cputime $before s -> $after s" | tee "$out/idle-cpu.txt"
  local sample="$out/idle-sample.txt" main="$out/idle-main-thread.txt"
  sample "$pid" 5 -file "$sample" > /dev/null 2>&1 || sudo -n sample "$pid" 5 -file "$sample" > /dev/null 2>&1 || true
  if ! test -s "$sample"; then
    echo "::error::Could not sample the app (pid $pid): the main thread was not checked"
    return 1
  fi
  # The main thread's part of the call graph.
  awk '/^Call graph:/ { graph = 1; next }
    graph && /^[^ ]/ { exit }
    graph && /^    [0-9]+ Thread_/ { main = ($0 ~ /com\.apple\.main-thread/) }
    graph && main { print }' "$sample" > "$main"
  if ! test -s "$main"; then
    echo "::error::No main thread in the sample"
    head -60 "$sample"
    return 1
  fi
  echo "Main thread over 5 s of the idle scene (sample):"
  head -40 "$main"
  sed -n '/^Sort by top of stack/,/^Binary Images/p' "$sample" | head -20 || true
  local failed=0
  if awk -v p="$percent" 'BEGIN { exit !(p > 1) }'; then
    echo "::error::The idle scene used $percent% CPU, over 1% of the window"
    failed=1
  fi
  # The canvas plugin's display link (alpha.10): its WebGL context starts one
  # when it is made (WebGLRenderingContextBase's constructor, continuous
  # render mode on), through the Rust `display_link` crate (canvas_c::raf),
  # and each vsync calls OnRafCallbackOnFrame, which swaps only a frame
  # drawn since. The crate's name survives Rust mangling as well.
  if grep -Eq 'display_link|canvas_c::raf|canvas_native_raf|OnRafCallback' "$main"; then
    echo "::error::The canvas plugin's own display link (@nativescript/canvas: display_link::ios, canvas_c::raf, OnRafCallbackOnFrame) fires on the main thread while the scene is idle. That is a defect of the plugin's presentation (apple-hosts-16): stop it while the renderer is idle, do not loosen this gate."
    failed=1
  elif grep -Eq 'CA::Display::DisplayLink|CADisplayLink' "$main"; then
    echo "::error::A display link fires on the main thread while the scene is idle: the renderer's (ApplePlatform), NativeScript core's requestAnimationFrame or UIKit's is left running with nothing to draw."
    failed=1
  fi
  xcrun simctl terminate "$udid" "$bundle" || true
  return "$failed"
}
if [[ "$phase" == idle || "$phase" == all ]]; then
  check_idle
  if [[ "$phase" == idle ]]; then exit; fi
fi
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
# iOS 26 and tvOS 26 log this in an app that does not use the scene life
# cycle (18.4 to 18.x: "This process does not adopt UIScene lifecycle"); built
# with the iOS 27 or tvOS 27 SDK such an app does not launch (TN3187). The
# build writes UIApplicationSceneManifest, so no launch of this phase may log
# either. The app's own lines must be in the log, or this proves nothing.
check_scene_log() {
  local process log="$scratch/launch.log"
  local legacy='UIScene lifecycle will soon be required|does not adopt UIScene lifecycle'
  process=$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$app/Info.plist")
  if ! xcrun simctl spawn "$udid" log show --start "$launched_at" --style compact --info --debug \
      --predicate "process == \"$process\"" > "$log" 2>&1; then
    echo "::error::Could not read the simulator log for the scene life-cycle check"
    tail -20 "$log"
    return 1
  fi
  if ! grep -q "$process\[" "$log"; then
    echo "::error::No line of $process in the simulator log since $launched_at: the scene life-cycle check cannot run"
    tail -20 "$log"
    return 1
  fi
  if grep -Eq "$legacy" "$log"; then
    echo "::error::UIKit says the app does not use the scene life cycle:"
    grep -E "$legacy" "$log" | head -5
    return 1
  fi
  echo "No UIKit scene life-cycle warning in $(grep -c "$process\[" "$log") log lines of $process since $launched_at"
}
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
    # Light, at the largest accessibility text size, without Increase
    # Contrast: colorSchemeStable can show a dark leak only on a light
    # system, textScale reads the size at launch, highContrast waits for
    # the switch below.
    set_ui appearance light
    set_ui content_size accessibility-extra-extra-extra-large
    set_ui increase_contrast disabled
    SIMCTL_CHILD_SOLID_SERVICES_PROBE=1 xcrun simctl launch --stdout="$stdout" --stderr="$stderr" "$udid" "$bundle"
    linked=
    themed=
    sized=
    contrasted=
    for tick in {1..180}; do
      if [[ -z "$themed" ]] && grep -q '"awaitingAppearance":true' "$report" 2>/dev/null; then
        themed=1
        if [[ "$(xcrun simctl ui "$udid" appearance 2>/dev/null)" == dark ]]; then next=light; else next=dark; fi
        xcrun simctl ui "$udid" appearance "$next" || true
      fi
      if [[ -z "$sized" ]] && grep -q '"awaitingContentSize":true' "$report" 2>/dev/null; then
        sized=1
        set_ui content_size large
      fi
      if [[ -z "$contrasted" ]] && grep -q '"awaitingContrast":true' "$report" 2>/dev/null; then
        contrasted=1
        set_ui increase_contrast enabled
      fi
      if [[ -z "$linked" ]] && grep -q '"awaitingLink":true' "$report" 2>/dev/null; then
        linked=1
        xcrun simctl openurl "$udid" 'solidprobe://services/probe?from=simctl' || true
      fi
      if grep -q '"done":true' "$report" 2>/dev/null; then
        SOLID_SIMCTL_UNSUPPORTED="$refused_ui" node "$probe/check.mjs" "$target" "$report"
        if [[ "$target" == ios ]]; then check_ios_links; fi
        check_scene_log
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
