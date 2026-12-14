#!/usr/bin/env bash
set -eu
cd "$(dirname "${BASH_SOURCE[0]}")/.."
node tests/evidence.mjs
node tests/report.mjs
node tests/codex-protocol-report.test.mjs
node --check plugins/proof/scripts/evidence-report.cjs
