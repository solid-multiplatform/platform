#!/usr/bin/env bash
# Attach an XCTest to a generated NativeScript project and run it on a
# simulator of its platform:
#   apple-ui-test.sh ios|ipad|tvos <platform directory> <Swift test> <result directory>
# The platform directory is the one that holds the generated .xcodeproj. ios
# and tvos run on the simulator apple-smoke.sh booted; ipad runs the iOS
# project on an iPad, booted here (and shut down after) when none is. The
# test replaces the one an earlier run attached to the same project.
set -euo pipefail
os="${1:?expected ios, ipad or tvos}"
platform="${2:?expected the generated platform directory}"
source="${3:?expected the Swift test file}"
results="${4:?expected an absolute result directory}"
case "$os" in
  ios) family=iPhone; model="${SOLID_SIM_MODEL:-iPhone 16 Pro}"; destination='iOS Simulator'; sdk=ios; runtime=iOS ;;
  ipad) family=iPad; model="${SOLID_SIM_MODEL:-iPad (A16)}"; destination='iOS Simulator'; sdk=ios; runtime=iOS ;;
  tvos) family='Apple TV'; model="${SOLID_SIM_MODEL:-Apple TV 4K (3rd generation)}"; destination='tvOS Simulator'; sdk=tvos; runtime=tvOS ;;
  *) echo "Unknown platform $os: expected ios, ipad or tvos" >&2; exit 2 ;;
esac
projects=("$platform"/*.xcodeproj)
if ! test "${#projects[@]}" -eq 1 || ! test -d "${projects[0]}"; then
  echo "Expected one Xcode project under $platform" >&2
  exit 1
fi
if ! ruby -e 'require "xcodeproj"' 2>/dev/null; then
  gem install xcodeproj -v 1.27.0 --user-install --no-document
fi
mkdir -p "$results"
name=$(basename "$source")
cp "$source" "$platform/$name"
ruby - "${projects[0]}" "$name" "$sdk" <<'RUBY'
require 'xcodeproj'

project = Xcodeproj::Project.open(ARGV.fetch(0))
app = project.targets.find { |target| target.product_type == 'com.apple.product-type.application' }
abort 'No NativeScript application target' unless app
# A second run on the same project (the iPad test after the iPhone's)
# swaps the test file of the target the first one made.
ui = project.targets.find { |target| target.name == 'SolidUITests' }
if ui
  ui.source_build_phase.files.to_a.each(&:remove_from_project)
else
  ui = project.new_target(:ui_test_bundle, 'SolidUITests', ARGV.fetch(2).to_sym, '16.0', nil, :swift)
  ui.add_dependency(app)
  ui.build_configurations.each do |config|
    config.build_settings.merge!(
      'GENERATE_INFOPLIST_FILE' => 'YES',
      'PRODUCT_NAME' => '$(TARGET_NAME)',
      'PRODUCT_BUNDLE_IDENTIFIER' => 'dev.solidmultiplatform.UITests',
      'SWIFT_VERSION' => '5.0',
      'TEST_TARGET_NAME' => app.name,
    )
  end
  project.root_object.attributes['TargetAttributes'] ||= {}
  project.root_object.attributes['TargetAttributes'][ui.uuid] = { 'TestTargetID' => app.uuid }
end
file = project.main_group.files.find { |each| each.path == ARGV.fetch(1) } ||
  project.main_group.new_file(ARGV.fetch(1))
ui.source_build_phase.add_file_reference(file)
project.save
scheme = Xcodeproj::XCScheme.new
scheme.configure_with_targets(app, ui, launch_target: true)
scheme.save_as(project.path, 'SolidUITests', true)
RUBY

# The booted simulator of the preferred model, else the first booted one of
# the family, with a warning: which one runs decides the safe areas tested.
# With none booted, ipad boots the newest runtime's preferred model, else its
# first iPad, with a warning; ios and tvos expect apple-smoke.sh's.
choice=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
family, model, runtime, may_boot = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4] == "1"
data = json.load(sys.stdin)["devices"]
booted = [device for devices in data.values() for device in devices
          if device["state"] == "Booted" and device["name"].startswith(family)]
for device in booted:
    if device["name"] == model:
        print(device["udid"], "booted")
        sys.exit(0)
if booted:
    print("::warning::" + model + " is not booted; testing on " + booted[0]["name"], file=sys.stderr)
    print(booted[0]["udid"], "booted")
    sys.exit(0)
if not may_boot:
    raise SystemExit("Boot " + model + " (or another " + family + " simulator) before running the UI test")
for name in reversed(sorted(data)):
    if ("." + runtime + "-") not in name: continue
    devices = [device for device in data[name] if device["name"].startswith(family)]
    if not devices: continue
    chosen = [device for device in devices if device["name"] == model]
    if not chosen:
        print("::warning::No " + model + " simulator in " + name + "; testing on " + devices[0]["name"], file=sys.stderr)
    print((chosen or devices)[0]["udid"], "boot")
    sys.exit(0)
raise SystemExit("No " + family + " simulator in this Xcode")
' "$family" "$model" "$runtime" "$([[ "$os" == ipad ]] && echo 1 || echo 0)")
simulator=${choice% *}
if [[ "${choice#* }" == boot ]]; then
  xcrun simctl boot "$simulator" || true
  xcrun simctl bootstatus "$simulator" -b
  trap 'xcrun simctl shutdown "$simulator" || true' EXIT
fi
workspaces=("$platform"/*.xcworkspace)
if test -d "${workspaces[0]}"; then
  project=(-workspace "${workspaces[0]}")
else
  project=(-project "${projects[0]}")
fi
xcodebuild "${project[@]}" -scheme SolidUITests -configuration Debug \
  -destination "platform=$destination,id=$simulator" -parallel-testing-enabled NO \
  -derivedDataPath "$platform/derived-ui-tests" -resultBundlePath "$results/ui-tests.xcresult" \
  CODE_SIGNING_ALLOWED=NO test
