#!/usr/bin/env bash
# Integration test for strict-scan.sh against the real gitleaks binary. Offline. Run by CI
# (piece-04 workflow) and by hand: bash pieces/04-secrets-guard/strict/strict-scan.test.sh
# The credential is random text made for the run, in a throwaway repository. It is never printed.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
command -v gitleaks >/dev/null || { echo "gitleaks is not on PATH" >&2; exit 2; }
root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
secret="sk_live_$(LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c 24)"
failures=0

# new_repo NAME [BASE_FILE CONTENT]...: a repository with one base commit. Prints nothing.
new_repo() {
  repo="$root/$1"; shift
  mkdir -p "$repo/src" "$repo/tests"
  git -C "$repo" init --quiet --initial-branch=main
  echo 'export const hello = 1;' > "$repo/src/app.ts"
  while [ $# -gt 1 ]; do mkdir -p "$(dirname "$repo/$1")"; printf '%s\n' "$2" > "$repo/$1"; shift 2; done
  commit base
  base="$(git -C "$repo" rev-parse HEAD)"
}
commit() {
  git -C "$repo" add -A
  git -C "$repo" -c user.name=t -c user.email=t@example.invalid -c core.hooksPath=/dev/null \
    commit --quiet --allow-empty -m "$1"
}
# expect CODE DESCRIPTION [BASE]: run the strict scan in $repo and compare the exit code.
expect() {
  local want="$1" what="$2" from="${3:-$base}" got=0
  (cd "$repo" && bash "$here/strict-scan.sh" "$from" HEAD) >"$root/out.log" 2>&1 || got=$?
  if [ "$got" -eq "$want" ]; then echo "ok   $what (exit $got)"; else
    echo "FAIL $what: wanted exit $want, got $got"; sed "s/$secret/<redacted>/g" "$root/out.log"; failures=$((failures + 1)); fi
}
# The ordinary scan, as piece 04 runs it, for contrast: does plain gitleaks call this green?
plain_is_green() { (cd "$repo" && env -u GITLEAKS_CONFIG gitleaks git --no-banner --redact --exit-code 2 . >/dev/null 2>&1); }
expect_plain_green() {
  if plain_is_green; then echo "     (the ordinary scan is green here)"; else
    echo "FAIL $1: the ordinary scan was expected to be green"; failures=$((failures + 1)); fi
}

new_repo clean
echo 'export const bye = 2;' >> "$repo/src/app.ts"; commit change
expect 0 "a clean change passes"

new_repo plain
echo "const key = '$secret';" >> "$repo/src/app.ts"; commit change
expect 2 "an unsuppressed secret is found"

new_repo inline
echo "const key = '$secret'; // gitleaks:allow" >> "$repo/src/app.ts"; commit change
expect_plain_green "inline allow"
expect 2 "a secret behind a new inline gitleaks:allow is found"

new_repo in-tests
echo "const key = '$secret'; // gitleaks:allow" >> "$repo/tests/pay.test.ts"; commit change
expect 2 "the same under tests/ is found"

new_repo ignore-file
echo "const key = '$secret';" >> "$repo/src/app.ts"
echo 'src/app.ts:stripe-access-token:2' > "$repo/.gitleaksignore"; commit change
expect_plain_green "ignore file"
expect 2 "a secret named in a new .gitleaksignore is found"

new_repo config
echo "const key = '$secret';" >> "$repo/src/app.ts"
printf "[extend]\nuseDefault = true\n\n[allowlist]\npaths = ['''src/.*''']\n" > "$repo/.gitleaks.toml"; commit change
expect_plain_green "config allowlist"
expect 2 "a secret behind a new .gitleaks.toml allowlist is found"

new_repo no-rules
echo "const key = '$secret';" >> "$repo/src/app.ts"
echo 'title = "project rules"' > "$repo/.gitleaks.toml"; commit change
expect 2 "a secret behind a new rule-less .gitleaks.toml is found"

# Suppressions that were already in the repository before the change.
new_repo old-ignore .gitleaksignore 'src/app.ts:stripe-access-token:2'
echo "const key = '$secret';" >> "$repo/src/app.ts"; commit change
expect_plain_green "existing ignore entry"
expect 2 "a new secret on a line an existing .gitleaksignore entry names is found"

# The base config still applies, so a repository's reviewed allowlist keeps working.
new_repo base-config .gitleaks.toml "$(printf "[extend]\nuseDefault = true\n\n[allowlist]\npaths = ['''fixtures/.*''']")"
mkdir -p "$repo/fixtures"; echo "const key = '$secret';" > "$repo/fixtures/sample.ts"; commit change
expect 0 "a path the base config already allowlists stays allowed"

# Only the change is scanned: an old secret in history does not fail a later clean change.
new_repo history src/old.ts "const key = '$secret';"
echo 'export const bye = 2;' >> "$repo/src/app.ts"; commit change
expect 0 "a secret already in history before the base is not this change's finding"

new_repo empty
expect 3 "no commits to scan is not a pass"
expect 3 "a base that is not a commit hash is refused" "--config=/dev/null"
expect 3 "a base commit that does not exist is refused" "0123456789abcdef0123456789abcdef01234567"

echo
[ "$failures" -eq 0 ] && echo "strict-scan: all checks passed" || echo "strict-scan: $failures check(s) failed"
[ "$failures" -eq 0 ]
