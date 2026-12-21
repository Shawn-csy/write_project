#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="${WP_DEV_ROOT:-$(cd "$here/../.." && pwd)}"
exec docker compose --project-directory "$root" -p write_project_dev \
  -f "$root/docker-compose.dev-api-8891.yml" \
  -f "$here/stack.yml" "$@"
