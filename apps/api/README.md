# WebCG API

Fastify와 PostgreSQL을 사용하는 중앙 API입니다. 인증·작업공간 권한, 그래픽과 자산,
큐시트·송출 프로젝트, 출력 클라이언트와 명령 결과를 관리합니다.

[전체 설치](../../docs/SETUP.md) 후 `corepack pnpm run dev:v2:local:api`로 실행합니다.
개별 서버 설정은 [.env.example](.env.example)을 참고하세요. 새 DB에 마이그레이션을
적용하는 명령은 `corepack pnpm run db:v2:migrate`입니다. 이 명령에는
`WEBCG_V2_DATABASE_URL` 환경변수가 필요합니다.

공개 HTTP 계약은 [docs/v2](../../docs/v2)에 있는 `*.openapi.json`입니다.
각 `contract:v2:*` 스크립트는 해당 계약을 재생성하며 `--check`는 차이만 검사합니다.

| 주요 기능 | 계약 |
| --- | --- |
| 그래픽 제작 | [authoring](../../docs/v2/authoring.openapi.json), [catalog](../../docs/v2/catalog.openapi.json) |
| 이미지·폰트 | [asset](../../docs/v2/asset.openapi.json) |
| 프로젝트·큐시트 | [project-workflow](../../docs/v2/project-workflow.openapi.json), [cue-workflow](../../docs/v2/cue-workflow.openapi.json) |
| 출력과 재생 | [playout-session](../../docs/v2/playout-session.openapi.json), [output-client](../../docs/v2/output-client.openapi.json) |
| 자동화 | [automation](../../docs/v2/automation.openapi.json) |
| 작업 결과·복구 | [operation](../../docs/v2/operation.openapi.json), [document](../../docs/v2/document.openapi.json) |

API 통합 테스트는 `corepack pnpm test:db:up` 후 `corepack pnpm test:api`로 실행합니다.
테스트는 별도 loopback DB만 허용하며 운영 DB로 대체하지 않습니다.
