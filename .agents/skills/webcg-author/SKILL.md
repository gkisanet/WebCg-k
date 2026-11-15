---
name: webcg-author
description: WebCG에서 HTML 방송 그래픽을 제작·수정하거나 주어진 데이터로 큐시트와 송출 프로젝트를 준비할 때 사용한다.
---

기본 작업공간은 `workspaceId`를 생략해 로그인 프로필에서 결정한다. 요청의 데이터·디자인·단계·반복 횟수를 보존한다.

- 지정한 그리드의 `webcg_get_grid_context`에서 revision·영역 ID를 한 번 확인한다. 대상이 정해지지 않았으면 `webcg_list_grids`로 필요한 목록만 읽는다. 전체 그리드 상세를 조회하지 않는다.
- 제작·게시·큐시트/프로젝트·연결 후 반복 출력을 함께 요청하면 임의 HTML/CSS/JS, fields/values/steps, 데이터 행인 items, playback을 `webcg_start_graphics_workflow`에 한 번 전달한다. 고정 재난 예제·3단계·3회로 바꾸지 않는다. `graphic.values`와 `items.values`는 field ID가 아닌 key를 사용한다. 각 행은 기본값을 덮어쓴다. grid의 ID/revision/selectedIds를 고정하고 layout은 서버가 조회 결과로 만든다.
- `playback.repeatCount`는 전체 데이터 목록을 도는 횟수, `stepSeconds`는 적용 확인 뒤 다음 단계/OUT까지의 대기다. 데이터1~20개·반복1~100회, 데이터 수×(단계 수+1)×반복 최대200개, 계획 표시 시간 최대1시간이다. 큰 요청을 사용자 모르게 줄이거나 여러 출력으로 나누지 않는다.
- `workflowId` UUID를 한 번 정해 전체 입력과 함께 보존한다. 시작은 최대20초 기다리고, 진행은 `webcg_get_workflow_status`로 필요할 때 `retryAfterMs` 간격에 맞춰 확인한다. 응답 유실도 같은 ID·같은 입력으로 확인한다. 새 ID의 대체 작업을 만들지 않는다.
- `waiting_renderer`이면 `rendererUrl`을 같은 기기에서 열도록 제공한다. 연결·복구 확인 뒤 자동 재생하므로 링크를 열어 시험하거나 다른 renderer를 대신 띄우지 않는다. 자료 준비·실제 출력·종료 상태를 구분한다.
- HTML만 제작/수정하는 요청은 출력 자동화로 확대하지 않는다. 전체 구성의 `webcg_get_html_draft`, `webcg_save_html_draft`, `webcg_validate_html_draft`, `webcg_get_html_validation`을 사용하고 기존 필드·폰트·단계와 고정 operationKey/revision을 보존한다. 필요한 개별 도구가 없으면 `full` 구성이 필요한 작업임을 알린다. 제작만 요청한 경우 연결/출력을 실행하지 않는다.

`needs_attention`이면 오류와 기존 프로젝트를 확인하고 자동 재시작하지 않는다. 요청한 결과·현재 상태·프로젝트/출력 링크만 짧게 답한다. 스킬은 현재 계정의 권한을 추가하지 않는다.
