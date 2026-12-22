#!/usr/bin/env bash
# Software factory demo. Usage: demo.sh [all|run|injection|receipt|evidence]. Offline and deterministic.
set -u
cd "$(dirname "$0")/.."
STAGE="all"
for arg in "$@"; do [ "$arg" = "--" ] || STAGE="$arg"; done
exec pnpm --silent exec tsx demo/demo.ts "$STAGE"
