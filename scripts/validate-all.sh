#!/bin/sh
# Runs every validator plus the repository hygiene scan. Exit 1 if any fails.
# With EXTRA_CHECKS_DIR=<dir>, also runs <dir>/validate.mjs against this checkout.
set -u
cd "$(dirname "$0")/.."
status=0
./chatgpt/build.sh || status=1
node cursor-grok-bot/validate.mjs || status=1
node meta-muse/validate.mjs || status=1
node scripts/hygiene.mjs || status=1
if [ -n "${EXTRA_CHECKS_DIR:-}" ]; then
  if [ -f "$EXTRA_CHECKS_DIR/validate.mjs" ]; then
    node "$EXTRA_CHECKS_DIR/validate.mjs" "$(pwd)" || status=1
  else
    echo "EXTRA_CHECKS_DIR is set, but $EXTRA_CHECKS_DIR/validate.mjs doesn't exist" >&2
    status=1
  fi
fi
if [ "$status" -eq 0 ]; then echo "ALL VALIDATORS PASS"; else echo "VALIDATION FAILED"; fi
exit "$status"
