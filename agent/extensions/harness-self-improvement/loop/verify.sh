#!/usr/bin/env bash
# The harness-self-improvement extension's full behavioral baseline in one
# command (see GOVERNANCE.md). Exits non-zero on the first failing gate, so
# a refactor round is only "done" when this is green:
#
#   bun run loop/verify.sh
set -euo pipefail
EXT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXTENSIONS_DIR="$(dirname "$EXT_DIR")"

step() { printf '\n== %s ==\n' "$1"; }

step "1/6 suite tasks valid"
(cd "$EXT_DIR" && bun run loop/lib/suite.ts validate)

step "2/6 bun test loop/lib/"
(cd "$EXT_DIR" && bun test loop/lib/)

step "3/6 driver selftest"
(cd "$EXT_DIR" && bun run loop/driver.ts selftest)

step "4/6 apply/revert E2E"
(cd "$EXT_DIR" && bun run loop/apply-test.ts)

step "5/6 eslint (this extension only; other extensions are not gated here)"
(cd "$EXTENSIONS_DIR" && bunx eslint harness-self-improvement)

step "6/6 tsc (extensions project)"
(cd "$EXTENSIONS_DIR" && bunx tsc --noEmit -p .)

printf '\nverify: ALL GREEN\n'
