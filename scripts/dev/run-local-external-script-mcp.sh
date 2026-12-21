#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="$ROOT_DIR/.env"
role="${1:-publish}"
environment="${2:-production}"
if [[ ! -f "$ENV_FILE" ]]; then
  echo "找不到 $ENV_FILE，請先建立本機 .env。" >&2
  exit 1
fi

# Keep unrelated credentials out of the child environment and the command line.
# shellcheck disable=SC1090
source "$ENV_FILE"
case "$environment:$role" in
  production:read) key="${MCP_READ_API_KEY:-}" ;;
  production:review) key="${MCP_REVIEW_API_KEY:-}" ;;
  production:publish) key="${MCP_LOCAL_API_KEY:-}" ;;
  dev:read) key="${MCP_DEV_READ_API_KEY:-}" ;;
  dev:review) key="${MCP_DEV_REVIEW_API_KEY:-}" ;;
  dev:publish) key="${MCP_DEV_LOCAL_API_KEY:-}" ;;
  *) echo "用法：$0 [read|review|publish] [production|dev]" >&2; exit 2 ;;
esac
if [[ -z "$key" || -z "${MCP_OWNER_ID:-}" ]]; then
  echo "請設定 $environment 的 $role 金鑰與 MCP_OWNER_ID。" >&2
  exit 1
fi
if [[ "$environment" == dev ]]; then
  WRITE_PROJECT_API_BASE_URL="https://api-dev-open-scripts.shawnup.com/api"
fi

while IFS= read -r name; do
  case "$name" in
    HOME|PATH|LANG|LC_*|TMPDIR|SSL_CERT_FILE|SSL_CERT_DIR) ;;
    *) export -n "$name" ;;
  esac
done < <(compgen -e)
export MCP_LOCAL_API_KEY="$key"
export WRITE_PROJECT_API_BASE_URL="${WRITE_PROJECT_API_BASE_URL:-}"
export PYTHONPATH="$ROOT_DIR/server"
PYTHON_BIN="$ROOT_DIR/server/venv/bin/python"
if [[ ! -x "$PYTHON_BIN" ]]; then
  PYTHON_BIN=python3
fi
exec "$PYTHON_BIN" "$ROOT_DIR/server/mcp_server/server.py"
