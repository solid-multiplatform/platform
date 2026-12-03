#!/usr/bin/env bash
# Attach an XCTest to a generated NativeScript project and run it on the booted iPhone.
set -euo pipefail
platform="${1:?expected the generated iOS platform directory}"
source="${2:?expected the Swift test file}"
results="${3:?expected an absolute result directory}"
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
ruby - "${projects[0]}" "$name" <<'RUBY'
require 'xcodeproj'

project = Xcodeproj::Project.open(ARGV.fetch(0))
app = project.targets.find { |target| target.product_type == 'com.apple.product-type.application' }
abort 'No NativeScript application target' unless app
ui = project.new_target(:ui_test_bundle, 'SolidUITests', :ios, '16.0', nil, :swift)
ui.add_dependency(app)
ui.source_build_phase.add_file_reference(project.main_group.new_file(ARGV.fetch(1)))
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
project.save
scheme = Xcodeproj::XCScheme.new
scheme.configure_with_targets(app, ui, launch_target: true)
scheme.save_as(project.path, 'SolidUITests', true)
RUBY

simulator=$(xcrun simctl list devices booted -j | python3 -c '
import json, sys
for devices in json.load(sys.stdin)["devices"].values():
    for device in devices:
        if device["state"] == "Booted" and device["name"].startswith("iPhone"):
            print(device["udid"])
            sys.exit(0)
raise SystemExit("Boot an iPhone simulator before running the UI test")
')
workspaces=("$platform"/*.xcworkspace)
if test -d "${workspaces[0]}"; then
  project=(-workspace "${workspaces[0]}")
else
  project=(-project "${projects[0]}")
fi
xcodebuild "${project[@]}" -scheme SolidUITests -configuration Debug \
  -destination "platform=iOS Simulator,id=$simulator" -parallel-testing-enabled NO \
  -derivedDataPath "$platform/derived-ui-tests" -resultBundlePath "$results/ui-tests.xcresult" \
  CODE_SIGNING_ALLOWED=NO test
