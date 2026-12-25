#!/usr/bin/env bash
# Runs the runtime's own tests: scripts it executes and judges itself, plus
# checks here of what it prints and how it exits. Tests with a window need a
# display; on Linux they run in a virtual framebuffer with software GL unless
# SOLID_DESKTOP_VIRTUAL=0 asks for the real one. SOLID_DESKTOP_VIDEO_DRIVER
# names SDL's video driver on Linux: x11 (the default) on that framebuffer;
# anything else, such as wayland, on the display the caller started (CI's
# headless Weston), with software GL. SOLID_DESKTOP_HEADLESS_ONLY=1 skips the
# window tests when they run separately with ANGLE.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# Git Bash and MSYS on Windows report MINGW*/MSYS*; the executable ends .exe.
system=$(uname -s)
case "$system" in
  MINGW*|MSYS*|CYGWIN*) exe=solid-desktop.exe ;;
  *) exe=solid-desktop ;;
esac
bin="${1:-$here/../target/release/$exe}"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

driver=${SOLID_DESKTOP_VIDEO_DRIVER:-x11}
windowed() {
  case "$system" in
    Linux*)
      if [[ "$driver" != x11 ]]; then
        SDL_VIDEODRIVER=$driver LIBGL_ALWAYS_SOFTWARE=1 "$@"
      elif [[ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" || "${SOLID_DESKTOP_VIRTUAL:-1}" == 1 ]]; then
        SDL_VIDEODRIVER=x11 LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a -s "-screen 0 1280x720x24" "$@"
      else
        "$@"
      fi
      ;;
    # macOS and Windows runners have a window server of their own and no
    # xvfb. Supply EGL and GLES libraries to run with ANGLE there.
    *) "$@" ;;
  esac
}
fail() {
  echo "FAILED: $1" >&2
  exit 1
}
expect() {
  grep -qE -- "$2" "$1" || { cat "$1" >&2; fail "expected /$2/ in the output above"; }
}

"$bin" --headless "$here/timers.js"
"$bin" --headless "$here/images.js"

# Memory handed to JavaScript is memory the collector counts or frees at
# once: loops of large buffers stay near one buffer's worth. It reads the
# process's resident size from /proc.
case "$system" in
  Linux*)
    head -c 16777216 /dev/urandom >"$scratch/16mb.bin"
    "$bin" --headless "$here/memory.js" read "$scratch/16mb.bin"
    "$bin" --headless "$here/memory.js" decode
    "$bin" --headless "$here/memory.js" copy
    "$bin" --headless "$here/memory.js" photos
    "$bin" --headless "$here/memory.js" cancel
    ;;
esac

# Errors a running script makes are reported with their stacks and do not
# end it; output goes to the stream it belongs on.
"$bin" --headless "$here/errors.js" >"$scratch/out" 2>"$scratch/err"
expect "$scratch/out" '^to standard output \{"answer":42\}$'
expect "$scratch/err" '^to standard error$'
expect "$scratch/err" '^Uncaught Error: thrown in a timer$'
expect "$scratch/err" 'at inATimer \(.*errors\.js:[0-9]+'
expect "$scratch/err" '^Uncaught TypeError: .*null'
expect "$scratch/err" 'at inAFrame \(.*errors\.js:[0-9]+'
expect "$scratch/err" '^Unhandled promise rejection: TypeError: rejected and never handled$'
expect "$scratch/err" 'at rejecting \(.*errors\.js:[0-9]+'
if grep -q 'handled late' "$scratch/err"; then fail "a handled rejection was reported"; fi

# A script that cannot start is fatal.
status=0
"$bin" --headless "$here/fatal.js" 2>"$scratch/err" || status=$?
[[ $status == 1 ]] || fail "a script that throws at start exited with $status, not 1"
expect "$scratch/err" '^Uncaught RangeError: cannot start$'
expect "$scratch/err" 'at start \(.*fatal\.js:[0-9]+'

# Bytecode: the same script compiled runs the same; bytes that are neither
# source nor bytecode this engine reads fail loudly.
"$bin" --compile "$here/timers.js" "$scratch/timers.hbc"
"$bin" --headless "$scratch/timers.hbc"
head -c 64 "$scratch/timers.hbc" >"$scratch/truncated.hbc"
status=0
"$bin" --headless "$scratch/truncated.hbc" 2>"$scratch/err" || status=$?
[[ $status == 1 ]] || fail "truncated bytecode exited with $status, not 1"
status=0
"$bin" --compile "$here/run.sh" "$scratch/never.hbc" 2>"$scratch/err" || status=$?
[[ $status == 1 && ! -e "$scratch/never.hbc" ]] || fail "compiling a file that is not JavaScript did not fail"

# SOLID_DESKTOP_STATS=1: a SOLID_STATS line on SIGUSR1 (Unix), covering the
# time since the previous one, and one as the process exits. Without the
# variable there is none, and SIGUSR1 is left alone.
"$bin" --headless "$here/stats.js" >"$scratch/out"
if grep -q SOLID_STATS "$scratch/out"; then fail "stats were printed without SOLID_DESKTOP_STATS"; fi
case "$system" in
  MINGW*|MSYS*|CYGWIN*)
    SOLID_DESKTOP_STATS=1 "$bin" --headless "$here/stats.js" >"$scratch/out"
    expect "$scratch/out" '^SOLID_STATS \{"ms":[0-9.]+,"wakeups":[0-9]+,"frames":5,"presents":0,'
    ;;
  *)
    SOLID_DESKTOP_STATS=1 "$bin" --headless "$here/stats.js" >"$scratch/out" &
    for _ in $(seq 500); do
      grep -q '^five frames$' "$scratch/out" && break
      sleep 0.01
    done
    kill -USR1 $! || fail "the runtime ended before SIGUSR1: $(cat "$scratch/out")"
    wait $! || fail "SIGUSR1 ended the runtime (status $?)"
    [[ $(grep -c '^SOLID_STATS ' "$scratch/out") == 2 ]] || { cat "$scratch/out" >&2; fail "expected two SOLID_STATS lines"; }
    expect "$scratch/out" '^SOLID_STATS \{"ms":[0-9.]+,"wakeups":[0-9]+,"frames":5,"presents":0,"missed":[0-9]+,"periodMs":16.67,"intervalMs":\{"count":4,'
    # The second line starts where the first ended: no frames after them.
    expect "$scratch/out" '^SOLID_STATS \{"ms":[0-9.]+,"wakeups":[0-9]+,"frames":0,"presents":0,'
    ;;
esac

# The build says where it came from: a commit, or `unknown` without git.
"$bin" --version >"$scratch/out"
expect "$scratch/out" '^solid-desktop [0-9]+\.[0-9]+\.[0-9]+ ([0-9a-f]{12}|unknown)$'
# Without a display: diagnostics starts SDL's video, and here it need not.
env -u DISPLAY -u WAYLAND_DISPLAY "$bin" --diagnostics >"$scratch/out"
expect "$scratch/out" '^commit ([0-9a-f]{12}|unknown)$'

if [[ "${SOLID_DESKTOP_HEADLESS_ONLY:-0}" != 1 ]]; then
  windowed "$bin" "$here/first-frame.js"
  windowed "$bin" "$here/gl-binding.js"
fi
echo "desktop runtime tests passed"
