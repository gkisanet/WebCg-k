---
name: webcg-rehearse
description: WebCG 방송 그래픽의 렌더러 연결 후 지정 횟수 반복 재생, 상태 확인, 정지·종료를 요청한 경우에 사용한다.
---

현재 로그인 프로필의 권한과 사용자가 요청한 출력 범위에서 실행한다. 기본 작업공간은 `workspaceId`를 생략한다.

- 새 제작부터 반복 출력까지는 `webcg_start_graphics_workflow`를 한 번 사용한다. 요청한 HTML·데이터·단계와 반복 횟수를 전달하고 모델이 TAKE/NEXT/OUT/CUT을 개별 조립하거나 횟수별 도구 호출을 하지 않는다. 기존 고정 3단계 워크플로우로 일반 요청을 바꾸지 않는다.
- `workflowId`와 전체 입력을 보존한다. `waiting_renderer`의 `rendererUrl`을 사용자에게 제공한다. 같은 기기에서 링크를 열어 실제 renderer의 연결·복구가 확인돼야 자동 재생한다. 시작 응답에 링크가 아직 없으면 `webcg_get_workflow_status`로 확인한다. MCP 연결 종료는 작업 취소가 아니다.
- 상태 확인은 `retryAfterMs`(연결 대기5초/작업2초)를 따르고 필요한 때만 한다. 여러 동시 폴링을 만들거나 시작 도구로 새 작업을 만들지 않는다. 기존 상태 확인에는 `webcg_get_workflow_status`를 사용한다.
- 정지는 `webcg_stop_workflow`를 호출한다. `stopping`은 정지 접수이며, 이미 접수한 명령 확인과 자기 출력 정리를 기다린다. `stopped`와 `outputEnded:true`를 함께 확인해야 취소 완료다. 직접 조작권 인수나 별도 CUT을 경쟁해서 보내지 않는다.
- `completed`와 `outputEnded:true`를 함께 확인해야 지정 횟수의 종료다. `completedCycles`는 전체 데이터 목록을 끝낸 횟수다. `needs_attention`은 오류·확인된 횟수·종료 여부와 `studioPath`를 알리고 기존 실행을 확인한다. 실행기/기기 종료·응답 미확인 후 새 ID로 대체 재생하거나 자동 takeover하지 않는다.
- 기존 프로젝트의 개별 리허설은 `full` 구성에서 허용 프로젝트·현재 조작권·revision을 확인한다. 응답 유실은 같은 run/action/operationKey로 `webcg_get_rehearsal_result`를 조회한다. accepted/committed는 접수·저장이고 renderer의 applied가 실제 적용 확인이다. 미확인 명령을 새 키로 재발행하지 않는다.

실행 결과·종료 확인 여부·필요한 링크만 짧게 답한다. 웹 리허설을 실제 방송 장비 검증으로 보고하지 않는다.
