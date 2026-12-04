# ADR: 버튼 4계층 의도 규약(Button Intent System) 및 스튜디오 전 영역 UX 경량화

- 상태: 1단계(규약) + Case A/B(그래픽 에디터) + **Case C(송출 콘솔) · Case D(라이브 스튜디오 & 목록)** 완료
- 대상: `apps/studio/DESIGN.md`, `apps/studio/src/components/ui/button.tsx`, `apps/studio/src/style.css`, `apps/studio/src/features/graphic-editor/*`, `apps/studio/src/features/playout/*`, `apps/studio/src/features/live-studio/*`, `apps/studio/src/features/*`
- 관련 문서: [디자인 시스템](../apps/studio/DESIGN.md) · [에디터·워크플로우 ADR](EDITOR-WORKFLOW-ADR.md)

---

## 1. 배경 및 문제 정의 (Context & Why)

기존 스튜디오 UI 전수 점검 결과, 핵심 작업공간(`graphic-editor`, `playout`, `live-studio`) 전체에서 **`variant="outline"`(테두리+배경 상자)이 170개, `variant="ghost"`가 149개**에 달하는 **어포던스 인플레이션(Affordance Inflation)**이 발생하고 있었습니다.

1. **시각적 중첩과 소음 (Russian-Doll Box-in-Box):** 그래픽 에디터 애니메이션 툴바 우측(`.gm-quick-add`)은 툴바 → 테두리 상자 → 세그먼트 테두리 상자 → `outline` 버튼 3개 구조로 박스 안에 박스가 중첩되어 시선을 분산시키고, 왼쪽 재생 제어의 `퇴장`과 추가 버튼의 `퇴장`이 한 줄에서 충돌했습니다.
2. **비활성 버튼 무덤 (Disabled Graveyard):** 그래픽 에디터 상단 툴바(`.ga-toolbar`)는 24개 버튼을 상시 노출하고 있어, 도형을 선택하지 않은 상태에서도 17개 버튼이 회색 비활성 상태로 자리를 차지하며 정말 눌러야 할 핵심 행동(`저장`·`게시`)과 창작 도구의 시선 집중을 방해했습니다.

---

## 2. 아키텍처 결정: 4단계 의도 계층 (Button Intent System)

"테두리 모양"이 아니라 **사용자의 의도(Intent)** 기준으로 버튼 변형과 노출 조건을 4계층으로 재정의했습니다.

| 계층 | 구현 변형 | 시각 규격 | 허용 범위 |
| --- | --- | --- | --- |
| **Tier 1 · Commit** | `default` / `destructive` | 유일한 Solid Fill (`--primary` 또는 `CUT`/삭제 `--live-text`) | 뷰당 **1~2개** (`TAKE`, `CUT`, `저장` ↔ `게시` 중 상태별 활성 1개) |
| **Tier 2 · Mode Rail** | `.ui-segmented` | 외곽 보더 0 (`--muted`), 활성 탭만 `--card` 상승 | 상호 배타적 모드 전환 (`새 단계로 \| 현재 단계에 함께`, `등장 \| 변경 \| 퇴장`) |
| **Tier 3 · Quiet Tool** | `variant="quiet"` | 평소 보더 0 · 배경 0 · 그림자 0 (`--muted-foreground`), Hover 시 `--accent/75`, Pressed 시 `--accent`+`--primary` | 스튜디오 툴바·헤더·타임라인·인스펙터 도구의 **기본값** |
| **Tier 4 · Contextual** | 선택/호버 출현 | 평소 비노출 → 유효 대상 선택 시 우측 인스펙터 최상단 슬롯에 출현, 행 액션은 Hover/선택 시 부각 | 선택 조건부 도구(정렬·복제·스타일 복사·그룹·도형 결합·빠른 모션 추가) |

### 트레이드오프 (Trade-off)

- **장점:** 상시 노출 버튼 수를 대폭 줄여(예: 그래픽 에디터 상단 24개 → 8개) Figma·Linear 수준의 시각적 정숙함과 명확한 행동 동선(좌측 창작 → 캔버스 선택 → 우측 인스펙터 조작 → 상단 우측 단일 Commit)을 확보합니다.
- **단점 및 완화책:** 선택 조건부 버튼이 미선택 시 보이지 않아 기능 존재를 모를 수 있다는 우려에 대해, ① 미선택 인스펙터에 명확한 빈 상태 안내 문구를 유지하고 ② 선택 즉시 우측 인스펙터 최상단(Figma와 동일한 위치)에 정렬·구성·빠른 모션 셸프를 자동 출현시키며 ③ 기존 `aria-label` 및 접근성 role 이름을 100% 보존해 단축키·테스트·보조기술 호환성을 유지했습니다.

---

## 3. 그래픽 에디터 Case A / B 적용 내역

- **Case A (`MotionToolbar` + `MotionTrackInspector` + `MotionStepRow`):**
  - 상단 툴바의 `.gm-quick-add` 중첩 박스를 제거하고 순수 재생 제어 + 보더리스 스크러버 + `+ 단계 추가`(`quiet`)만 남겼습니다.
  - 도형 선택 시 우측 296px 도크 최상단에 `빠른 애니메이션 추가` 섹션이 조건부 출현하며, `도착 위치 잡기`는 활성 편집 중일 때만 Solid(`default`)로 강조됩니다.
  - 단계 행의 `+` / `···` 버튼은 평소 투명도를 낮춰(`0.28`) 트랙 가독성을 높이고 Hover/선택 시 선명해집니다.
- **Case B (`GraphicWorkbenchSurface` + `GraphicSelectionShelf` + `GraphicCanvas`):**
  - 상단 툴바를 `패널 토글(2) · 실행취소(2) · 창작 도구(5: 선택/텍스트/사각형/이미지/AI SVG) · 시작 구성(1)` 구조로 경량화했습니다.
  - 정렬 6종·복제·스타일 복사/붙여넣기·도형 결합/해제·그룹/해제·가로 자동 배치·삭제는 `GraphicSelectionShelf`로 통합해 1개 이상 선택 시에만 우측 속성 패널 최상단에 조용히 출현합니다.
  - 상단 문서 헤더는 변경 상태(`dirty`)에 따라 `저장` 또는 `게시` 중 **단 1개만 Solid**로 표시합니다.
  - 인스펙터·시험 입력·자산 패널 내부 액션(`부분 서식`, `자동 상자로 만들기`, `크롭/색 보정`, `SVG` 등)은 `variant="quiet"` + 보더리스 톤 Shift(`.ga-inspector-action`)로 통일해 상자 중첩을 없앴습니다.
  - 기존 상단 `.ga-stage-toolbar`(해상도/줌)와 하단 `.ga-stage-footer`(그리드/안전 영역/참고 이미지)를 **단일 하단 플로팅 캔버스 HUD**(`.ga-stage-footer` 알약 바)로 통합해 캔버스 세로 작업 공간을 확보하고, `글자 경계 정렬` 및 `참고 이미지` 제어는 대상 활성 시에만 HUD 상단 보조 행으로 맥락 출현하도록 정리했습니다.

---

## 4. 송출 콘솔(Case C) · 라이브 스튜디오 및 목록(Case D) 확장 내역

- **공통 톤 Shift 토큰 (`.ui-tonal-action`):** `apps/studio/src/style.css`에 보더 없는 톤 구분 버튼을 정의해 패널·카드 내부의 중간 중요도 동작이 `outline` 테두리 없이도 시각적 밀도를 유지하도록 했습니다.
- **Case C · 송출 콘솔 (`apps/studio/src/features/playout/*`, `apps/studio/src/connected/playout/*`):**
  - **방송 안전 불변식 유지:** `TAKE`, `CUT`, `조작하기`(`.playout-claim-control`), `확인한 배치로 변환 저장` 등 Tier-1 송출/안전 확정 버튼과 `data-pgm`/`data-pvw`/`.playout-block` 탤리 표시는 100% 보존했습니다.
  - **크롬 경량화:** 상단 `화면 구성`·`출력창`·`타임라인 초기화`, `PVW 위치` 스텝 아이콘 4종, 아웃라인/대기 목록 행, 인스펙터 `배치 적용`/`초안 버리기`, 마커·시간계획·HTML 카드·출력 클라이언트 유틸리티를 `quiet`(+ 중요 동작은 `.ui-tonal-action`)로 전환했습니다.
- **Case D · 라이브 스튜디오 & 목록 (`apps/studio/src/features/live-studio/*`, `CollectionTableSurface`, `BroadcastCards`, `cuesheet`, `program`):**
  - **헤더·모드 전환:** `LiveStudioSurface` 상단 도구를 `quiet`로 통일하고 `OBS 연결`은 미연결 상태에서만 Solid(`default`), 연결 후에는 `quiet`로 내려 화면의 유일한 Solid 중심을 `TAKE`/`CUT`에 집중시켰습니다.
  - **단일 PVW `TAKE` + Hover-Reveal:** `승인 (큐 추가)`는 Pine Tint(`.ls-confirm-btn`)로 정돈해 제안 카드가 여럿일 때도 Solid 경쟁을 없앴으며, 큐 카드에서는 현재 `preview` 대기 카드의 `TAKE`만 Solid로 유지하고 나머지 카드 및 순서·삭제 아이콘은 Hover-Reveal(`.ls-row-hover-action`)로 경량화했습니다.
  - **목록/상세 공통:** 테이블 페이지네이션(`CollectionTableSurface`), 대시보드 송출 카드(`BroadcastCards`), 큐시트·프로그램 목록/상세 유틸리티 버튼을 `quiet`(+ `.ui-tonal-action`)로 정리하고 모달 하단 `취소`/`닫기`만 `outline`으로 남겼습니다.
