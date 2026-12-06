#!/usr/bin/env bash
# Run after apple-smoke.sh has booted an iPhone, or boot a simulator locally first.
set -euo pipefail
cd "$(dirname "$0")/.."
results="${1:?expected an output directory}"
mkdir -p "$results"
scratch=$(mktemp -d "${TMPDIR:-/tmp}/sona-gallery-ios.XXXXXX")
# init creates the project directory itself.
GALLERY_SCRATCH="$scratch/gallery" node build.mjs --ios
platform="$scratch/gallery/targets/ios/platforms/ios"
projects=("$platform"/*.xcodeproj)
test "${#projects[@]}" -eq 1 && test -d "${projects[0]}"

# NativeScript's build generates the application target. Add the UI test to that
# scratch project so Xcode installs and tests the real gallery together with it.
if ! ruby -e 'require "xcodeproj"' 2>/dev/null; then
  gem install xcodeproj -v 1.27.0 --user-install --no-document
fi
cp tests/GalleryViewportTests.swift "$platform/"
ruby - "${projects[0]}" <<'RUBY'
require 'xcodeproj'

project = Xcodeproj::Project.open(ARGV.fetch(0))
app = project.targets.find { |target| target.product_type == 'com.apple.product-type.application' }
abort 'No NativeScript application target' unless app
ui = project.new_target(:ui_test_bundle, 'GalleryViewportTests', :ios, '16.0', nil, :swift)
ui.add_dependency(app)
file = project.main_group.new_file('GalleryViewportTests.swift')
ui.source_build_phase.add_file_reference(file)
ui.build_configurations.each do |config|
  config.build_settings.merge!(
    'GENERATE_INFOPLIST_FILE' => 'YES',
    'PRODUCT_BUNDLE_IDENTIFIER' => 'dev.solidapp.sona.GalleryViewportTests',
    'PRODUCT_NAME' => '$(TARGET_NAME)',
    'SWIFT_VERSION' => '5.0',
    'TEST_TARGET_NAME' => app.name,
  )
end
project.root_object.attributes['TargetAttributes'] ||= {}
project.root_object.attributes['TargetAttributes'][ui.uuid] = { 'TestTargetID' => app.uuid }
project.save
scheme = Xcodeproj::XCScheme.new
scheme.configure_with_targets(app, ui, launch_target: true)
scheme.save_as(project.path, 'GalleryViewport', true)
RUBY

simulator=$(xcrun simctl list devices booted -j | python3 -c '
import json, sys
for devices in json.load(sys.stdin)["devices"].values():
    for device in devices:
        if device["state"] == "Booted" and device["name"].startswith("iPhone"):
            print(device["udid"])
            sys.exit(0)
raise SystemExit("Boot an iPhone simulator before testing the gallery")
')
# Reboot the simulator so prompts left by earlier runs (such as the services
# probe's StoreKit review sheet) cannot cover the gallery.
xcrun simctl shutdown "$simulator"
xcrun simctl boot "$simulator"
xcrun simctl bootstatus "$simulator" -b
workspaces=("$platform"/*.xcworkspace)
if test -d "${workspaces[0]}"; then
  project=(-workspace "${workspaces[0]}")
else
  project=(-project "${projects[0]}")
fi
status=0
xcodebuild "${project[@]}" -scheme GalleryViewport -configuration Debug \
  -destination "platform=iOS Simulator,id=$simulator" -parallel-testing-enabled NO \
  -derivedDataPath "$scratch/derived" -resultBundlePath "$results/viewport.xcresult" \
  CODE_SIGNING_ALLOWED=NO test || status=$?
if ((status)); then
  xcrun simctl spawn "$simulator" log show --last 3m --predicate 'process == "SolidMultiplatform" OR process == "sona"' > "$results/app.log" || true
  grep -iE 'startup failed|error|exception|CONSOLE|JS:' "$results/app.log" | tail -n 80 || true
  tail -n 60 "$results/app.log" || true
  exit "$status"
fi
