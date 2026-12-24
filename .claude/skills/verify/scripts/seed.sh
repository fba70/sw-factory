#!/bin/sh
# Fills the current run with varied state by running checks in sequence: a disabled repository,
# jobs waiting on a question, a stopped (failed) job, and turns with spend.
#   seed.sh                    the default checks below
#   SEED_CHECKS="new-job takeover" seed.sh
# A check that fails is skipped and named in the summary. Exits 1 only when every check failed.
set -eu
. "$(dirname "$0")/lib.sh"
require_run

CHECKS=${SEED_CHECKS:-"repositories new-job jobs-list takeover spend-page"}
CHECKS_DIR="$REPO_ROOT/.claude/skills/verify/checks"
mkdir -p "$RUN_DIR/logs"

for check in $CHECKS; do
  [ -f "$CHECKS_DIR/$check.ts" ] || die "no check named $check under $CHECKS_DIR"
done

passed=""
failed=""
for check in $CHECKS; do
  log="$RUN_DIR/logs/seed-$check.log"
  printf 'seed: %s ... ' "$check"
  if (cd "$REPO_ROOT" && env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" USER="${USER:-}" VERIFY_RUN_DIR="$RUN_DIR" bun "$CHECKS_DIR/$check.ts") >"$log" 2>&1; then
    echo ok
    passed="$passed $check"
  else
    echo "failed, see $log"
    failed="$failed $check"
  fi
done

echo
echo "seed: passed:${passed:- none}"
echo "seed: failed:${failed:- none}"
psql_run -q -c "select stage, count(*) as jobs from jobs group by stage order by stage"
[ -n "$passed" ]
