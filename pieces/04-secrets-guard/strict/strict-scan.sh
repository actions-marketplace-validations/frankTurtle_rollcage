#!/usr/bin/env bash
# Strict secrets rescan: scan only the commits a change adds, with every way to silence gitleaks
# that the change itself could have used switched off.
#
#   strict-scan.sh BASE [HEAD]
#
# - Inline `gitleaks:allow` comments are ignored (--ignore-gitleaks-allow).
# - `.gitleaksignore` is not read at all (the scan runs on a bare copy of the history). Fingerprints of old findings name old commits, which are
#   not scanned here, so nothing legitimate is lost; a commit-less `file:rule:line` entry is the
#   kind an agent can write in advance.
# - The config is the one at BASE (or the gitleaks defaults if BASE has none), never the one the
#   change brings.
#
# Exit codes: 0 no leaks, 2 leaks found, 3 the scan could not be set up. Anything else is gitleaks
# failing. Only 0 means clean.
set -euo pipefail

base="${1:-}"
head="${2:-HEAD}"
commitish='^([0-9a-fA-F]{7,64}|HEAD)$'
if ! [[ "$base" =~ $commitish && "$head" =~ $commitish ]]; then
  echo "usage: strict-scan.sh BASE [HEAD]  (commit hashes, or HEAD)" >&2
  exit 3
fi
command -v gitleaks >/dev/null || { echo "strict-scan: gitleaks is not on PATH" >&2; exit 3; }
for rev in "$base" "$head"; do
  git rev-parse --verify --quiet "$rev^{commit}" >/dev/null || {
    echo "strict-scan: commit $rev not found (check out with fetch-depth: 0)" >&2
    exit 3
  }
done
# Nothing to scan is not "clean": the caller asked about a change and there is none.
if [ "$(git rev-list --count "$base..$head")" -eq 0 ]; then
  echo "strict-scan: no commits between $base and $head" >&2
  exit 3
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# gitleaks reads .gitleaksignore from the directory it scans, whatever --gitleaks-ignore-path says.
# A bare clone has the history and no working tree, so there is no such file for it to find.
base_sha="$(git rev-parse --verify "$base^{commit}")"
head_sha="$(git rev-parse --verify "$head^{commit}")"
git clone --quiet --bare --shared . "$tmp/repo.git"
git -C "$tmp/repo.git" cat-file -e "$head_sha^{commit}" 2>/dev/null ||
  git -C "$tmp/repo.git" fetch --quiet "$PWD" "$head_sha" 2>/dev/null || {
    echo "strict-scan: commit $head is not on a branch and could not be copied" >&2
    exit 3
  }
mkdir "$tmp/ignore"
: > "$tmp/ignore/.gitleaksignore"
if git cat-file -e "$base_sha:.gitleaks.toml" 2>/dev/null; then
  git show "$base_sha:.gitleaks.toml" > "$tmp/config.toml"
else
  printf '[extend]\nuseDefault = true\n' > "$tmp/config.toml"
fi

env -u GITLEAKS_CONFIG -u GITLEAKS_CONFIG_TOML gitleaks git --no-banner --redact --exit-code 2 \
  --ignore-gitleaks-allow \
  --config "$tmp/config.toml" \
  --gitleaks-ignore-path "$tmp/ignore" \
  --log-opts="$base_sha..$head_sha" "$tmp/repo.git"
