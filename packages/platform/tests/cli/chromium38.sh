#!/usr/bin/env bash
# Run a TV web app built for the oldest Chromium the CLI targets.
# chromium38.sh <dir> [--webgl] [--font <family>]: see legacy-tv-smoke.mjs.
# chromium38.sh --inspector [--client <file>]: the web-inspector client of
# `logs` and `screenshot` on its protocol 1.1 instead; see
# tv-inspector-smoke.mjs.
set -euo pipefail
dist=${1:?expected a legacy TV build or --inspector}
root=${RUNNER_TEMP:-/tmp}/solid-tv-chromium-290033
mkdir -p "$root/compat"
fetch() {
  local url=$1 hash=$2 file="$root/${1##*/}"
  if ! echo "$hash  $file" | sha256sum --check --status; then
    curl -fsSL --retry 3 --max-time 120 "$url" -o "$file.tmp"
    echo "$hash  $file.tmp" | sha256sum --check --status
    mv "$file.tmp" "$file"
  fi
}
fetch https://storage.googleapis.com/chromium-browser-snapshots/Linux_x64/290033/chrome-linux.zip f4043b8d200928f02631658235d8bfd2e4d66ff3a9ba3aa05559d764704dfa52
fetch https://deb.debian.org/debian/pool/main/d/dbus-glib/libdbus-glib-1-2_0.112-3_amd64.deb 1cddce2ec5231fcfc12eb9daaa5a99bcdbe69373bff5362d9e38e54153d552fd
fetch https://deb.debian.org/debian/pool/main/g/gconf/libgconf-2-4_3.2.6-8_amd64.deb 0fad57869b4074899625e2747afefbf32318224ede8e17c59d0ed2a703d0f095
fetch https://deb.debian.org/debian/pool/main/g/gtk+2.0/libgtk2.0-0_2.24.33-2+deb12u1_amd64.deb d1e9a26a5961748f220c5989c89516fead2a5054b80914f94c71c3fee6fdebe3
fetch https://archive.debian.org/debian/pool/main/u/udev/libudev0_175-7.2_amd64.deb a5391417fcb8e4ed3e89d82c4b60898beafd95e6a30085f66a6a4de75a239a4b
unzip -oq "$root/chrome-linux.zip" -d "$root"
# A .deb is an ar archive whose files are in data.tar.*: unpack it with
# binutils and tar rather than dpkg-deb, which only Debian-based systems have.
for lib in "$root"/*.deb; do
  members=$(mktemp -d)
  (cd "$members" && ar x "$lib")
  tar -xf "$members"/data.tar.* -C "$root/compat"
  rm -rf "$members"
done
export LD_LIBRARY_PATH="$root/compat/usr/lib/x86_64-linux-gnu:$root/compat/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
[[ "$("$root/chrome-linux/chrome" --version)" == 'Chromium 38.0.2125.0 '* ]]
if [[ $dist == --inspector ]]; then
  xvfb-run -a node "$(dirname "$0")/tv-inspector-smoke.mjs" "$root/chrome-linux/chrome" "${@:2}"
else
  xvfb-run -a node "$(dirname "$0")/legacy-tv-smoke.mjs" "$root/chrome-linux/chrome" "$dist" "${@:2}"
fi
