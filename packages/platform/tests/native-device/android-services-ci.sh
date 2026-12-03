#!/usr/bin/env bash
set -o pipefail

serial="${1:?Expected an emulator serial}"

# Drain the service check's output before running video on the same emulator.
# pipefail keeps the job failing if either check fails.
(
  echo '::group::Phone services'
  trap 'echo "::endgroup::"' EXIT
  node tests/native-device/android-probe.mjs verify --serial "$serial" --form phone \
    --dir "$RUNNER_TEMP/probe-phone" --out "$RUNNER_TEMP/android-services/verify-phone.json"
) 2>&1 | (
  cat
  echo '::group::Phone video and picture-in-picture'
  trap 'echo "::endgroup::"' EXIT
  node tests/native-device/android-video.mjs --serial "$serial" \
    --app "$RUNNER_TEMP/video-phone" --build --out "$RUNNER_TEMP/android-services/video"
)
