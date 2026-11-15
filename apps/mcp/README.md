# WebCG MCP

인증한 계정과 명시적으로 허용한 작업공간 범위에서 WebCG API를 사용하는 stdio 서버입니다.
실제 비밀번호·세션 토큰은 설정 예시에 포함하지 않습니다.

## 로컬 연결

[설치 안내](../../docs/SETUP.md)에 따라 API/Auth를 시작한 뒤 루트에서 실행합니다.

```sh
bash scripts/setup-mcp.sh --local-dev
```

이 명령은 터미널에서 로그인을 요청하고 API 연결을 확인한 다음, 로컬 연결 설정과
WebCG용 스킬 3개를 준비합니다. 생성된 `.agents/mcp_config.json`과 `.local/mcp/`는
Git에서 제외됩니다. 기존 연결 검사만 필요하면 `bash scripts/setup-mcp.sh --check`를 사용하세요.

다른 MCP 호스트에서는 `apps/mcp`를 작업 디렉터리로 하고
`node --import tsx src/stdio.ts`를 실행하도록 설정합니다. 필요한 변수:

| 변수 | 내용 |
| --- | --- |
| `WEBCG_MCP_API_ORIGIN` | API origin (예: `http://127.0.0.1:4280`) |
| `WEBCG_MCP_CREDENTIAL_FILE` | 로그인 세션 파일의 절대 경로 |
| `WEBCG_MCP_WORKSPACE_IDS` | 쉼표로 구분한 허용 작업공간 ID |
| `WEBCG_MCP_ALLOW_LOCAL_HTTP` | 로컬 개발에서만 `1` |
| `WEBCG_MCP_TOOLSET` | `read`, `basic`, `full` |

별도 로그인 CLI는 `corepack pnpm run login:v2:mcp`이며, 위 설정과 함께
`WEBCG_MCP_AUTH_ORIGIN`, `WEBCG_MCP_AUTH_PUBLIC_KEY`가 필요합니다.
비밀번호는 터미널에서 직접 입력합니다. 토큰을 코드나 공개 설정에 붙여 넣지 마세요.

자동화 실행 권한은 로그인 계정과 서버의 실제 권한 검사를 따릅니다. MCP 설정만으로
새 권한을 부여하지 않습니다. 도구의 데이터 구조는 `packages/contracts`와
[API 계약](../api/README.md)을 참고하세요.
