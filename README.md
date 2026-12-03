# WebCg-k

웹에서 방송 그래픽을 만들고, 큐시트와 송출 프로젝트로 구성하여 독립 렌더러에서 재생하는 시스템입니다. 그래픽·폰트·이미지를 출력 PC에 미리 동기화하는 로컬 클라이언트를 포함합니다.

**Apache-2.0**으로 제공합니다. 외부 폰트와 구성요소에는 각 원래 라이선스가 적용됩니다. [LICENSE](LICENSE) · [제3자 고지](THIRD_PARTY_NOTICES.md)

## 구성

| 경로 | 역할 |
| --- | --- |
| `apps/studio` | 그래픽 편집, 라이브러리, 큐시트, 송출 오퍼레이터 화면, AI 라이브 퀵 스튜디오(`/live-studio/`) |
| `apps/api` | 인증·권한 검사, 데이터와 자산 관리, 송출 명령 및 결과 기록, 실시간 OBS 투명 출력 릴레이 |
| `apps/renderer` | 독립 HTML/Scene 출력 화면 및 라이브 퀵 스튜디오 투명 오버레이(`?output=live-studio`) |
| `apps/output-client` | 출력 PC의 자산 동기화·캐시·로컬 재생 연결 |
| `apps/mcp` | 허용된 계정·작업공간으로 접속하는 MCP 서버 |
| `packages/contracts`, `packages/scene` | 데이터 규격, 검증, 공통 그래픽 실행 코드 |

중앙 API와 PostgreSQL은 계속 필요합니다. 출력 클라이언트는 중앙 원본을 동기화해 로컬 파일과 SQLite에 보관합니다. 준비된 그래픽의 TAKE는 같은 PC의 로컬 클라이언트로 전달하고, 중앙 서버에는 결과를 확인·기록합니다. 자세한 흐름은 [구조 설명](docs/ARCHITECTURE.md)을 참고하세요.

## 처음 실행하기

필수: **Node 22.23.4 이상 23 미만**, **Corepack / pnpm 10.34.9**, **Docker Engine + Compose v2**. Linux/WSL2 개발 환경 기준입니다.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm exec playwright install chromium
corepack pnpm dev
```

`dev`는 새 개발용 DB/Auth를 준비하고 API·Studio·렌더러를 함께 시작합니다. Linux에서 Chromium 실행에 시스템 라이브러리가 부족하면 `corepack pnpm exec playwright install --with-deps chromium`을 실행하세요.

- Studio: <http://127.0.0.1:5278/login/>
- API: <http://127.0.0.1:4280>
- 렌더러: <http://127.0.0.1:5277/>
- 처음 생성한 로컬 계정: `.local/v2/login.txt` (설치마다 무작위 비밀번호)

기본 `dev`는 빈 로컬 작업공간과 개발 전용 계정으로 시작합니다. 뉴스7·로켓·화재·폭우 자료를 함께 시작하려면 아래의 `./start-seed.sh`를 사용하세요. 시연 데이터에는 기존 비밀번호·토큰·출력 연결을 포함하지 않습니다.

`Ctrl+C`로 앱을 종료해도 DB/Auth와 데이터는 유지됩니다. `corepack pnpm local:stop`으로 이 공개본의 DB/Auth를 정지할 수 있습니다. [설치와 설정](docs/SETUP.md)에서 포트, 빌드, 외부 Auth 설정을 설명합니다.

서비스를 백그라운드에서 실행하고 점검하려면 `./start-dev.sh`와
`./scripts/check-services.sh`를 사용하세요. 정지·재시작·JSON 상태 조회는
[서비스 관리 안내](scripts/README-SERVICES.md)에 정리했습니다.

## 로컬 출력 클라이언트

중앙 렌더러 경로가 기본입니다. 출력 클라이언트 등록·키 발급·프로젝트 할당 후 별도로 실행합니다. [출력 클라이언트 설정](apps/output-client/README.md)을 참고하세요. 이 버전은 **동일 PC의 브라우저와 로컬 클라이언트** 연결을 대상으로 합니다. CasparCG·DeckLink 매핑과 물리 SDI 출력은 포함된 완성 기능으로 보장하지 않습니다.

## 개발과 검증

```sh
corepack pnpm check             # 공개 파일 검사, 타입, 코드 스타일, OpenAPI 일치
corepack pnpm test              # 단위 테스트
corepack pnpm build             # Studio와 렌더러 빌드
corepack pnpm test:db:up         # 별도 테스트 DB
corepack pnpm test:api           # API 통합 테스트
corepack pnpm test:db:stop
```

개발 서버를 실행한 상태에서 `corepack pnpm smoke:local`로 로컬 로그인·대시보드 새로고침·
독립 렌더러와 API 프록시를 확인할 수 있습니다. 결과와 캡처는 Git에서 제외된
`.local/public-smoke/`에 저장됩니다. 테스트와 MCP 설정 도구에는 Python 3.10 이상도 필요합니다.

[기여 안내](CONTRIBUTING.md) · [보안 보고](SECURITY.md) · [API 계약](apps/api/README.md) · [MCP 연결](apps/mcp/README.md) · [이번 공개본의 검증 범위](docs/VALIDATION.md) · [에디터·워크플로우 ADR](docs/EDITOR-WORKFLOW-ADR.md) · [라이브 퀵 스튜디오 ADR](docs/CREATOR-LIVE-ADR.md)

이 공개본은 검증된 로컬 송출 개발본의 소스를 독립적으로 정리한 것입니다. 기존 Git 이력·원격 저장소 설정·운영 시드·발표 자료·개인 설정은 가져오지 않았습니다. 기준 소스와 제외 범위는 [SOURCE.json](docs/SOURCE.json)에 기록했습니다.

## 뉴스7·HTML 시연 환경

최신 KBS 뉴스7 자료와 좌하단 로고, 누리호·화재·폭우 예제는
[통합 start-seed](infra/start-seed/README.md)로 설치합니다. CNN·BBC 자료는 제외했습니다.

```sh
./start-seed.sh
./scripts/check-services.sh
```

로그인은 `.local/v2/login.txt`를 확인하세요.
`./reset-local.sh`는 삭제 대상을 미리 보여주며,
`./reset-local.sh --confirm WebCg-k`는 이 폴더의 로컬 계정·DB·자산을 전체 초기화합니다.
소스·시드·예제는 보존합니다.
