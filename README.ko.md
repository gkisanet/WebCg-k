# WebCg-k

[English (README.md)](README.md) · **한국어**

웹에서 방송 안전 영역 그리드를 설계하고, **Figma 스타일의 비주얼 그래픽 에디터**(및 인터랙티브 HTML/CSS/JS 에디터)로 방송 그래픽을 제작한 뒤, **큐시트**와 **Adobe 프리미어/애프터이펙트 스타일의 타임라인 송출 콘솔**로 **OBS Studio**에 바로 연결해 라이브 방송에 송출할 수 있는 오픈소스 방송 그래픽 플랫폼(**Apache-2.0**)입니다.

완성된 수동 방송 스튜디오 워크플로우 위에 **MCP(Model Context Protocol)**와 **AI 라이브 퀵 스튜디오**를 접목하면, 템플릿 이미지와 원자료만으로 HTML 그래픽 제작·샌드박스 검증·큐시트 편성·송출 프로젝트 생성까지 훨씬 간편하게 자동화할 수 있습니다.

**Apache-2.0**으로 제공합니다. 외부 폰트와 구성요소에는 각 원래 라이선스가 적용됩니다. [LICENSE](LICENSE) · [제3자 고지](THIRD_PARTY_NOTICES.md)

![WebCg-k 방송 그래픽 스튜디오 및 MCP 자동화 워크플로우](docs/assets/workflow-overview.gif)

---

## 핵심 플랫폼: 그리드 설계부터 OBS 라이브 송출까지

WebCg-k는 특정 방송 포맷 하나에 묶인 도구가 아니라, AI나 MCP 없이도 일반 라이브 방송 전 과정을 완결할 수 있는 범용 웹 방송 그래픽 스튜디오입니다.

| 단계 | 스튜디오 화면 | 제공하는 기능 |
| --- | --- | --- |
| **1. 방송 그리드 설계** | `/grids/` | `1920×1080`(HD)·`3840×2160`(UHD) 방송 안전 영역(Title-Safe)과 재사용 가능한 화면 구역을 직접 설계합니다. |
| **2. Figma 스타일 그래픽 · HTML 에디터** | `/graphics/` · `/html-graphics/` | **Figma처럼 직관적인 캔버스 에디터**로 벡터·텍스트·사진 방송 템플릿을 디자인하거나, 스코어보드·티커·차트 같은 **인터랙티브 HTML/CSS/JS 그래픽**을 제작하고 `data-field` 입력과 불변 게시본(`r1`, `r2`…)으로 관리합니다. |
| **3. 편집용 큐시트** | `/cuesheets/` | PD·기자가 방송 순서대로 그래픽을 배치하고 문구·사진을 수정·검수합니다. 라이브 송출 타임라인과 분리되어 방송 중에도 안전하게 편집할 수 있습니다. |
| **4. Adobe 스타일 타임라인 송출 → OBS** | `/playout/` → `apps/renderer` | **멀티 트랙 타임라인과 듀얼 `PVW`/`PGM` 모니터**, 로컬 스튜디오 카메라 참고 배경, `TAKE`/`NEXT`/`OUT`/`CUT` 제어를 제공하며, 크로마키 없는 **투명 알파 OBS 브라우저 소스(`apps/renderer`)**로 즉시 송출합니다. |

| 편집용 큐시트 (실제 연결 모드 영문 UI) | Adobe 스타일 타임라인 송출 콘솔 (실제 연결 모드 영문 UI) |
| :---: | :---: |
| ![WebCG Studio Cue Sheet 영문 UI](docs/assets/ui-cuesheet-en.webp) | ![WebCG Studio Playout Console 영문 UI](docs/assets/ui-playout-console-en.webp) |
| *방송 항목 구성, 행별 텍스트·데이터 입력 수정, 송출 전 그래픽 미리보기* | *로컬 카메라 배경을 얹은 듀얼 `PVW`/`PGM` 모니터, 멀티 트랙 타임라인, 독립 OBS 렌더러 실시간 연동* |

| HTML 그래픽 에디터 & 실시간 샌드박스 미리보기 (실제 연결 모드 영문 UI) |
| :---: |
| ![WebCG Studio HTML Graphic Editor 영문 UI](docs/assets/ui-html-editor-en.webp) |
| *실제 카메라·영상 참고 배경(`camera-a.webp`) 위에서 인터랙티브 HTML/CSS/JS 방송 그래픽과 `data-field` 컨트롤을 즉시 검증* |

> **검증 범위 안내:** 이 공개본은 **브라우저·소프트웨어 웹 렌더러(OBS 브라우저 소스 포함) 및 동일 PC 로컬 출력 클라이언트** 연결 기준입니다. CasparCG·DeckLink 매핑과 물리 SDI Key/Fill 장비 출력은 별도 현장 검증 영역이며 포함된 완성 기능으로 보장하지 않습니다.

---

## MCP & AI 자동화 접목: 반복 방송 준비를 한 번에

그리드, 그래픽, 큐시트, 송출 타임라인이 모두 일관된 타입 스키마로 연결되어 있기 때문에, **WebCG MCP(`apps/mcp`)**나 **AI 라이브 퀵 스튜디오(`/live-studio/`)**를 얹으면 반복 작업을 극적으로 줄일 수 있습니다.

### 1. WebCG MCP로 자동화하는 방송 그래픽 파이프라인 (`apps/mcp`)

AI / MCP 클라이언트(Claude, Antigravity 등)에 **원하는 템플릿 이미지 + 방송 자료**를 전달하면 아래 과정이 자동으로 이어집니다.

1. **작업공간 그리드 조회 (`webcg_list_grids`, `webcg_get_grid_context`):** 작업공간의 안전 영역 좌표와 버전을 읽어옵니다.
2. **HTML 그래픽 자동 생성·샌드박스 검증·게시 (`webcg_start_graphics_workflow` / `webcg_validate_html_draft`):** `data-field`가 바인딩된 HTML/CSS/JS 그래픽을 생성하고, 불투명 오리진 격리 브라우저(`sandbox="allow-scripts"`)에서 자동 검증한 뒤 불변 버전(`r1`)으로 게시합니다.
3. **큐시트와 송출 프로젝트 동시 자동 생성 (역할 분별):**
   - **큐시트 (편집·검수 단위):** 입력 자료 행을 게시 그래픽의 `data-field`에 매핑해 PD·기자가 송출 전 문구를 자유롭게 교정할 수 있게 합니다.
   - **송출 프로젝트 (타임라인·실행 단위):** 큐시트 항목을 타임라인 블록·단계 전환·반복 계획(`sequence.time-plan`)으로 자동 컴파일하고 `studioPath`와 `rendererUrl`을 반환합니다.
4. **수동 송출 또는 자동 리허설:** Studio 송출 콘솔(`studioPath`)에서 직접 `TAKE`하거나, `rendererUrl`을 열어 자동 `TAKE → NEXT → OUT` 리허설을 실행할 수 있습니다.

### 2. 1~2인 라이브를 위한 AI 라이브 퀵 스튜디오 (`/live-studio/`)

토크·해설·크리에이터 라이브에서는 **AI 라이브 퀵 스튜디오**를 열어 **OBS 브라우저 소스**에 바로 연결할 수 있습니다.

- 대본·유튜브 Q&A·실시간 데이터·마이크 STT 입력 → **AI 자막 제안함** → **인간 승인(Confirm Gate)** → **상단·사이드·하단 3레이어 동시 ON AIR 송출** (드래그 안전영역 편집, `/catalog/grid` 양방향 연동, 웹캠·영상 참고 배경 지원).

| AI 라이브 퀵 스튜디오 (실제 연결 모드 영문 UI) |
| :---: |
| ![WebCG Studio Live Quick Studio 영문 UI](docs/assets/ui-live-studio-en.webp) |
| *연결 모드 AI 라이브 퀵 스튜디오 (`/live-studio/`): 카메라 참고 배경, 편집 가능한 안전영역 및 출연자 보호 마스크, 실제 발급된 OBS HTTP Long-Poll URL, 3레이어 동시 ON AIR 송출* |

---

## 무엇을 만들 수 있나요? — 장르별 방송 그래픽 패키지 예시

뉴스·대담·스포츠 중계·선거·e스포츠·크리에이터 라이브까지 동일한 엔진으로 제작할 수 있습니다. 아래 두 패키지는 스튜디오 HTML 쇼케이스와 `examples/broadcast/`에 기본 포함된 예시이며, 모두 독립 `apps/renderer`에서 `1920×1080` 투명 알파로 직접 렌더링된 결과물입니다.

### A. 5대 스포츠 라이브 스코어보드 패키지 (탁구 · 야구 · 축구 · 농구 · 배구)

종목별 중계 문법과 전용 오퍼레이터 컨트롤(탁구 서브 볼·매치포인트, 야구 SVG 주자 다이아몬드·B-S-O 카운트, 축구 동기화 경기 시계·추가시간, 농구 `+1/+2/+3` 득점·24초 샷클락, 배구 작전타임 핍·세트 요약)을 갖춘 2단계(라이브 버그 + 통계/라인스코어) 패키지입니다.

![WebCg-k 5대 스포츠 방송 스코어보드 HTML 패키지](docs/assets/sports-scoreboard-package.webp)

### B. 라이브 뉴스 · 스튜디오 대담 패키지 (BBC / CNN 문법)

카메라 컷에 맞춰 전환하는 4단계 투명 오버레이 패키지(**LIVE/위치 버그 + 출연자 애스턴**, **우측 1/3 배경설명 OTS**, **2인 대담 핵심 인용**, **시청자 Q&A 스트랩**)이며, 이 외에도 하단 뉴스 티커·지역별 투표 그래프·사진 스토리·축구 전술 분석 쇼케이스가 기본 탑재되어 있습니다.

![글로벌 AI 및 에너지 라이브 대담 방송 자막 패키지](docs/assets/broadcast-package-onair.webp)

*참고: 위 방송 그래픽은 모두 `examples/broadcast/`의 실제 HTML 문서를 독립 `apps/renderer`(`@webcg/scene` 샌드박스)로 렌더링한 결과입니다. `docs/assets/studio-ref/`의 스튜디오 인물 배경은 문서용으로 제작한 합성 이미지입니다.*

---

## 구성

| 경로 | 역할 |
| --- | --- |
| `apps/studio` | 그리드 설계, Figma 스타일 네이티브 그래픽 에디터, HTML 그래픽 에디터, 큐시트, Adobe 스타일 타임라인 송출 콘솔, AI 라이브 퀵 스튜디오(`/live-studio/`), 한/영 UI 전환 |
| `apps/api` | 인증·권한 검사, 데이터와 자산 관리, 송출 명령 및 결과 기록, 실시간 OBS 투명 출력 릴레이 |
| `apps/renderer` | 독립 HTML/Scene 투명 알파 출력 화면(OBS 브라우저 소스 및 `?output=live-studio` 지원) |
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
- 렌더러 (OBS 브라우저 소스): <http://127.0.0.1:5277/>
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

- 프로덕션 방송 HTML 패키지 예제: [examples/broadcast/README.md](examples/broadcast/README.md) (5대 스포츠 스코어보드 · 라이브 대담 패키지 · 스튜디오 HTML 에디터 쇼케이스 연동)

[English README](README.md) · [기여 안내](CONTRIBUTING.md) · [보안 보고](SECURITY.md) · [API 계약](apps/api/README.md) · [MCP 연결](apps/mcp/README.md) · [검증 범위](docs/VALIDATION.md) · [에디터·워크플로우 ADR](docs/EDITOR-WORKFLOW-ADR.md) · [라이브 퀵 스튜디오 ADR](docs/CREATOR-LIVE-ADR.md) · [SOURCE.json](docs/SOURCE.json)
