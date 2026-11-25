# WebCG-K 송출 제어 지연 개선 아키텍처 결정 기록 (ADR)

## 1. 문제 배경 및 Phase 0 기준선 실측 요약

실시간 송출 화면에서 PVW는 즉각 반응하지만 PGM 및 최종 렌더 출력에서 연타가 차단되고 `"출력 확인 중"` 팝업과 함께 지연이 발생하던 원인을 Phase 0에서 구간별 실측으로 분해했다.

- **DB 커밋 및 인증(`POST /commands`):** p50 `27.25ms` (병목 아님)
- **첫 시각 프레임(`inputToFirstStyleFrameMs`):** p50 `78.27ms` (화면 출력 시작 자체는 빠름)
- **핵심 병목(`startToAppliedMs`):** p50 `359.5ms` (300ms 페이드), `1159.9ms` (1000ms 페이드) — 렌더러가 전환 애니메이션이 완전히 끝날 때까지 `/applied`를 보류해 `pendingCommandId`가 세션을 점유
- **HTML 카드 첫 송출(`M3-B`):** `hover` 시 `take` 사전 스테이징 미지원 및 클릭 시점 `/output-preparations` 직렬화로 버튼 재활성화까지 p50 `1147.3ms`
- **Native Motion(`M3-C`):** 스텝 재생 중 `NEXT`를 `playout_session_busy`(409)로 거부하여 600ms 모션 기준 p50 `2336.92ms` 차단

---

## 2. 결정 사항 (Why & Trade-offs)

### ① 제어면(Control-Plane)과 데이터면(Data-Plane) 완료 분리
- **선택:** `SessionCompositeOutput.commit()`에서 CSS `fade` 입·퇴장 애니메이션(`startEnteringFade`, `startExitingFade`)을 비차단(non-blocking) WAAPI 태스크로 분리하고, 컴포지터 활성화 직후 `reportStart`를 1-rAF 경로로 앞당겨 `/started` → `/applied`가 300ms/1000ms 페이드 종료를 기다리지 않고 완료되도록 변경했다.
- **트레이드오프:**
  - 장점: `pendingCommandId` 점유 시간이 애니메이션 길이와 무관하게 단축되고, 불필요한 상태 폴링과 제어 잠금이 사라진다.
  - 보완 장치: 동일 블록 재진입 시 이전 퇴장 레이어를 `flushExiting`으로 즉시 회수하고, 픽셀 예산을 초과하는 고속 연타에서도 `flushExiting`으로 메모리를 회수하며, `LocalProgramMonitor`의 `"출력 확인 중"` 배지는 200ms 디바운스를 두어 정상 응답(~100ms 이하)에서 깜빡이지 않게 했다.
  - 예외 유지: `CUT`, `builtin` HTML out 훅, 명시적 Native Motion `out()`은 기존 완료 보장을 유지하되, 상위 `TAKE`/`CUT` 선점 시 `generation` 펜싱으로 즉시 취소된다.

### ② 옵션 3 (혼합 제어: 선점 Interrupt + 동일 그래픽 Coalescing 큐)
- **선택:**
  1. **다른 위치/그래픽 `TAKE` 및 `CUT` (즉시 선점):** `playoutExecuteSchema`에 선택적 `supersedePending: true`와 `supersedeCommandId`를 추가해, `CUT`·`unconfirmed`·`reconciliationRequired`가 아닌 직전 `pending` 명령을 서버 트랜잭션 안에서 `"unconfirmed"`(`reason: "superseded_by_command"`)로 정리하고 최신 `desired.snapshot` 위에서 즉시 새 명령을 수락한다.
  2. **동일 그래픽 다단계 `NEXT` (즉시 스텝 점프 / 짧은 병합 큐):** Studio `usePlayoutExecution`에서 `POST /commands` 왕복(~27ms) 도중 들어오는 입력은 소형 `queuedIntent`에 병합하고, Native Motion 재생 중 `NEXT`는 `{ kind: "next", ..., interruptPlaying: true }`로 즉시 다음 스텝에 진입한다.
- **트레이드오프 및 보안 불변식:**
  - 인과성 검증: `supersedeCommandId`가 이미 직전에 `applied`된 경합 상황에서는 해당 ID의 완료 사실과 해시가 일치할 때만 연속 수락하고, 제3자의 개입이나 `CUT` 이후에는 `409 playout_progress_conflict`로 거부한다.
  - 권한 보호: 비리스(non-lease) HTML 조작자가 타임라인 명령을 선점할 수 없도록 `supersededPending.controlScope !== "html"`인 경우 반드시 `leaseGuard`를 적용한다.
  - 하위 호환성: `supersedePending`이나 `interruptPlaying`을 생략한 기존 클라이언트·자동화 요청은 기존 `409 playout_session_busy` 동작을 그대로 유지한다.

### ③ HTML 카드 사전 준비(Pre-staging) 및 비차단 후속 조회
- `playoutWarmActionSchema`와 `stage()`/`sync()` 인라인 허가 대상에 `take`를 추가하고, `HtmlCard`가 PVW 선택 상태에서 자동으로 `take` 후보를 사전 스테이징하도록 개선했다.
- 명령 전송(`write`) 완료 시 불필요한 동기 `refresh()` 대기를 제거해 PG `LISTEN/NOTIFY`(`watchPlayout`) 기반으로 상태를 수렴하고 잠금을 즉시 해제한다.

### ④ 송출 중단(CUT) 1-클릭 즉시 전파 (Phase 1)
- **원인:**
  1. `usePlayoutExecution.cut()`이 `localPgm`을 낙관적으로 비우지 않아, 왕복 완료 전까지 운영자 PGM 화면에 이전 그래픽이 남아 사용자가 재클릭(`forceStop`)을 유발했다.
  2. API `sync()`가 `cut` 명령에 `inline permit`을 발급하지 않아 빈 화면 전환인데도 렌더러가 `POST /ready` 왕복과 `2-rAF`(최대 100ms) 대기를 추가로 수행했다.
  3. `SessionRenderer.acknowledge()`가 이전 ACK 중단(`abort`) 직후 새 영수증(`this.unreported`)을 `finally`에서 재개하지 못해 보고가 다음 `/sync` 주기까지 지연될 수 있었다.
- **결정 및 트레이드오프:**
  - `cut()` 클릭 즉시 `localPgm.start()`로 빈 스냅샷을 낙관적 전환하고, 서버가 선행 `TAKE` 완료를 반영하는 도중 `pendingCommandId === cutCommandId`인 중간 관측이 오더라도 낙관적 blank 화면을 되돌리지 않도록 `LocalPgm.observe()`를 보호한다.
  - `PlayoutSessionStore.sync()`에서 `cut` 명령에 대해 즉시 `issuePermit()`으로 `inline permit`을 발급하고, 렌더러는 `1-rAF`(16ms 상한) `paintCut()`으로 빈 화면 커밋을 마친 뒤 기존 `/started` → `/applied` 순서 보장(최대 40ms)을 유지하면서 `POST /ready` 왕복과 `2-rAF` 대기를 제거한다.
  - `"송출 중단"` 버튼의 고정 라벨·위치·에스컬레이션(`cutPending` 시 `forceStop` 가능)은 안전 불변식으로 유지한다.

---

## 3. 검증 경계 (Software vs Broadcast Hardware)

본 ADR과 함께 수행한 모든 단위 테스트, 통합 테스트, Playwright 브라우저 테스트 및 M1/M3 지연 측정은 **로컬 PostgreSQL·Fastify API·Chromium `rAF`/DOM 환경의 소프트웨어 검증** 결과이며, 실제 **CasparCG 서버, DeckLink 카드, 물리 SDI 출력 장비에 대한 실물 검증을 대체하지 않는다.**
