#!/usr/bin/env bash
# Password entry is delegated to the existing interactive login CLI.
set +x
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

case "${1:-}" in
  -h|--help)
    cat <<'HELP'
WebCG Antigravity CLI 연결 설정
  bash scripts/setup-mcp.sh               로그인·연결 검사 후 프로젝트 설정 저장
  bash scripts/setup-mcp.sh --local-dev   로컬 개발 Auth의 public key 자동 생성
  bash scripts/setup-mcp.sh --login       기존 연결의 토큰 재발급·연결 검사
  bash scripts/setup-mcp.sh --check       기존 연결 검사만 실행 (읽기 전용)
  bash scripts/setup-mcp.sh --profile disaster --login     전용 계정 재로그인
  bash scripts/setup-mcp.sh --profile disaster --activate  연결 검사 후 이 계정으로 전환
  bash scripts/setup-mcp.sh --profile automation --activate --toolset basic
  --toolset read|basic|full   조회5개 / 기본6개 / 전체33개 (새 연결 기본: basic)
  --workspace /path/to/work  해당 폴더에 MCP 설정과 WebCG 스킬3개를 함께 설치

Node 22.23.4 이상 23 미만, Corepack/pnpm 10.34.9, 설치된 저장소 의존성이 필요합니다.
API/Auth는 미리 실행하세요. 비밀번호는 터미널에서 직접 입력하며 자동 수집하지 않습니다.
HELP
    exit 0 ;;
esac
# Mode/profile validation is shared with the TypeScript setup CLI.

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]] || ! "$NODE_BIN" -e '
  const required = require(process.argv[1]).engines.node.match(/^>=(\d+)\.(\d+)\.(\d+) <(\d+)$/);
  const current = process.versions.node.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!required || !current) process.exit(1);
  const [major, minor, patch] = current.slice(1).map(Number);
  const [minMajor, minMinor, minPatch, upper] = required.slice(1).map(Number);
  process.exit(major < upper && (major > minMajor || major === minMajor && (minor > minMinor || minor === minMinor && patch >= minPatch)) ? 0 : 1);
' "$REPO_ROOT/package.json"; then
  echo 'Node 22.23.4 이상 23 미만을 설치한 뒤 다시 실행하세요.' >&2
  exit 1
fi
if ! command -v corepack >/dev/null 2>&1; then
  echo 'Corepack이 필요합니다. 저장소 개발 환경의 Corepack/pnpm을 준비하세요.' >&2
  exit 1
fi
cd "$REPO_ROOT"
if ! PNPM_VERSION="$(COREPACK_ENABLE_NETWORK=0 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm --version 2>/dev/null)" || [[ "$PNPM_VERSION" != 10.34.9 ]]; then
  echo 'pnpm 10.34.9가 필요합니다. corepack prepare pnpm@10.34.9 --activate 실행 후 다시 시도하세요.' >&2
  exit 1
fi
cd "$REPO_ROOT/apps/mcp"
if ! "$NODE_BIN" --import tsx --input-type=module -e 'await import("./src/config.ts"); await import("./src/login.ts"); await import("@modelcontextprotocol/client/stdio"); await import("@modelcontextprotocol/server/stdio")' >/dev/null 2>&1; then
  echo '저장소 의존성을 불러올 수 없습니다. 저장소 루트에서 corepack pnpm install --frozen-lockfile을 실행하세요.' >&2
  exit 1
fi
if ! command -v agy >/dev/null 2>&1; then
  echo '안내: agy가 PATH에 없습니다. 설정 후 Antigravity CLI를 설치하거나 PATH를 확인하세요.' >&2
fi
exec "$NODE_BIN" --import tsx src/setup-cli.ts "$@"
