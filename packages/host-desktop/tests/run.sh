#!/usr/bin/env bash
# Every automated check of the desktop host, in order: the runtime's own
# tests, the platform adapter, the web-standard globals, the real scene
# against Chromium, then an app started through the host (input, text
# fields, services, requests, idle, closing), then images decoded at the
# size they are drawn at (tests/images), then requests that stall or are
# aborted and the HTTP cache (tests/network), then frame pacing, frames held
# out of sight, idle, the stats line and a wall of posters scrolling while
# it loads (tests/perf), then an app
# packaged, moved and run from its package, then accessibility and the
# services of the session bus, each on a bus of the test's own, then the
# window (its size at several display scales, cursors, Back, closing,
# reduced motion). Exits non-zero on the first failure.
#
#   bash tests/run.sh
#
# Windows open on a virtual display with software GL (set
# SOLID_DESKTOP_VIRTUAL=0 to use the real one). SOLID_DESKTOP_VIDEO_DRIVER
# names SDL's video driver: x11, the default, on that display; anything else
# (wayland) on the display the caller started, as CI's linux-wayland job
# does with a headless Weston, where xdotool (X11's) drives nothing. Needs
# the runtime built (native/README.md) and Playwright's Chromium.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)

bash "$here/../native/tests/run.sh"
node "$here/adapter/run.mjs"
node "$here/web/run.mjs"
node "$here/web/intl-run.mjs"

driver=${SOLID_DESKTOP_VIDEO_DRIVER:-x11}
virtual() {
  if [[ "$driver" != x11 ]]; then
    SDL_VIDEODRIVER=$driver LIBGL_ALWAYS_SOFTWARE=1 SOLID_DESKTOP_XDOTOOL=0 "$@"
  elif [[ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" || "${SOLID_DESKTOP_VIRTUAL:-1}" == 1 ]]; then
    SDL_VIDEODRIVER=x11 LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a -s "-screen 0 1280x720x24" "$@"
  else
    # On a real display the tests make their input up; nothing moves the
    # user's own pointer or types into their windows.
    SOLID_DESKTOP_XDOTOOL=0 "$@"
  fi
}
virtual node "$here/scene/run.mjs"
virtual node "$here/host/run.mjs"
virtual node "$here/images/run.mjs"
virtual node "$here/network/run.mjs"
virtual node "$here/perf/run.mjs"
# The scene's title bar: borderless creation, hit-test regions, real drags
# and resizes under a window manager, insets, and the fallbacks. It needs
# openbox (or SOLID_DESKTOP_WM) and xprop, so X11. CI runs it as its own
# step (SOLID_DESKTOP_SKIP_CHROME=1 here), so its result shows on its own.
if [[ "${SOLID_DESKTOP_SKIP_CHROME:-0}" != 1 && "$driver" == x11 ]]; then
  virtual node "$here/chrome/run.mjs"
fi
virtual node "$here/package/run.mjs"
virtual node "$here/a11y/run.mjs"
node "$here/services/run.mjs"
# It starts its own X servers, one per screen size and display scale, never
# on the caller's display; under another driver it says so and skips.
node "$here/window/run.mjs"
echo "desktop host tests passed"
