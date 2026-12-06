# WebCg-k

[English (README.md)](README.md) · **한국어**

웹에서 방송 그래픽을 만들고, **MCP(Model Context Protocol)**로 큐시트와 송출 프로젝트를 자동 생성해 독립 투명 렌더러 또는 로컬 출력 클라이언트에서 송출하는 오픈소스 방송 그래픽 시스템입니다.

**Apache-2.0**으로 제공합니다. 외부 폰트와 구성요소에는 각 원래 라이선스가 적용됩니다. [LICENSE](LICENSE) · [제3자 고지](THIRD_PARTY_NOTICES.md)

![WebCg-k 전체 방송 그래픽 자동화 워크플로우](docs/assets/workflow-overview.gif)

---

## 실제 방송 자막 패키지 예시 (글로벌 AI·에너지 라이브 대담)

웹 대시보드용 둥근 칩이 아닌 실제 방송국(BBC News Reith · CNN · Bloomberg 대담) 문법을 기준으로 **0px 직각 매트 플레이트, Rec. 709 대비, 세리프/산세리프 위계, `tabular-nums` 수치 정렬, 90% Title-Safe 안전 영역**을 적용해 출연자 얼굴을 가리지 않는 풀 자막 패키지를 구성합니다.

![글로벌 AI 및 에너지 라이브 대담 방송 자막 패키지](docs/assets/broadcast-package-onair.webp)

*참고: 위 4개 방송 화면은 모두 실제 제품 패키지(`examples/broadcast/live-debate-package`)를 독립 `apps/renderer` (`@webcg/scene` 샌드박스)에서 투명 1920×1080 RGBA로 렌더링한 뒤 합성 스튜디오 카메라(`docs/assets/studio-ref/`) 위에 알파 키잉한 결과물입니다.*

라이브 대담 1편에는 카메라 컷과 진행 흐름에 맞춰 **역할이 분담된 6가지 방송 자막**이 교차 송출됩니다.

| 방송 자막 역할 | 화면 영역 및 노출 방식 | 라이브 대담에서의 역할 |
| --- | --- | --- |
| **1. 라이브·로케이터 버그** | 좌상단 (`LIVE` + `LONDON · STUDIO A`), 상시 | Title-Safe 경계 안에서 생방송 여부와 현장 스튜디오 위치를 고정 표시합니다. |
| **2. 출연자 이름·직함 스트랩 (Aston)** | 좌하단, 발화 시작 시 5~7초 노출 | 세리프 성명(`Dr. Elena Vance`)과 산세리프 직함(`Chief Energy Economist, Oxford Institute`)을 대비시킵니다. |
| **3. 주제 키커·헤드라인 바** | 하단 Title-Safe 전폭 + GMT 시각 | 중간에 시청자가 들어와도 현재 대담 논제(`SPECIAL DEBATE · AI & Power Grids`)를 즉시 파악하게 합니다. |
| **4. 배경설명·팩트 OTS (Over-The-Shoulder)** | 우측 1/3 여백(출연자 얼굴 회피) | 대담 중 언급되는 수치·연혁(`IEA 전망: 415 TWh → 945 TWh`, 계통 대기 기간, 출처)을 실시간 보충 설명합니다. |
| **5. 핵심 발언 인용 그래픽 (Pull-Quote)** | 2인 대담(Two-Shot) 하단 전폭 | 패널의 핵심 주장과 화자 출처를 에디토리얼 인용 블록으로 강조합니다. |
| **6. 시청자 Q&A 라이브 스트랩** | 하단 전폭 (`VIEWER Q&A` 크림슨 블록) | 시청자 질문과 질문자 소속/지역(`M. Alvarez · Berlin, Germany`)을 동일 방송 패키지 규격으로 송출합니다. |

---

## 전체 동작 워크플로우: 템플릿 이미지·자료 입력 → MCP 자동화 → 방송 송출

WebCg-k는 **사용자 입력**, **MCP 자동 그래픽 제작·게시**, **큐시트·송출 프로젝트 자동 생성**, **방송 그래픽 송출**을 명확히 구분해 자동화와 생방송 안전성을 함께 확보합니다.

### 1단계 — 입력: 원하는 템플릿 이미지 + 방송 자료

AI / MCP 클라이언트(Claude, Antigravity 등)에 아래 두 가지를 전달합니다.

- **템플릿 참고 이미지:** 원하는 방송 자막·카드·전체 화면 디자인 시안 (`1920×1080` HD 또는 `3840×2160` UHD 안전 영역 기준)
- **방송 자료 데이터:** 방송할 항목 목록(제목·부제·수치·단계별 구성·반복 및 대기 시간)

### 2단계 — MCP 자동 제작·검증·게시 (`apps/mcp`)

로그인된 계정의 권한 범위로 연결된 **WebCG MCP 서버**가 아래 작업을 자동으로 수행합니다.

1. **그리드 좌표 조회 (`webcg_list_grids`, `webcg_get_grid_context`):** 작업공간 그리드의 정규화 제작 영역 좌표와 revision을 확인합니다.
2. **HTML 방송 그래픽 생성 (`webcg_start_graphics_workflow` / `webcg_save_html_draft`):** 템플릿 디자인과 자료 구조에 맞춰 `data-field` 데이터 바인딩과 애니메이션 단계(`steps`)가 포함된 HTML/CSS/JS 그래픽을 작성합니다.
3. **격리 브라우저 실행 검증 (`webcg_validate_html_draft`):** 불투명 오리진 샌드박스(`sandbox="allow-scripts"`)에서 전체 단계와 훅을 자동 검사합니다.
4. **게시본 확정 (Publish):** 검증을 통과한 그래픽을 불변 게시 버전(`r1`, `r2`…)으로 고정합니다.

| HTML 그래픽 에디터 (실제 연결 모드 영문 UI) |
| :---: |
| ![WebCG Studio HTML Graphic Editor 영문 UI](docs/assets/ui-html-editor-en.webp) |

### 3단계 — MCP 자동 편성: 큐시트 생성과 송출 프로젝트 생성의 분별

게시된 그래픽과 입력 자료 행(`items`)을 바탕으로 **`webcg_start_graphics_workflow`**가 두 산출물을 순서대로 자동 생성합니다.

| 자동 생성 산출물 | 역할 분별 | MCP가 자동으로 구성하는 내용 |
| --- | --- | --- |
| **A. 큐시트 (Cuesheet)** | **내용 편집·검수 단위** (PD·기자) | 게시 그래픽의 `data-field` 키에 방송 자료 행을 레시피로 매핑해 큐시트 항목을 자동 생성합니다. 송출 전 Studio에서 직접 수정·교정할 수 있습니다. |
| **B. 송출 프로젝트 (Playout Project)** | **타임라인·실행 단위** (송출 오퍼레이터) | 큐시트 항목을 타임라인 블록(`sequences`), 단계 전환, 반복/대기 시간 계획(`sequence.time-plan`)으로 자동 구성하고 `studioPath`와 `rendererUrl`을 반환합니다. |

| A. 자동 생성된 큐시트 (실제 연결 모드 영문 UI) | B. 자동 생성된 송출 프로젝트 콘솔 (실제 연결 모드 영문 UI) |
| :---: | :---: |
| ![WebCG Studio Cue Sheet 영문 UI](docs/assets/ui-cuesheet-en.webp) | ![WebCG Studio Playout Console 영문 UI](docs/assets/ui-playout-console-en.webp) |

### 4단계 — 방송 그래픽 송출 (Studio 콘솔 · 독립 투명 렌더러 · 로컬 출력 클라이언트)

- **수동 오퍼레이터 송출 (`studioPath`):** Studio 송출 콘솔에서 `PVW`(대기 미리보기)를 확인한 뒤 `TAKE`(송출/`PGM`), `NEXT`(다음 단계), `OUT`, `CUT`을 제어합니다.
- **연결 기반 자동 리허설 (`rendererUrl`):** 같은 기기에서 `rendererUrl`을 열어 렌더러 연결·준비가 확인되면, 계획된 `TAKE → NEXT → OUT` 반복을 자동 실행하고 조작권을 반납(`completed` + `outputEnded: true`)합니다.
- **투명 알파 출력 및 로컬 캐시:** 기본 경로는 독립 웹 렌더러(OBS 투명 브라우저 소스 등)이며, 같은 PC에 **로컬 출력 클라이언트(`apps/output-client`)**를 연결하면 자산을 SHA-256 검증 후 로컬 파일과 SQLite에 캐시해 준비된 `TAKE`를 로컬로 전달하고 결과를 중앙 API에 기록합니다.

> **검증 범위 안내:** 이 공개본은 **브라우저·소프트웨어 웹 렌더러 및 동일 PC 로컬 출력 클라이언트** 연결 기준입니다. CasparCG·DeckLink 매핑과 물리 SDI Key/Fill 장비 출력은 별도 현장 검증 영역이며 포함된 완성 기능으로 보장하지 않습니다.

### 함께 제공하는 3가지 작업 경로

| 작업 경로 | 적합한 현장 | 요약 흐름 |
| --- | --- | --- |
| **1. MCP 자동화 (`apps/mcp`)** | 템플릿 이미지 + 자료 → 그래픽·큐시트·프로젝트 일괄 생성 | `템플릿·자료` → `MCP 제작·검증·게시` → `큐시트·송출 프로젝트 자동 생성` → `송출/리허설` |
| **2. 방송국 Pro Studio (`apps/studio`)** | 디자이너·PD·오퍼레이터 역할 분업 | `프로그램 슬롯 규격` → `네이티브/HTML 에디터` → `테마 호환 큐시트` → `PVW/PGM 송출 콘솔` |
| **3. AI 라이브 퀵 스튜디오 (`/live-studio/`)** | 1~2인 라이브·패널 대담·스포츠 해설 | `대본·유튜브 Q&A·마이크 STT` → `AI 제안함` → `인간 승인` → `드래그 안전영역·실시간 카메라/영상 배경` → `멀티 레이어 OBS 투명 출력` |

| AI 라이브 퀵 스튜디오 (실제 연결 모드 영문 UI) |
| :---: |
| ![WebCG Studio Live Quick Studio 영문 UI](docs/assets/ui-live-studio-en.webp) |
| *연결 모드 AI 라이브 퀵 스튜디오 (`/live-studio/`): Two-Shot 스튜디오 카메라 참고 배경(`camera-b.webp`), 드래그/크기조절 가능한 안전영역 및 `/catalog/grid` 양방향 연동, 실제 발급된 OBS HTTP Long-Poll URL, **상단·사이드·하단 3레이어 동시 ON AIR 송출** 및 독립 렌더러 수신 검증 완료.* |

---

## 구성

| 경로 | 역할 |
| --- | --- |
| `apps/studio` | 그래픽 편집, 라이브러리, 큐시트, 송출 오퍼레이터 화면, AI 라이브 퀵 스튜디오(`/live-studio/`), 한/영 UI 전환 지원 |
| `apps/api` | 인증·권한 검사, 데이터와 자산 관리, 송출 명령 및 결과 기록, 실시간 OBS 투명 출력 릴레이 |
| `apps/renderer` | 독립 HTML/Scene 출력 화면 및 라이브 퀵 스튜디오 투명 오버레이(`?output=live-studio`) |
| `apps/output-client` | 출력 PC의 자산 동기화·캐시(SQLite)·로컬 재생 연결 |
| `apps/mcp` | 허용된 계정·작업공간으로 접속하는 stdio MCP 서버 |
| `packages/contracts`, `packages/scene` | 데이터 규격, 검증, 격리 HTML 샌드박스 및 공통 그래픽 실행 코드 |

자세한 구조는 [구조 설명](docs/ARCHITECTURE.md)을 참고하세요.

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

기본 `dev`는 빈 로컬 작업공간과 개발 전용 계정으로 시작합니다. 뉴스7·누리호 시연 자료를 함께 시작하려면 아래의 `./start-seed.sh`를 사용하세요. 시연 데이터에는 기존 비밀번호·토큰·출력 연결을 포함하지 않습니다.

`Ctrl+C`로 앱을 종료해도 DB/Auth와 데이터는 유지됩니다. `corepack pnpm local:stop`으로 이 공개본의 DB/Auth를 정지할 수 있습니다. [설치와 설정](docs/SETUP.md)에서 포트, 빌드, 외부 Auth 설정을 설명합니다.

서비스를 백그라운드에서 실행하고 점검하려면 `./start-dev.sh`와 `./scripts/check-services.sh`를 사용하세요([서비스 관리 안내](scripts/README-SERVICES.md)).

## MCP 로컬 연결

API/Auth를 시작한 뒤 루트에서 실행합니다.

```sh
bash scripts/setup-mcp.sh --local-dev
```

자세한 설정과 도구 범위(`read`, `basic`, `full`) 및 방송 미술 스킬(`webcg-author`, `webcg-broadcast-craft`)은 [MCP 연결 안내](apps/mcp/README.md)를 참고하세요.

## 로컬 출력 클라이언트

중앙 렌더러 경로가 기본입니다. 출력 클라이언트 등록·키 발급·프로젝트 할당 후 별도로 실행합니다. [출력 클라이언트 설정](apps/output-client/README.md)을 참고하세요.

## 뉴스7·누리호 시연 환경

최신 KBS 뉴스7 자료와 좌하단 3D 로고, 누리호 HTML 예제는 [통합 start-seed](infra/start-seed/README.md)로 설치합니다. CNN·BBC 자료와 민감할 수 있는 재난 예제는 제외했습니다.

```sh
./start-seed.sh
./scripts/check-services.sh
```

로그인은 `.local/v2/login.txt`를 확인하세요. `./reset-local.sh`는 삭제 대상을 미리 보여주며, `./reset-local.sh --confirm WebCg-k`는 이 폴더의 로컬 계정·DB·자산을 전체 초기화합니다(소스·시드·예제는 보존).

## 개발과 검증

```sh
corepack pnpm check             # 공개 파일 검사, 타입, 코드 스타일, OpenAPI 일치
corepack pnpm test              # 단위 테스트
corepack pnpm build             # Studio와 렌더러 빌드
corepack pnpm test:db:up        # 별도 테스트 DB
corepack pnpm test:api          # API 통합 테스트
corepack pnpm test:db:stop
```

개발 서버를 실행한 상태에서 `corepack pnpm smoke:local`로 로컬 로그인·대시보드·독립 렌더러와 API 프록시를 확인할 수 있습니다. 실제 연결 모드(PostgreSQL + API + Connected Studio + Standalone Renderer) 기반 영문 UI 캡처, 방송 패키지 시트, 워크플로우 GIF 재생성은 테스트 DB를 켠 뒤 `WEBCG_V2_TEST_DATABASE_URL=... node scripts/generate-readme-visuals.mjs`로 실행합니다.

- 프로덕션 방송 HTML 패키지 예제: [examples/broadcast/README.md](examples/broadcast/README.md) (`live-debate-package`, `match-scorebug`, Studio HTML 에디터 예시 카탈로그 포함)

[English README](README.md) · [기여 안내](CONTRIBUTING.md) · [보안 보고](SECURITY.md) · [API 계약](apps/api/README.md) · [MCP 연결](apps/mcp/README.md) · [검증 범위](docs/VALIDATION.md) · [에디터·워크플로우 ADR](docs/EDITOR-WORKFLOW-ADR.md) · [라이브 퀵 스튜디오 ADR](docs/CREATOR-LIVE-ADR.md) · [SOURCE.json](docs/SOURCE.json)
