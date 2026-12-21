#!/usr/bin/env bash
# This launcher deliberately does not read the project's .env.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [[ "${MCP_AGENT_TOKEN:-}" != wpa_* ]]; then
  echo "請由用戶端的秘密管理功能提供 MCP_AGENT_TOKEN。" >&2
  exit 1
fi
while IFS= read -r name; do
  case "$name" in
    HOME|PATH|LANG|LC_*|TMPDIR|SSL_CERT_FILE|SSL_CERT_DIR) ;;
    *) export -n "$name" ;;
  esac
done < <(compgen -e)
export MCP_LOCAL_API_KEY="$MCP_AGENT_TOKEN"
export WRITE_PROJECT_API_BASE_URL="${WRITE_PROJECT_API_BASE_URL:-}"
python_bin="$root/server/venv/bin/python"
[[ -x "$python_bin" ]] || python_bin=python3
exec "$python_bin" "$root/server/mcp_server/server.py"
