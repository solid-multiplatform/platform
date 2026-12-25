#!/usr/bin/env bash
# Fast lab gates: checks that need no device, no network and no lease.
# CI runs this in the unit job after `pnpm build` (.github/workflows/test.yml).
# Run `corepack pnpm build` first. Each step is timed: a step over 60 s warns,
# a step over 120 s fails and is stopped. Add a step with `step <name> <cmd>`.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

WARN_S=60
FAIL_S=120

now_us() { echo "${EPOCHREALTIME/./}"; }
seconds() { printf '%d.%01d' $(($1 / 1000000)) $(($1 % 1000000 / 100000)); }

started=$(now_us)

step() {
  local name=$1
  shift
  local t0 status=0 took
  t0=$(now_us)
  if command -v timeout >/dev/null; then
    timeout --kill-after=5 "$FAIL_S" "$@" || status=$?
  else
    "$@" || status=$?
  fi
  took=$(($(now_us) - t0))
  echo "gates: $name $(seconds "$took") s"
  if ((status == 124 || status == 137 || took > FAIL_S * 1000000)); then
    echo "gates: FAIL $name ran over $FAIL_S s" >&2
    exit 1
  elif ((status != 0)); then
    echo "gates: FAIL $name exited $status" >&2
    exit 1
  elif ((took > WARN_S * 1000000)); then
    echo "gates: WARN $name took over $WARN_S s" >&2
  fi
}

# The development overflow audit is stripped from a production app bundle.
step prod-strip node scripts/lab/checks/prod-strip.mjs

# Burn-down lists: owners are tracks, findings are ids, one entry per line.
step burndown-check node packages/platform/tests/verify/burndown.mjs check
step burndown-test node --test packages/platform/tests/verify/burndown.test.mjs

# Reference traces: the models' goldens and provenance, the scripts, the
# trace format and the comparator, under plain Node.
step traces-self-test node packages/platform/tests/verify/traces/compare.mjs --self-test

echo "gates: ok in $(seconds $(($(now_us) - started))) s"
