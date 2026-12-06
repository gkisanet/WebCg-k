---
name: webcg-rehearse
description: WebCG 방송 그래픽의 렌더러 연결 후 지정 횟수 반복 재생, 상태 확인, 정지·종료를 요청한 경우에 사용한다.
---

현재 로그인 프로필의 권한과 사용자가 요청한 출력 범위에서 실행한다. 기본 작업공간은 `workspaceId`를 생략한다.

## 1. 동시 레이어 · Title-Safe · 방송 출력 리허설 기준

- **다중 레이어(Multi-Layer) 검증**: 실제 방송처럼 `top`(LIVE/장소 버그 또는 스코어버그), `side`(OTS 데이터·차트 카드), `lower`(인물 애스턴·인용·Q&A) 레이어가 동시에 ON AIR 되었을 때 서로 겹치거나 출연자 얼굴 보호 영역을 침범하지 않는지 확인한다.
- **투명 알파 · 모션 종료 검증**: 각 그래픽의 배경은 투명(`transparent`)이어야 하며, `OUT` 명령 시 잔상(ghosting)이나 불완전한 퇴장 없이 WAAPI 애니메이션 종료 후 깨끗하게 제거되어야 한다. `CUT` 은 즉시 소거 동작으로 확인한다.
- **연속 데이터 전환 확인**: 스코어·시계·Q&A·단계 전환(`NEXT`) 시 `tabular-nums` 고정폭과 컨테이너 크기 안에서 글자 잘림(clipping)이 발생하지 않는지 확인한다.

## 2. WebCG MCP 리허설 프로토콜

- 새 제작부터 반복 출력까지는 `webcg_start_graphics_workflow`를 한 번 사용한다. 요청한 HTML·데이터·단계와 반복 횟수를 전달하고 모델이 TAKE/NEXT/OUT/CUT을 개별 조립하거나 횟수별 도구 호출을 하지 않는다. 기존 고정 3단계 워크플로우로 일반 요청을 바꾸지 않는다.
- `workflowId`와 전체 입력을 보존한다. `waiting_renderer`의 `rendererUrl`을 사용자에게 제공한다. 같은 기기에서 링크를 열어 실제 renderer의 연결·복구가 확인돼야 자동 재생한다. 시작 응답에 링크가 아직 없으면 `webcg_get_workflow_status`를 확인한다. MCP 연결 종료는 작업 취소가 아니다.
- 상태 확인은 `retryAfterMs`(연결 대기 5초/작업 2초)를 따르고 필요한 때만 한다. 여러 동시 폴링을 만들거나 시작 도구로 새 작업을 만들지 않는다. 기존 상태 확인에는 `webcg_get_workflow_status`를 사용한다.
- 정지는 `webcg_stop_workflow`를 호출한다. `stopping`은 정지 접수이며, 이미 접수한 명령 확인과 자기 출력 정리를 기다린다. `stopped`와 `outputEnded:true`를 함께 확인해야 취소 완료다. 직접 조작권 인수나 별도 CUT을 경쟁해서 보내지 않는다.
- `completed`와 `outputEnded:true`를 함께 확인해야 지정 횟수의 종료다. `completedCycles`는 전체 데이터 목록을 끝낸 횟수다. `needs_attention`은 오류·확인된 횟수·종료 여부와 `studioPath`를 알리고 기존 실행을 확인한다. 실행기/기기 종료·응답 미확인 후 새 ID로 대체 재생하거나 자동 takeover하지 않는다.
- 기존 프로젝트의 개별 리허설은 `full` 구성에서 허용 프로젝트·현재 조작권·revision을 확인한다. 응답 유실은 같은 run/action/operationKey로 `webcg_get_rehearsal_result`를 조회한다. accepted/committed는 접수·저장이고 renderer의 applied가 실제 적용 확인이다. 미확인 명령을 새 키로 재발행하지 않는다.

실행 결과·종료 확인 여부·필요한 링크만 짧게 답한다. 웹 리허설(브라우저 렌더러·Playwright) 결과를 실제 방송 송출 장비(SDI·CasparCG·DeckLink) 검증으로 보고하지 않는다.
