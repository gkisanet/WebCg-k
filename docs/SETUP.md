# 설치와 실행

## 개발 환경

루트에서 `corepack pnpm install --frozen-lockfile`을 실행합니다. Node 버전은
`.node-version`, pnpm 버전은 `package.json`에 고정되어 있습니다. Chromium은
HTML 검증·썸네일과 브라우저 테스트에 사용됩니다.

```sh
corepack pnpm exec playwright install chromium
corepack pnpm dev
```

단계를 나누어 실행하려면:

```sh
corepack pnpm local:setup
# 아래 세 명령은 각각 별도 터미널에서 실행
corepack pnpm run dev:v2:local:api
corepack pnpm run dev:v2:local:studio
corepack pnpm run dev:v2:renderer
```

`prepare`는 비밀번호·JWT 서명키를 새로 생성하여 `.local/v2/`에 저장합니다.
기존 설정이 다르면 자동 덮어쓰기를 거절합니다. `provision`은 마이그레이션과
개발용 editor/viewer 계정·작업공간을 준비하며 기존 비밀번호를 재설정하지 않습니다.
계정 정보는 `.local/v2/login.txt`에서 확인하세요. 이 파일과 `.env.local`은 Git에서 제외됩니다.

| 서비스 | 기본 주소/포트 |
| --- | --- |
| Studio | `http://127.0.0.1:5278` |
| API | `http://127.0.0.1:4280` |
| Renderer | `http://127.0.0.1:5277` |
| Auth gateway | `http://127.0.0.1:56441` |
| 개발 PostgreSQL | `127.0.0.1:56442` |
| 테스트 PostgreSQL | `127.0.0.1:56437` |
| 선택적 output-client | `http://127.0.0.1:4617` |
| 합성 UI reference | `http://127.0.0.1:5280` |

Compose 프로젝트는 개발 `webcg-k-public-dev`, 테스트 `webcg-k-public-test`로
분리되어 있습니다. 기존 WebCG 개발 시스템과 이름·호스트 포트·볼륨을 공유하지
않습니다. 같은 공개본을 여러 개 띄우려면 추가로 포트와 Compose 프로젝트를 분리하세요.

`Ctrl+C`는 앱 프로세스를 종료합니다. DB/Auth 정지는 `corepack pnpm local:stop`,
테스트 DB 정지는 `corepack pnpm test:db:stop`입니다. 볼륨은 그대로 유지됩니다.

백그라운드 실행은 루트의 `./start-dev.sh`, 종합 점검은
`./scripts/check-services.sh`를 사용합니다. 로그는 `.local/services/`에 저장됩니다.
`corepack pnpm services:stop`은 앱과 DB/Auth를 정지하고 볼륨은 유지합니다.
상태·정지·재시작 옵션은 [서비스 관리 안내](../scripts/README-SERVICES.md)를 참고하세요.

## 빌드 후 로컬 실행

```sh
corepack pnpm local:setup
corepack pnpm build
WEBCG_V2_SERVE_STUDIO=1 corepack pnpm run dev:v2:local:api
```

`http://127.0.0.1:4280/login/`에서 빌드된 Studio를 사용합니다. 개발용 Vite 서버와
동시에 같은 API를 실행하지 마세요. `build`는 실행 파일을 생성할 뿐 배포나
서비스 재시작을 하지 않습니다.

## 별도 서버 설정

API 설정 예시는 `apps/api/.env.example`, Studio 예시는
`apps/studio/.env.example`입니다. API는 프로세스 환경변수를 읽으므로 예시 파일을
복사하는 것만으로 서버에 적용되지 않습니다. 실행 도구나 서비스 관리자를 통해
변수를 전달하세요. 외부 Auth에는 HTTPS URL과 해당 공개 키가 필요합니다.
DB 마이그레이션·초기 작업공간은 `db:v2:migrate`와 API bootstrap CLI를 사용합니다.
서버 업로드 자산·DB·암호화 키는 별도 영속 저장소에서 보존하세요.

배포할 때 Studio의 공개 Auth 설정은 빌드 시 적용되고, API는 기본적으로 loopback에
바인딩됩니다. TLS와 접근 제어가 있는 리버스 프록시를 별도로 구성해야 합니다.
이 저장소는 서버 자동 배포나 CasparCG/DeckLink 설치 프로그램을 제공하지 않습니다.

## 통합 시작 환경과 초기화

[통합 start-seed 안내](../infra/start-seed/README.md)를 따라 `./start-seed.sh`로
뉴스7과 HTML 그래픽 예제를 설치할 수 있습니다. 기존 단순 개발 계정과 별도로
시연 계정이 생성되고 비밀번호는 `.local/v2/login.txt`에 저장됩니다.
동일한 명령을 다시 실행해도 편집 내용과 비밀번호는 보존됩니다.

`./reset-local.sh`는 삭제 미리보기이며 실제 삭제는
`./reset-local.sh --confirm WebCg-k`입니다. 새 공개본의 로컬 DB/Auth·계정·자산·키를
모두 지우며 시드 설치 후의 사용자 편집도 없어집니다. 소스와 시드는 유지하므로
초기화 후 `./start-seed.sh`로 다시 설치할 수 있습니다.
