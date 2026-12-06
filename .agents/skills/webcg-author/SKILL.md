---
name: webcg-author
description: WebCG에서 HTML 방송 그래픽을 제작·수정하거나 주어진 데이터로 큐시트와 송출 프로젝트를 준비할 때 사용한다.
---

기본 작업공간은 `workspaceId`를 생략해 로그인 프로필에서 결정한다. 요청의 데이터·디자인·단계·반복 횟수를 보존한다.

## 1. 방송 그래픽 아키텍처 · 안티슬롭(Anti-Slop) 품질 기준

HTML 방송 그래픽을 처음 설계하거나 참조 이미지·원고 자료로 제작 패키지를 구성할 때는 아래 방송 미술·타이포그래피 원칙(`webcg-broadcast-craft`)을 기본으로 적용한다.

- **투명 알파 캔버스 원칙**: 전체 화면 그래픽을 명시적으로 요청한 경우를 제외하고 `html, body { margin: 0; width: 100%; height: 100%; background: transparent; }` 를 유지한다. 화면 전체를 어두운 틸/그라데이션 박스로 덮지 않는다.
- **선명한 방송 플레이트 (0–2px 아키텍처)**: 둥근 SaaS 칩/필(`border-radius > 4px`), 네온 글로우, 장식용 이모지를 피하고 BBC/CNN/Bloomberg/FIFA 계열의 각진 매트 플레이트(`#0b0f17` 다크 슬레이트, `#f4f1ea` 웜 화이트 2단 구조, `4–6px` 세로 시그널 악센트 바 `#c8102e`·`#1d4ed8` 등)와 `Rec. 709` 고대비(`7:1` 이상)를 사용한다.
- **타이포 · 안전영역 · 수치 고정**: `'WebCG Preview', sans-serif` 로컬 폰트만 사용하고, 90% Title-Safe 영역 안쪽(`좌우 여백 >= 4%`, `하단 여백 >= 6%`)과 카메라 인물 보호 영역(얼굴·상반신 비침범)을 지킨다. 스코어·시계·퍼센트·통계에는 `font-variant-numeric: tabular-nums` 를 필수 적용한다.
- **모션 규격 (WAAPI)**: 단순 페이드 대신 `clip-path: inset(...)` 와 `translate3d` 기반의 절제된 방향성 와이프(`show` 280–420ms, `out` 200–240ms)를 구현하고 `settle`·`update`·`dispose`·`signal.abort` 를 반드시 지원한다. `CUT` 은 호스트가 즉시 처리하므로 별도 `cut` 지연을 넣지 않는다.

## 2. 참조 이미지 · 원고 자료 → 패키지 · 큐시트 · 송출 프로젝트 분별 설계

사용자가 **템플릿 참조 이미지**와 **대본·기사·데이터·경기 정보**를 함께 주면 다음 순서로 자산을 분별해 생성한다.

1. **구도 및 팔레트 추출**: 참조 이미지·스튜디오 스크린샷에서 출연자 얼굴/가림 금지 구간과 빈 여백(상단 버그, 좌/우 OTS 패널, 하단 애스턴 띠)을 판독해 `webcg_get_grid_context` / `webcg_list_grids` 로 적절한 그리드 영역(`selectedIds`)을 고르고 색상·2단 계층을 정한다.
2. **역할별 다중 그래픽 분별**:
   - `top` (상단 버그): `LIVE · 현장명`, 챕터, 스포츠 스코어버그(3자리 코드·팀 컬러 바·경기 시계)
   - `side` (OTS/데이터): 핵심 지표 비교·출처·교체 슬라이드 등
   - `lower` (하단 자막): 인물 애스턴(2줄 이내: 이름 + 직함/소속), 핵심 인용구, 시청자 Q&A
3. **큐시트 vs 송출 프로젝트 구분**:
   - **큐시트(Cue Sheet)**: 편성 순서·발화 맥락·출연자별 `data-field` 입력값(`headline`, `subtext`, `badge`, `author` 등)을 채운 편집용 런다운.
   - **송출 프로젝트(Playout Project)**: 큐시트 항목을 그리드 영역(`selectedIds`)과 실제 렌더러 재생 단계·반복 타임라인에 바인딩한 온에어 송출 실행 단위.

## 3. WebCG MCP 워크플로우 계약

- 지정한 그리드의 `webcg_get_grid_context`에서 revision·영역 ID를 한 번 확인한다. 대상이 정해지지 않았으면 `webcg_list_grids`로 필요한 목록만 읽는다. 전체 그리드 상세를 조회하지 않는다.
- 제작·게시·큐시트/프로젝트·연결 후 반복 출력을 함께 요청하면 임의 HTML/CSS/JS, fields/values/steps, 데이터 행인 items, playback을 `webcg_start_graphics_workflow`에 한 번 전달한다. 고정 재난 예제·3단계·3회로 바꾸지 않는다. `graphic.values`와 `items.values`는 field ID가 아닌 key를 사용한다. 각 행은 기본값을 덮어쓴다. grid의 ID/revision/selectedIds를 고정하고 layout은 서버가 조회 결과로 만든다.
- `playback.repeatCount`는 전체 데이터 목록을 도는 횟수, `stepSeconds`는 적용 확인 뒤 다음 단계/OUT까지의 대기다. 데이터 1~20개·반복 1~100회, 데이터 수×(단계 수+1)×반복 최대 200개, 계획 표시 시간 최대 1시간이다. 큰 요청을 사용자 모르게 줄이거나 여러 출력으로 나누지 않는다.
- `workflowId` UUID를 한 번 정해 전체 입력과 함께 보존한다. 시작은 최대 20초 기다리고, 진행은 `webcg_get_workflow_status`로 필요할 때 `retryAfterMs` 간격에 맞춰 확인한다. 응답 유실도 같은 ID·같은 입력으로 확인한다. 새 ID의 대체 작업을 만들지 않는다.
- `waiting_renderer`이면 `rendererUrl`을 같은 기기에서 열도록 제공한다. 연결·복구 확인 뒤 자동 재생하므로 링크를 열어 시험하거나 다른 renderer를 대신 띄우지 않는다. 자료 준비·실제 출력·종료 상태를 구분한다.
- HTML만 제작/수정하는 요청은 출력 자동화로 확대하지 않는다. 전체 구성의 `webcg_get_html_draft`, `webcg_save_html_draft`, `webcg_validate_html_draft`, `webcg_get_html_validation`을 사용하고 기존 필드·폰트·단계와 고정 operationKey/revision을 보존한다. 필요한 개별 도구가 없으면 `full` 구성이 필요한 작업임을 알린다. 제작만 요청한 경우 연결/출력을 실행하지 않는다.
- 보안상 HTML 내 `<script>`/`<iframe>`/`<link>`/인라인 `on*=` 이벤트·외부 `@import`·외부 이미지 URL을 절대 사용하지 않고 오직 `data-field` 바인딩과 내장 `'WebCG Preview'` 폰트, `data:image/` 또는 인라인 SVG만 사용한다.

`needs_attention`이면 오류와 기존 프로젝트를 확인하고 자동 재시작하지 않는다. 요청한 결과·현재 상태·프로젝트/출력 링크만 짧게 답한다. 스킬은 현재 계정의 권한을 추가하지 않는다.
