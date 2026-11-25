# Design Harness & UI Architecture Decision Record (Phase 3)

## Context (문제 배경)

WebCg-k의 HTML 그래픽 제작·송출 콘솔과 큐시트 관리 화면에는 세 가지 구조적 UI 문제가 존재했다.
1. **조작 버튼의 동적 평면화:** AI 또는 예제 템플릿이 생성한 `controls`가 모두 동일한 크기의 `outline` 버튼 울타리(`<fieldset>`)로만 나열되어, 점수 증감(Stepper), 구간 선택(Segmented Pill), 상태 토글(Toggle), 초기화(Reset)의 시각적 구분이 모호하고 카드 내부에 중첩 테두리 케이지가 발생했다.
2. **송출 카드 조작 계층 혼재:** `HtmlCardWorkspace`에서 주 송출 조작(`PVW 보기`, `PVW → PGM`), `송출 종료`(PGM 숨김), 상태 복구(`변경 되돌리기`, `초기값 복원`)의 시각적 위계와 Tally 토큰 일관성이 부족했다(일부 경고 색상이 `#b45309`, `#fbbf24` 등으로 하드코딩되어 있었음).
3. **큐시트 테마 변경 다이얼로그 구조 미비:** `ProgramCueTheme.tsx`에서 액션 버튼이 스크롤 영역인 `.theme-change-body` 안(`.theme-change-actions`)에 들어가 하단 고정 푸터가 작동하지 않았고, 항목 비교 목록에 `row.current.graphicId` 같은 내부 식별자가 직접 노출되며 시각적 요약·상태 배지가 부재했다.

---

## Decision (결정 사항)

### 1. 프로젝트 전용 디자인 하네스 구축 ([`.agents/skills/webcg-ui-harness/SKILL.md`](file:///home/genk/2026-study/WebCg-k/.agents/skills/webcg-ui-harness/SKILL.md))
- `google-gemini/demolab` (`skills/gemini-frontend-design/SKILL.md`, v1.0.0, Apache-2.0)의 프론트엔드 크래프트 원칙(Anti-Cage 표면 계층, 위젯 형태 다양화, 3~4단계 타이포 + `tabular-nums`, 명시적 CSS 트랜지션, 스크린샷 시각 검증)을 채택했다.
- 여기에 WebCg-k 고유의 **방송 송출 도메인 규칙**(Tally 색상 토큰 `--pvw` / `--pgm` / `--warning-text`, 저작/송출 듀얼 서피스 토큰 준수, 생방송 오클릭 방지용 초기화 버튼 분리, `@container` 패널 도킹 유연성, sticky 다이얼로그 푸터)을 결합해 프로젝트 스킬로 내재화했다.

### 2. 결정론적 지능형 위젯 추론 + AI 프롬프트 가이드 (Trade-off)
- **고려한 대안 A:** `HtmlControl` 스키마(`packages/contracts/src/html-controls.ts`) 자체에 `widget: "stepper" | "segmented" | ...` 같은 UI 힌트 필드를 추가하고 OpenAPI AI 계약(`ai-api.ts`)을 변경한다.
  - *단점:* 기존에 이미 게시된 HTML 그래픽은 혜택을 받지 못하며, AI 응답 스키마와 패리티 테스트(`html-ai-schema-parity.test.ts`), OpenAPI 문서(`docs/v2/ai.openapi.json`) 전체를 마이그레이션해야 한다.
- **채택한 해법 B:** 기존 닫힌 `HtmlControl` 계약을 그대로 유지한 채, `HtmlControls.tsx`의 `classifyControlGroup()`이 필드 타입(`number`, `select`, `boolean`)과 컨트롤 조합(`increment`, `choice`, `toggle`, `timer`, `batch`)을 **결정론적으로 분류**해 스텝퍼(`[-] [값] [+]`) · 세그먼트 바 · LED 토글 · 하단 안전 유틸리티 바로 자동 렌더링하고, `html-ai.ts` / `html-external-prompt.ts` 프롬프트가 이 패턴에 맞는 간결한 2~6자 한국어 라벨과 구조로 `controls`를 생성하도록 유도한다.
  - *장점:* 기존 게시본과 신규 AI 그래픽 모두 즉시 깔끔한 위젯으로 렌더링되며, OpenAPI 계약과 입력 안정성(`applyHtmlControl`)을 100% 보존한다.

### 3. HTML 송출 카드 3-Zone 계층 및 큐시트 테마 다이얼로그 정비
- `HtmlCardWorkspace.tsx` 및 `html-card-workspace.css`: 헤더 Tally 배지(`--live-*`, `--warning-*`, `--positive-*`), 상단 트랜스포트 주 버튼 + 우측 분리된 `송출 종료`, 하단 `html-graphic-card-utility`(`변경 되돌리기`, `초기값 복원`) 3단 구조로 정리하고 하드코딩 16진수 색상을 시맨틱 CSS 변수로 교체했다.
- `ProgramCueTheme.tsx` 및 `programs.css`: 액션 버튼을 `.theme-change-body` 밖 sticky `.theme-change-footer`로 분리하고, `sourceLabelForRow()`로 내부 `graphicId` 대신 사람이 읽을 수 있는 그래픽 제목을 표시하며 변경/유지/선택 필요 카운터 및 항목 상태 배지를 추가했다.

---

## Consequences (영향 및 검증 계획)
- **긍정적 영향:** 생방송 중 오퍼레이터의 시선 이동과 오클릭 위험이 줄어들며, 향후 Studio 내 다른 다이얼로그·패널 작업 시 `webcg-ui-harness` 스킬이 일관된 품질 기준선 역할을 수행한다.
- **트레이드오프:** 스텝퍼 그룹에 `increment` 외 `set` 같은 이질적 액션이 섞여 있으면 안전하게 일반 `actions` 레이아웃으로 폴백한다.
- **검증:** `check:v2`(TS + Biome + OpenAPI), `test:v2`(i18n·레이아웃·스키마 패리티 포함), `build:v2`, Studio Playwright E2E 및 시각 스크린샷 직접 검수로 확인한다.

---

## Addendum — 전체 CSS 아키텍처 점검 및 1+2차 위생 정비
전체 74개 CSS 파일(Studio 73개 + Renderer 1개, 24,592줄) 점검 결과에 따라 다음 구조적 개선을 추가 적용했다.
1. **컴포넌트 자립형 `@container` 반응형 및 외부 오버라이드 조화:** `.html-controls` / `.html-control-card[data-widget="stepper"]`에 `container-type: inline-size`를 도입해 225px 이하 좁은 도킹 열에서도 스텝퍼가 자동 줄바꿈되도록 했으며, `html-card-workspace.css` · `product-workspace.css` · `workspace-preview.css`의 160~200px 최소 열 및 세그먼트 정렬 간섭을 정리했다.
2. **전역 `transition: all` 근절 및 모션 저감 지원:** `playout.css`, `html-graphic-editor.css`, `connected.css`의 잔여 `transition: all` 3건을 명시적 속성 전환으로 교체하고 `prefers-reduced-motion: reduce` 가드를 보강했다.
3. **표준 `--z-*` 스택 스케일 & 시맨틱 토큰 정렬:** `style.css` `:root`에 `--z-base` ~ `--z-modal` 7단계 토큰을 정의해 워크스페이스/메뉴/알림/오버레이 z-index를 통일했고, `html-graphic-editor.css`의 비표준 `var(--accent) / 40` 문법 오류와 하드코딩 배너 색상(`#ecfdf5`, `#fef2f2` 등), `playout-pro.css` Tally 글로우(`--pgm`, `--pvw`), `html-controls.css` · `html-card-workspace.css`의 `--ui-font-scale` 연동을 완료했다.

