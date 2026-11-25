---
name: webcg-ui-harness
description: WebCg-k 방송 그래픽 스튜디오와 송출 콘솔 UI를 설계·검수·수정할 때 사용한다. google-gemini/demolab의 프론트엔드 설계 원칙과 방송 송출실 도메인 규칙을 결합한 디자인 하네스.
---

# WebCg-k UI Design Harness

이 하네스는 [`google-gemini/demolab`](https://github.com/google-gemini/demolab) (`skills/gemini-frontend-design/SKILL.md`, v1.0.0, Apache-2.0)의 프로덕션 프론트엔드 설계 원칙을 기반으로, **WebCg-k 방송 그래픽 저작·송출 시스템**의 도메인 제약(Tally 안전성, 듀얼 서피스 토큰, `@container` 도킹, 실시간 조작성)을 결합한 규칙이다.

---

## 1. Visual Craft Principles (DemoLab Core)

1. **Anti-Cage Surface Hierarchy (중첩 카드 테두리 금지)**
   - 테두리가 있는 카드(`.html-graphic-card`, `.theme-change-dialog` 등) 내부에 또 다른 무거운 테두리 카드나 `<fieldset>` 울타리를 반복 중첩하지 않는다.
   - 내부 그룹핑은 배경 톤 대비(`--subtle`, `--muted`), `1px` 헤어라인 구분선(`--border`), 충분한 여백으로 표현한다.

2. **Widget Form Diversity (의미에 맞는 컨트롤 형태 선택)**
   - 모든 조작을 똑같은 `outline` 버튼 벽으로 나열하지 않는다.
   - **숫자 증감(`number` + `increment`):** `[-] [현재값] [+]` 형태의 컴팩트한 수평 **Numeric Stepper**로 배치한다.
   - **상호 배타 선택(`choice` / `select`):** 흩어진 버튼 대신 연결된 트랙 위의 **Segmented Pill**로 묶는다.
   - **이진 상태(`toggle`):** LED 상태 인디케이터 점이 포함된 **Indicator Toggle**로 현재 On/Off 상태를 즉시 인지시킨다.
   - **타이머(`timer` / `timer-group`):** 고정폭 숫자(`tabular-nums`)와 시작·정지·초기화가 정렬된 **Timer Console Bar**로 구성한다.
   - **일괄·초기화(`batch`):** 일반 조작과 분리된 하단 점선/보조 유틸리티 바에 배치한다.

3. **3–4 Step Typography & Tabular Numerals**
   - 화면당 명확한 3~4단계 타이포 위계만 사용한다(예: 11px 보조 메타 / 12px 컨트롤 라벨·본문 / 13~14px 카드 제목 / 18~20px 수치·타이머).
   - 점수, 타이머, 카운터, 리비전(`r1`), 순번(`01`) 등 변동하는 모든 수치에는 반드시 `font-variant-numeric: tabular-nums;`를 적용해 숫자 폭 변화로 레이아웃이 흔들리지 않게 한다.

4. **Explicit CSS Transitions (명시적 트랜지션)**
   - `transition: all ...` 사용을 금지한다.
   - 애니메이션이 필요한 속성(`background-color`, `border-color`, `color`, `box-shadow`, `opacity`)만 명시적으로 나열한다. `@media (prefers-reduced-motion: reduce)`를 존중한다.

---

## 2. WebCg-k Broadcast Domain Overlay

1. **Strict Tally & Dual-Surface Semantic Tokens**
   - 컴포넌트 CSS에 `#b45309`, `#fbbf24`, `#fff` 같은 하드코딩 색상 값을 쓰지 않는다.
   - 저작 화면(`:root` 라이트 / `.dark` 다크)과 고정 다크 송출 콘솔(`body:has(.playout-workspace)`) 양쪽에서 대비가 유지되도록 시맨틱 토큰만 사용한다:
     - **PVW (대기/미리보기):** `--pvw`, `--positive-bg`, `--positive-text`
     - **PGM (생방송 송출 중):** `--pgm`, `--live-bg`, `--live-text`
     - **갱신 필요/경고:** `--warning-bg`, `--warning-text`
     - **중립/서피스:** `--background`, `--card`, `--subtle`, `--muted`, `--border`, `--foreground`, `--muted-foreground`

2. **Live-Safety Action Separation (생방송 오작동 방지)**
   - **즉시 송출/전환 트리거**(`PVW → PGM`, `다음`)와 **PGM 숨김**(`송출 종료`), **파괴적/초기화 액션**(`초기값 복원`, `변경 되돌리기`, `점수 초기화`, `패널에서 제거`)을 시각적으로 명확히 구분하고 간격을 둔다.
   - 파괴적/초기화 버튼은 `ghost` 또는 보조 톤으로 시각적 무게를 낮춰 긴박한 생방송 중 오클릭을 방지한다.

3. **Sticky Dialog Chrome & Human-Readable Labels**
   - 모달 다이얼로그는 `[data-slot="dialog-header"]`와 `*-footer`를 스크롤 영역 밖에 `flex-shrink: 0`으로 고정한다. 절대 액션 버튼을 스크롤 본문(`*-body`) 안에 넣지 않는다.
   - `g_...` 같은 내부 ID를 사용자에게 주 텍스트로 노출하지 말고, 매핑/카탈로그에서 사람이 읽을 수 있는 제목을 조회해 표시한다(ID는 필요 시 `title` 속성으로만 보조).

4. **Container-Query Docking Resilience & Localization**
   - 송출 워크스페이스 패널은 사용자가 자유롭게 리사이즈·도킹하므로 `@container`와 `minmax(0, 1fr)`로 좁은 패널(320~420px)에서도 깨지지 않게 설계한다.
   - 재사용 컴포넌트(`.html-controls` 등)는 외부 파일의 임의 픽셀 오버라이드에 의존하지 않고 컴포넌트 스스로 `container-type: inline-size`와 `@container`로 자립형 반응형 레이아웃을 유지한다.
   - Studio UI 폰트 크기는 고정 `px` 대신 `calc(Npx * var(--ui-font-scale, 1))`를 사용해 개인설정 글자 크기 배율과 동기화한다.
   - z-index 계층은 임의 매직 넘버 대신 `style.css`의 표준 스케일(`--z-base: 1`, `--z-sticky: 6`, `--z-overlay: 10`, `--z-panel: 20`, `--z-floating: 35`, `--z-menu: 50`, `--z-modal: 80`)을 사용한다.
   - Studio의 모든 한국어 UI 문자열은 `tr("...")`로 감싸고 `apps/studio/src/i18n/en.json`에 대응 번역을 추가한다.
   - 기존 접근성 역할(`role`, `aria-label`, `aria-pressed`) 및 테스트 계약 텍스트를 임의로 훼손하지 않는다.

---

## 3. Pre-Delivery Verification Checklist

- [ ] `corepack pnpm run check:v2` (TypeScript + Biome + OpenAPI) 통과
- [ ] `corepack pnpm run test:v2` (특히 `studio-i18n.test.ts`, `html-controls.test.ts`, `html-editor-layout.test.ts`, `html-ai-schema-parity.test.ts`) 통과
- [ ] Playwright 시각 스크린샷 캡처 후 직접 확인:
  - 좁은 컨테이너(패널 도킹) 및 넓은 컨테이너에서 라벨 겹침/잘림 여부
  - 모달 푸터 고정 및 스크롤 영역 정상 동작 여부
  - 라이트/다크(송출 콘솔) 대비 및 Tally 색상 식별성
