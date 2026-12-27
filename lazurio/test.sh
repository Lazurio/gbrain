#!/usr/bin/env bash
# Runs the tests of what the fork's code patches change, each file in a bun
# process of its own (as upstream's serial runner does), and fails when one
# fails. A file that fails beside others runs once more alone at the end, as
# upstream's runner does it: some tests measure real time, and a busy machine
# is not a defect. A file that fails alone too fails the run.
#
#   lazurio/test.sh [<n>/<m>] [--list]     (run it in the tree under test)
#
# The files are the patches' own tests (lazurio/patches.list) and every
# upstream unit test that imports a source a patch changes. src/cli/main.ts is
# left out of the second rule, since most of the suite imports it, and so are
# test/e2e and *.slow.test.ts, which need upstream's Postgres and hours.
# UNSTABLE names upstream tests that fail at random on the untouched upstream
# tag too: they say nothing about the patches. Drop a line when upstream fixes
# its test.
# <n>/<m> takes every m-th file, for a matrix of jobs. LAZURIO_TEST_POOL is how
# many files run at once (3), LAZURIO_TEST_TIMEOUT the seconds one may take
# (600).
set -euo pipefail
UNSTABLE='test/fix-wave-4-integration.test.ts' # X1 reads up_to_date for synced, v0.60.733.0
part=1/1; list=
for arg in "$@"; do
  case "$arg" in
    --list) list=1 ;;
    [1-9]*/[1-9]*) part=$arg ;;
    *) echo "usage: lazurio/test.sh [<n>/<m>] [--list]"; exit 2 ;;
  esac
done
paths=$({ grep -vE '^(#|$)' lazurio/patches.list || true; } | cut -f2 | tr ' ' '\n' | sort -u)
[ -n "$paths" ] || { echo "ok: 0 test files, the fork carries no patch"; exit 0; }
files=$({
  grep '^test/.*\.test\.ts$' <<< "$paths" || true
  grep '^src/' <<< "$paths" | grep -vxF src/cli/main.ts | while read -r path; do
    module=${path%.ts}
    grep -rlE "${module//./\\.}(\.ts|\.js)?['\"]" test --include='*.test.ts' || true
  done | grep -vE '^test/e2e/|\.slow\.test\.ts$' || true
} | sort -u | grep -vxF "$UNSTABLE" || true)
[ -n "$files" ] || { echo "FAIL: lazurio/patches.list leads to no test file"; exit 1; }
files=$(awk -v n="${part%/*}" -v m="${part#*/}" 'NR % m == n % m' <<< "$files")
[ -n "$files" ] || { echo "ok: 0 test files in part $part"; exit 0; }
[ -z "$list" ] || { echo "$files"; exit 0; }

# No database and no ambient brain: a test that needs Postgres skips itself.
unset DATABASE_URL GBRAIN_DATABASE_URL
export AGENT=0 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=false
# Upstream's schema snapshot, so a file does not replay every migration;
# without it the tests only take longer.
if bun run build:pglite-snapshot > /dev/null 2>&1; then
  export GBRAIN_PGLITE_SNAPSHOT=test/fixtures/pglite-snapshot.tar
fi
logs=$(mktemp -d "${TMPDIR:-/tmp}/gbrain-lazurio-test.XXXXXX")
trap 'rm -rf "$logs"' EXIT
export logs
one() {
  local log start=$SECONDS code=0
  log=$logs/$(tr / _ <<< "$1")
  timeout -k 10 "${LAZURIO_TEST_TIMEOUT:-600}" bun test --timeout=60000 --max-concurrency=1 "./$1" > "$log" 2>&1 || code=$?
  if [ "$code" = 0 ]; then echo "ok   $1 ($((SECONDS - start)) s)"; else
    # One write, so parallel files do not interleave.
    printf '%s\n' "$2 $1 (exit $code, $((SECONDS - start)) s)
$(grep -nE '^\(fail\)|^error:' "$log" | head -n 20)
$(tail -n 60 "$log")"
    echo "$1" >> "$logs/$2"
  fi
}
export -f one
xargs -P "${LAZURIO_TEST_POOL:-3}" -I{} bash -c 'one "$1" RETRY' _ {} <<< "$files"
count=$(wc -l <<< "$files")
if [ -s "$logs/RETRY" ]; then
  echo "$(wc -l < "$logs/RETRY") of $count files failed beside others; each runs once more alone:"
  while read -r file; do one "$file" FAIL < /dev/null; done < <(sort "$logs/RETRY")
fi
if [ -s "$logs/FAIL" ]; then echo "FAIL: $(wc -l < "$logs/FAIL") of $count files in part $part:"; cat "$logs/FAIL"; exit 1; fi
echo "ok: $count test files, part $part"
