#!/usr/bin/env bash
set -euo pipefail
WEBCG_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ $# -eq 0 ]]; then
  set -- --check
fi
exec python3 "$WEBCG_ROOT/scripts/start-services.py" "$@"
