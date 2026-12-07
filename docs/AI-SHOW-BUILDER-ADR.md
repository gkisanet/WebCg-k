# ADR: AI 쇼 빌더 (4단계 쇼 패키지 빌더 · 지능형 레이아웃 · 3계층 자산 격리)

- **상태**: 구현 완료 (`packages/contracts/src/show-builder.ts`, `apps/studio/src/features/show-builder/`, `apps/studio/src/connected/show-builder/`)
- **작성일**: 2026-12-07
- **대상 경로**: `/show-builder/` (Reference & Connected Studio 공통), `/graphics/`, `/html-graphics/`

---

## 1. 문제 정의 (왜 기존 단일 화면 AI 큐시트로는 실패했는가?)

긴 방송 대본과 방대한 자료조사 메모를 한 번에 방송 그래픽 패키지로 바꾸려 할 때, 기존 단일 프롬프트·단일 화면 방식은 다음 4가지 구조적 실패로 이어집니다.

1. **인지 과부하(1-Screen Overload)**: 대본 입력, 자막 편집, 테마 선택, 화면 배치, 송출 연결을 한 화면에 몰아넣으면 크리에이터가 맥락을 잃습니다.
2. **원샷 대본 붕괴(Long-Script Failure)**: 수천 자 대본 + 자료조사 원문을 단일 프롬프트로 자막화하면 누락·환각이 생기고, 그래픽 생성 전에 문구를 수정·추가·삭제할 관문(Gate)이 없습니다.
3. **라이브러리 오염(Asset Explosion & Pollution)**: 방송 1회차에 자막 30개가 나오면 30개의 일회성 그래픽 파일이 `/graphics`·`/html-graphics` 공용 라이브러리에 쌓여 디자이너가 직접 만든 원본 자산을 뒤덮습니다.
4. **고정 좌표 붕괴(Brittle Grid Layout)**: 크리에이터가 자막 영역을 우측 세로 카드에서 하단 가로 띠로 옮길 때 텍스트 위계(제목/본문/배지)와 배치 방향(가로/세로)이 깨집니다.

---

## 2. 핵심 아키텍처 결정 (Why & Trade-offs)

### 결정 A: 4단계 순차 위저드 + Tier 1 메모리 격리
- **선택**: `/show-builder/` 전용 작업공간을 4단계(`1. 형식·플러그인·자료` → `2. 장면별 큐시트 사전 편집` → `3. 테마 무드 & 제어된 랜덤마이저` → `4. 지능형 레이아웃 & 일괄 생성`)로 분리하고, 4단계 최종 실행 전까지 모든 상태는 브라우저 메모리(Tier 1)에만 보관합니다.
- **이유**: 1~3단계에서 수십 번 대본을 재분할하고 팔레트·블러를 셔플해도 서버 DB에 임시 쓰레기 파일이 0개 생성됩니다.
- **트레이드오프**: 브라우저를 완전히 새로고침하면 미생성 초안은 초기화됩니다. (향후 필요 시 `sessionStorage` 드래프트 복구 추가 가능)
- **기존 경로 보존**: `/tools/ai-cuesheets`는 기존 계약 테스트(`local-current-cue-workbench.check.ts`)와 호환성을 유지하고 상단에 `/show-builder/` 진입 링크만 추가했습니다.

### 결정 B: 역할 원형(Role Archetype) 중복 제거 컴파일
- **선택**: 큐가 13개든 50개든, 5가지 방송 역할(`chapter`, `fact-tip`, `lower-third`, `quote`, `alert`)별로 중복을 제거해 **단 4~5개의 재사용 가능한 마스터 그래픽**만 생성하고, 큐시트의 모든 항목이 이 마스터의 데이터 필드(`badge`, `headline`, `body`, `source`)를 바인딩하도록 설계했습니다.
- **이유**:
  - 그래픽 에디터에서 마스터 1개만 수정해도 회차 전체의 동일 역할 자막이 일관되게 유지됩니다.
  - 2단계에서 집계한 역할별 최장 제목·본문 글자 수(`maxHeadlineChars`, `maxBodyChars`)를 레이아웃 솔버에 전달해 가장 긴 자막 기준으로도 넘침을 예방합니다.

### 결정 C: 제어된 무드 랜덤마이저 + 하이브리드 컴파일 (Native vs HTML)
- **선택**: 무작위 RGB 난수 대신 4개 방송 무드 패밀리(`news`, `pastel`, `gaming`, `variety`) + 시드 기반 팔레트 셔플 + 독립 표면 질감(`solid`, `accent-rail`, `gradient`, `glass-blur`) + 모서리 곡률(`sharp`, `soft`, `rounded`)로 분해했습니다.
  - 모든 조합에 대해 WCAG 2.1 상대 휘도 대비율(`contrastRatio >= 4.5:1`)을 수학적으로 강제합니다.
  - `news` 무드는 방송 정통성을 위해 모서리 곡률을 `2px`로 잠급니다.
  - **하이브리드 컴파일**: `glass-blur` 효과는 CSS `backdrop-filter: blur()`가 필요하므로 자동으로 검증된 HTML 그래픽(`compileRoleToHtmlDocument`)으로 컴파일하며, `solid` / `accent-rail` / `gradient` 효과는 Figma형 에디터에서 바로 수정할 수 있는 네이티브 `GraphicDocument`(`compileRoleToNativeEditorDocument`)로 우선 컴파일합니다. (서버 서체 미등록 등 제약 발생 시 HTML 그래픽으로 자동 폴백)

### 결정 D: 결정론적 지능형 슬롯 레이아웃 솔버 (`solveAdaptiveSlotLayout`)
- **선택**: LLM에 픽셀 좌표를 맡기지 않고, 순수 함수 `solveAdaptiveSlotLayout()`가 1920×1080 캔버스 기준 영역의 종횡비(`W/H`)를 실시간 계산합니다.
  - `W / H >= 2.75` → **가로형 (`horizontal`)**: 좌측 강조 레일 + 배지 컬럼 + 우측 제목·본문 스택.
  - `W / H < 2.75` → **세로형 (`vertical`)**: 상단 그라데이션 레일 + 헤더 배지 바 + 제목 + 구분선 + 다중 줄 본문 + 하단 출처 바.
  - 타이포그래피 위계는 `제목 1.0 : 본문 0.62 : 배지 0.44` 비율과 방송 최소 가독성 하한(`제목 >= 24px`, `본문 >= 18px`, `배지 >= 14px`)을 보장합니다.
- **이유**: 드래그/리사이즈 중 매 프레임 60fps로 즉시 반응하며, 미리보기(`ShowBuilderPreviewCard`)와 컴파일된 네이티브/HTML 그래픽 출력이 동일한 기하 좌표를 공유합니다.

### 결정 E: DB 마이그레이션 없는 3계층 자산 격리 (`showpkg-` Prefix + 승격)
- **선택**:
  - **Tier 1 (빌더 메모리)**: 탐색·랜덤화 중 DB 생성 0건.
  - **Tier 2 (`showpkg-<slug>-<role>` 격리)**: 쇼 빌더가 컴파일한 모든 네이티브 초안 및 HTML 레코드 ID에 `showpkg-` 접두사를 부여합니다. `/graphics`와 `/html-graphics`의 기본 탭(`직접 만든 그래픽`)은 `isShowPackageAssetId(id)` 항목을 자동 숨김 처리하고, 패키지 자산이 존재할 때만 `[쇼 빌더 패키지 (N)]` 분리 탭을 노출합니다.
  - **Tier 3 (원클릭 공용 승격)**: 사용자가 마음에 든 패키지 자산에서 **공용 라이브러리로 승격** 버튼을 누르면 `buildPromotedAssetId()`로 접두사가 제거된 깨끗한 영구 ID로 복제되어 공용 라이브러리에 편입됩니다.
- **이유**: 기존 PostgreSQL 스키마 및 19개 OpenAPI 계약을 단 한 줄도 깨뜨리지 않으면서 완벽한 자산 위생(Asset Hygiene)을 달성했습니다.

---

## 3. 보안 및 샌드박스 경계

- **무 `innerHTML` 프리뷰**: `ShowBuilderPreviewCard`는 순수 React 요소와 스타일 객체로 렌더링합니다.
- **HTML 컴파일 보안 검증**: `compileRoleToHtmlDocument()`는 생성 직후 `htmlDocumentSchema.parse()`와 `findLiveHtmlSecurityIssue()`를 통과하지 못하면 예외를 던져 외부 네트워크 요청, 위험한 DOM 실행, 동적 코드 주입을 차단합니다.
- **로컬 배경 미디어 격리**: 3·4단계 배경 사진/영상/카메라 프리뷰는 `useReferenceBackdropMedia`를 재사용해 브라우저 메모리에서만 동작하며 서버로 업로드되지 않습니다(`audio: false`, unmount 시 `URL.revokeObjectURL` 및 `track.stop()` 수행).

---

## 4. 검증 범위 구분

- **소프트웨어/브라우저 검증 완료**:
  - 계약·엔진 단위 테스트 (`tests/v2/show-builder.test.ts`): 3계층 접두사/승격, 4포맷 장문 대본+자료 분할, 전 무드·질감·시드 WCAG 대비율, 가로/세로 레이아웃 자동 전환, 하이브리드 Native/HTML 컴파일, 7종 실시간 HTML 플러그인 검증.
  - 브라우저 E2E 및 시각 검수 (`apps/studio/tests/show-builder.spec.ts`): 1→2→3→4단계 전체 조작, 세로형↔가로형 실시간 모핑, 패키지 생성 및 원클릭 승격, 오버플로 0건, 콘솔/페이지 오류 0건.
  - 다국어(i18n) 정합성 테스트 (`tests/v2/studio-i18n.test.ts`).
- **실제 방송 장비 검증 미포함**: 물리 SDI 키/필, CasparCG 서버 출력, 실제 OBS Studio 송출 환경에서의 장시간 부하 검증은 별도 하드웨어 환경에서 수행해야 합니다.
