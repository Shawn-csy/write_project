#!/usr/bin/env bash
set -euo pipefail
exec bash "$(dirname "${BASH_SOURCE[0]}")/run-local-external-script-mcp.sh" "${1:-publish}" dev
