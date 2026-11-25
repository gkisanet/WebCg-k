# WebCG-K HTML 제어 카드 3계층 상태 관리 아키텍처 결정 기록 (ADR)

## 1. 문제 배경
기존 송출 화면의 HTML 제어 카드에서 운영자가 `PVW → PGM`으로 그래픽을 송출한 뒤:
1. 적용 확인 시점에 로컬 초안(`draft`)을 삭제하고 이후 표시 상태를 PGM의 `layer.input`에만 의존하고 있었다.
2. `송출 종료(OUT)`를 실행해 PGM 레이어가 제거되면 `htmlWorkingUsage()`가 즉시 프로젝트 초기값(`block.usage`)으로 되돌아가며, `ProjectWorkspace`가 `cardPreview`까지 해제해 PVW 화면에서도 사라졌다.
3. 결과적으로 운영자가 **"잠시 PGM에서만 숨기고, 수정된 입력·단계 상태를 유지한 채 PVW에서 이어서 다듬다가 다시 PGM에 올리는"** 유연한 운영이 불가능했다.

---

## 2. 결정 사항 (Why & Trade-offs)

### ① 3계층 상태 분리 (`Project Source` / `Standby JSONB` / `On-Air Snapshot`)
HTML 카드의 작동 상태를 역할별로 명확히 분리했다.
1. **Project Source (`playout_preparations.document`):** 큐시트/타임라인 기준 원본. `playout.edit` 권한으로 명시적 저장 시에만 변경되며 `project.revision`을 증가시킨다.
2. **Standby State (`v2_authoring.playout_html_card_states` JSONB):** 프로젝트·블록 단위의 유연한 대기/작업 상태(`htmlInputs`, `htmlStep`, `publicationRef`). **전용 테이블**에 저장하여 타임라인 편집이나 다중 운영자 작업과 `project.revision` 충돌(`409`)을 일으키지 않으며, `playout.rehearse` 권한으로 즉시 갱신·복원된다.
3. **On-Air Snapshot (`playout_sessions.document`):** 실제 출력 창에서 확인된 실행 스냅샷.

### ② 결정 우선순위 및 스키마 진화 안전성
- `htmlWorkingUsage()` 우선순위: `로컬 편집 초안(draft)` > `실제 PGM 레이어(layer.input)` > `Standby JSONB` > `Project Source(block.usage)`.
- HTML 게시본의 필드 스키마는 그래픽마다 다르고 버전업으로 바뀔 수 있으므로, `mergeStandbyHtmlUsage()`가 현재 `publication.document`의 필드 타입·선택지·스텝 목록과 대조하여 호환되지 않는 값만 안전하게 `block.usage` 기본값으로 폴백한다.

### ③ 유연한 `PGM ↔ PVW` 전환 및 명시적 초기화
- `송출 종료(OUT)` 시 현재 PGM(또는 편집 중) 값을 `Standby JSONB`에 즉시 스냅샷하고 PVW 선택을 유지하여 **PGM에서 내리는 순간에도 상태가 보존**된다.
- 반대로 `PVW → PGM` 및 `다음(NEXT)` 진행 시에도 최신 상태를 Standby에 동기화하며, 초기값으로 되돌리고 싶을 때는 명시적인 `초기값 복원`으로만 Standby를 삭제한다.

---

## 3. 검증 경계 (Software vs Broadcast Hardware)
본 ADR과 함께 수행한 PostgreSQL 마이그레이션·API 통합 테스트·Studio 단위/브라우저 검증은 **로컬 PostgreSQL·Fastify API·Chromium 환경의 소프트웨어 검증** 결과이며, 실제 **CasparCG 서버, DeckLink 카드, 물리 SDI 출력 장비에 대한 실물 검증을 대체하지 않는다.**
