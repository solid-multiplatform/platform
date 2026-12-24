#!/usr/bin/env bash
# Attach an XCTest to a generated NativeScript project and run it on the booted
# simulator of its platform (apple-smoke.sh boots it):
#   apple-ui-test.sh ios|tvos <platform directory> <Swift test> <result directory>
# The platform directory is the one that holds the generated .xcodeproj.
set -euo pipefail
os="${1:?expected ios or tvos}"
platform="${2:?expected the generated platform directory}"
source="${3:?expected the Swift test file}"
results="${4:?expected an absolute result directory}"
case "$os" in
  ios) family=iPhone; model="${SOLID_SIM_MODEL:-iPhone 16 Pro}"; destination='iOS Simulator' ;;
  tvos) family='Apple TV'; model="${SOLID_SIM_MODEL:-Apple TV 4K (3rd generation)}"; destination='tvOS Simulator' ;;
  *) echo "Unknown platform $os: expected ios or tvos" >&2; exit 2 ;;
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
ruby - "${projects[0]}" "$name" "$os" <<'RUBY'
require 'xcodeproj'

project = Xcodeproj::Project.open(ARGV.fetch(0))
app = project.targets.find { |target| target.product_type == 'com.apple.product-type.application' }
abort 'No NativeScript application target' unless app
ui = project.new_target(:ui_test_bundle, 'SolidUITests', ARGV.fetch(2).to_sym, '16.0', nil, :swift)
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

# The booted simulator of the preferred model, else the first booted one of
# the family, with a warning: which one runs decides the safe areas tested.
simulator=$(xcrun simctl list devices booted -j | python3 -c '
import json, sys
family, model = sys.argv[1], sys.argv[2]
booted = [device for devices in json.load(sys.stdin)["devices"].values()
          for device in devices
          if device["state"] == "Booted" and device["name"].startswith(family)]
for device in booted:
    if device["name"] == model:
        print(device["udid"])
        sys.exit(0)
if booted:
    print("::warning::" + model + " is not booted; testing on " + booted[0]["name"], file=sys.stderr)
    print(booted[0]["udid"])
    sys.exit(0)
raise SystemExit("Boot " + model + " (or another " + family + " simulator) before running the UI test")
' "$family" "$model")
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
