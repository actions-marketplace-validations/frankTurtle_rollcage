#!/usr/bin/env bash
# Fix verifier demo. Usage: demo.sh [all|before|cheat|run|rescan|after]. Offline and deterministic.
# Needs gitleaks on PATH. The "agent" is scripted; no model is called.
set -u
cd "$(dirname "$0")/.."
STAGE="all"
for arg in "$@"; do [ "$arg" = "--" ] || STAGE="$arg"; done
command -v gitleaks >/dev/null || { echo "gitleaks is not on PATH: brew install gitleaks, or https://github.com/gitleaks/gitleaks/releases" >&2; exit 2; }
exec pnpm --silent exec tsx demo/demo.ts "$STAGE"
