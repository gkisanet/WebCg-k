# 실행과 서비스 점검

Linux/WSL2의 Python 3.10 이상, `ss`(iproute2), Node·pnpm·Docker Compose가 필요합니다.
스크립트 위치에서 저장소 루트를 계산하므로 폴더 이름이나 실행한 터미널 위치가 달라도
현재 공개본을 대상으로 동작합니다.

```sh
corepack pnpm install --frozen-lockfile
./start-dev.sh                         # DB/Auth 준비 후 API·Studio·렌더러 백그라운드 실행
./scripts/check-services.sh            # 환경·DB 마이그레이션·서비스 종합 점검
./scripts/check-services.sh --status   # 서비스 상태만 표시
./scripts/check-services.sh --json     # 자동화용 결과, ready=true이면 정상
```

처음에는 `.local/v2/` 설정과 새 개발 계정을 준비합니다. 이미 생성된 설정·비밀번호·
DB 데이터는 재사용합니다. 의존성을 자동 설치하거나 기존 설정을 덮어쓰지는 않습니다.
로그인 주소는 `http://127.0.0.1:5278/login/`, 계정은 `.local/v2/login.txt`에서 확인하세요.
일반 상태 출력이나 JSON에는 비밀번호를 넣지 않습니다.

| 명령 | 동작 |
| --- | --- |
| `corepack pnpm services:start` | 필수 서비스 시작, 이미 정상 실행 중이면 유지 |
| `corepack pnpm services:status` | 포트·HTTP 응답·PID 확인 |
| `corepack pnpm services:check` | 환경·DB 스키마·서비스 종합 점검 |
| `corepack pnpm services:restart` | 환경 확인 후 이 폴더의 앱 재시작 |
| `corepack pnpm services:stop` | 앱과 Docker DB/Auth 정지, 데이터·볼륨 보존 |
| `python3 scripts/start-services.py --stop` | 앱만 정지, DB/Auth 유지 |
| `python3 scripts/start-services.py --start-all` | Reference UI도 시작 |
| `python3 scripts/start-services.py --status --watch` | 2초 주기로 상태 갱신, Ctrl+C로 조회 종료 |
| `python3 scripts/start-services.py --check-env` | Node/pnpm/Docker·설정·설치된 lockfile 확인 |
| `python3 scripts/start-services.py --check-mig` | 마이그레이션 적용 여부·체크섬 확인 |
| `python3 scripts/start-services.py --migrate` | 이 공개본의 개발 DB에 누락 마이그레이션 적용 |
| `corepack pnpm test:services` | 서비스 관리자 회귀 테스트 |

일회 조회는 정상일 때 종료 코드 0, 중지·HTTP 비정상·환경 문제 등이 있으면 1을 반환합니다.
`--json`은 조회용이며 시작·정지 명령과 함께 사용할 수 없습니다. 기본 서비스 포트는
DB `56442`, Auth `56441`, API `4280`, Studio `5278`, renderer `5277`이며,
선택 Reference UI는 `5280`입니다.

API는 인증 없이 `/api/v2/session`에 요청했을 때의 정상 거절 응답(401)을 확인합니다.
기동 준비 중인 503이나 다른 응답을 정상으로 표시하지 않습니다. DB는 TCP 상태와
마이그레이션 조회를 함께 확인합니다. 다른 폴더의 프로세스·Docker 프로젝트 또는 PID를
확인할 수 없는 프로세스는 종료하지 않습니다. 원래 개발 저장소의 DB 포트로도 마이그레이션하지 않습니다.

로그는 `.local/services/api.log`, `studio.log`, `renderer.log`, `reference.log`에 저장됩니다.
`start-dev.sh`로 시작하면 터미널을 닫아도 계속 실행합니다. 정지는 위 관리 명령을 사용하세요.
기존 `corepack pnpm dev`는 터미널에서 실행하며 Ctrl+C로 앱을 종료하는 방식으로 유지됩니다.

이 검사는 개발 서비스의 동작 상태를 확인합니다. 로컬 출력 클라이언트는
[별도 등록·설정](../apps/output-client/README.md) 후 실행하며, 자산 준비·실제 TAKE·
CasparCG/DeckLink 출력은 이 상태 표시만으로 검증되지 않습니다.

## 시연 자료 설치·전체 초기화

뉴스7과 최신 HTML 예제는 `./start-seed.sh`로 설치합니다.
`./reset-local.sh`는 대상 확인만 하고, `./reset-local.sh --confirm WebCg-k`는
현재 공개본의 로컬 자료 전체를 삭제합니다. `services:stop`은 데이터를 보존합니다.
상세 범위와 계정 안내: [통합 시드](../infra/start-seed/README.md).
