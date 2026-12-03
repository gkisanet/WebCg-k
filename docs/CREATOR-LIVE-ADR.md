# ADR: AI-First 라이브 퀵 스튜디오 (Creator Live Hub)

- 상태: Phase 1 ~ 2 구현 완료
- 대상: `packages/contracts/src/live-studio.ts`, `apps/api/src/live-studio-relay.ts`, `apps/renderer/src/LiveStudioOutput.ts`, `apps/studio/src/features/live-studio/*`, `apps/studio/src/connected/live-studio/ConnectedLiveStudio.tsx`
- 관련 문서: [구조 설명](ARCHITECTURE.md) · [에디터·워크플로우 ADR](EDITOR-WORKFLOW-ADR.md) · [검증 범위](VALIDATION.md)

---

## 1. 배경 및 문제 정의 (Context & Why)

기존 WebCg-k는 **방송국 조직(기자·PD·디자이너·송출 오퍼레이터·엔지니어)**이 역할을 안전하게 분담하고 사고를 예방하도록 설계되어 있습니다.
콘웨이의 법칙(Conway's Law)에 따라 소프트웨어의 화면 구조도 "초안 작성 → 게시(Freeze) → 큐시트 매핑 → 송출 프로젝트 → 리허설/송출"이라는 다단계 승인 파이프라인을 따릅니다.

하지만 **유튜브 라이브·1~2인 지식/대담 스트리밍** 현장에서는 전제가 다릅니다.

1. **수작업 그래픽 에디터의 병목:** 크리에이터 팀에는 전담 모션 디자이너가 없는 경우가 많습니다. 생성형 AI와 MCP 도구가 방송용 HTML/CG를 자동 제작할 수 있는 환경에서, 매 방송마다 수동으로 레이어를 배치하고 버전을 게시하는 과정은 진입 장벽이 됩니다.
2. **화면 공유(PiP)와 방송 CG 오버레이의 문법 차이:** 모니터링 화면을 같이 보는 PiP 방식과 달리, 출연자가 카메라 구도에 자연스럽게 몰입하는 대담·해설 라이브에서는 **출연자 얼굴을 가리지 않는 고정 카메라 안전 영역(Safe Zone)** 위에 투명 배경(Alpha) CG가 얹혀야 합니다.
3. **비정형 실시간 소스의 즉각적 자막화:** 대본, 유튜브 라이브 채팅 질문(Q&A), 즉석 PD 메모, JSON/수치 데이터를 미리 정교한 스키마에 맞추기보다, AI에게 그대로 던져 **제안(Proposal)**을 받고 운영자가 **승인(Confirm)** 한 번으로 방송에 올리는 흐름이 필요합니다.

---

## 2. 아키텍처 결정 (Decision: Option B — Dual-Track Creator Hub)

별도 저장소로 포크하여 공통 엔진을 복제(Option C)하거나 기존 방송국 Pro 화면을 덮어쓰는 대신, **검증된 WebCg-k 코어(렌더러·프로그램 출력·AI 큐시트 API·그리드·MCP) 위에 독립된 크리에이터 허브(`/live-studio/`)를 얹는 Option B**를 채택했습니다.

### 대안 비교 (Trade-off)

| 선택지 | 장점 | 단점 / 리스크 | 결론 |
| --- | --- | --- | --- |
| A. 기존 방송국 UI에 기능 덧붙이기 | 변경 파일 수 최소 | 방송국용 복잡한 메뉴·단계가 크리에이터 경험을 저해 | 기각 |
| **B. 공통 코어 위 독립 `/live-studio/` 허브** | 렌더러·OBS 출력·AI API·그리드·권한을 그대로 재사용하면서 1~2인용 단일 화면 경험 제공, Pro 화면 무손상 | Phase 1 이후 유튜브 채팅/STT 등 커넥터 확장 시 별도 어댑터 계층 필요 | **채택** |
| C. 별도 레포로 완전 분리 포크 | 방송국 모델 완전 제거 가능 | 렌더러·인증·OBS 출력·계약 검증을 이중 유지보수해야 함 | 보류 (시장 검증 후 재검토) |

---

## 3. 4단계 Human-in-the-Loop 파이프라인 구조

```mermaid
flowchart LR
  subgraph S1["1. 데이터 피드 입력"]
    F1["대본·자료 (script)"]
    F2["유튜브 Q&A (qa)"]
    F3["데이터 피드 (data_feed)"]
    F4["즉석 한 줄 (live_note)"]
  end

  subgraph S2["2. AI 제안 엔진"]
    A1["서버 AI (/ai/cuesheets)"]
    A2["로컬 결정적 파서 (폴백)"]
    A3["외부 AI · WebCG MCP JSON 가져오기"]
  end

  subgraph S3["3. Confirm Gate (인간 승인)"]
    G1["AI 제안함 (pending)"]
    G2["인라인 수정 / 구역 변경"]
    G3["승인(Confirm) 또는 거절"]
  end

  subgraph S4["4. 송출 & OBS 출력"]
    Q1["승인된 송출 큐"]
    M1["카메라 구도 안전영역 모니터"]
    T1["TAKE / 다음 TAKE / OUT / CUT"]
    O1["OBS 브라우저 소스 (1920x1080 Alpha)"]
  end

  F1 --> A1
  F2 --> A2
  F3 --> A2
  A1 -. "미설정/장애 시 자동 폴백" .-> A2
  A1 --> G1
  A2 --> G1
  A3 --> G1
  G1 --> G2 --> G3 --> Q1
  F4 -- "직접 입력 (선택적 즉시 송출)" --> Q1
  Q1 --> M1 --> T1 --> O1
```

### 핵심 설계 원칙

1. **Human-in-the-Loop Confirm Gate:** AI가 생성하거나 외부 MCP에서 가져온 자막(`LiveProposal`)은 절대 자동으로 방송(ON AIR)되지 않으며, 반드시 운영자의 `승인 (큐 추가)` 또는 `모두 승인`을 거쳐야 `LiveQueueItem`으로 승격됩니다.
2. **Camera-Aware Safe Zones:** `1인 해설(solo-talk)`, `2인 대담(two-shot)`, `자료 화면 + 우측 진행자(slide-host)` 3종의 1920×1080 정규화 안전 영역과 출연자 보호 마스크를 `packages/contracts/src/live-studio.ts`에 단일 원천(Single Source of Truth)으로 정의했습니다. 이 좌표는 모니터 가이드, Pro 그리드 저장(`/catalog/grid`), 외부 AI/MCP 프롬프트 생성에 동일하게 재사용됩니다.
3. **API 키 없는 환경에서도 즉시 동작 (Zero-Key Graceful Fallback):** 연결 모드에서 서버 AI(`/ai/cuesheets`)가 설정되어 있으면 LLM 초안을 제안함으로 변환하고, 미설정이거나 일시적 장애 시 로컬 결정적 파서(`generateLocalLiveProposals`)로 자동 폴백해 라이브 진행이 멈추지 않습니다. 또한 `MCP · AI 연동` 모달로 외부 AI/MCP와 엄격한 JSON 규격(`liveProposalImportSchema`)으로 왕복할 수 있습니다.
4. **Pro Escape Hatch & 간편 메뉴 모드:** 크리에이터는 상단의 `간편 메뉴 모드`로 방송국 다부서 메뉴를 숨긴 채 작업할 수 있으며, 필요 시 카메라 구도를 Pro 그리드(`/catalog/grid`)로 저장하거나 `Pro 송출대`(`/playout/:projectId/`)로 즉시 전환할 수 있습니다.

---

## 4. Phase 2 실시간 커넥터 및 직접 OBS 투명 출력 브리지 (Why & Trade-offs)

Phase 1의 Confirm Gate 위에 실제 라이브 현장에서 바로 쓸 수 있도록 **3가지 실시간 파이프라인**을 추가했습니다.

### 4.1 직접 OBS 투명 출력 릴레이 (`Live Studio → API Long-Poll → Independent Renderer`)

- **Why:** 기존 방송국 Pro 송출(`program-output`)은 사전에 그래픽 초안 게시 → 큐시트 작성 → 송출 프로젝트 생성이 필요했습니다. 크리에이터가 `/live-studio/`에서 즉시 `TAKE / OUT / CUT` 한 자막을 **별도 송출 프로젝트 없이** OBS 브라우저 소스(1920×1080 Alpha)에 곧장 띄울 수 있도록 경량 실시간 릴레이를 구축했습니다.
- **프로토콜 트레이드오프 (HTTP Long-Poll vs WebSocket):**
  - 별도 WebSocket 서버 업그레이드나 외부 브로커(Redis) 없이 기존 Fastify API와 Vite/리버스 프록시에서 그대로 통과하도록 **경계 조건이 있는 HTTP Long-Poll**(`GET /api/v2/live-studio-output/:channelId/state?after=<rev>&waitMs=...`)을 채택했습니다.
  - 메모리 고갈 방지를 위해 채널 상한(`200`), 채널당 대기 연결 상한(`16`), 12시간 TTL 및 LRU 축출을 강제합니다.
- **렌더러 의존성 격리:** 독립 투명 출력 엔진(`apps/renderer/src/LiveStudioOutput.ts`, `?output=live-studio&channel=...#key=...`)은 React·스튜디오 UI를 일절 참조하지 않는 순수 Vanilla TS DOM 렌더러로 구현해 `apps/renderer` 번들 경계 규칙을 지킵니다. 데모(Reference) 모드에서는 동일 브라우저 `BroadcastChannel` 기반의 제로 크롬 `/live-output/` 라우트로 실시간 동기화를 검증합니다.

### 4.2 YouTube 라이브 채팅 커넥터 (`useYouTubeLiveChat.ts`)

- **이중 모드:** 방송 전 연습·테스트를 위한 **무키 리허설 채팅 시뮬레이션**과 실제 방송용 **YouTube Data API v3 폴링**을 함께 제공합니다.
- **질문 자동 추출 및 슈퍼챗 우선:** 한국어·영어 의문문 휴리스틱(`isYouTubeQuestion`)과 슈퍼챗 우선 정렬(`youtubeMessagesToLiveProposals`)을 적용하되, 수집된 모든 메시지는 예외 없이 **AI 제안함(`status: "pending"`)**에만 들어가며 운영자 승인 전에는 절대 송출되지 않습니다.

### 4.3 실시간 마이크 음성 인식 커넥터 (`useLiveSpeechFeed.ts`)

- 별도 유료 STT 키 없이 데스크탑 Chrome·Edge 내장 **Web Speech API(`ko-KR` / `en-US`)**로 진행자 발화를 실시간 버퍼링합니다.
- 2문장 자동 제안화 또는 원클릭 `자막 제안화`로 발화 문장을 AI 제안 파이프라인(`onServerSuggest` → 로컬 파서 폴백)에 공급합니다.

---

## 5. 보안 검증 체크리스트 (Security Verification)

1. **XSS 및 HTML 인젝션 방지:** 비정형 피드, 시청자 유튜브 채팅, 실시간 STT 발화, 외부 AI JSON 등 모든 입력은 `liveFeedEventSchema` / `liveProposalImportSchema` / `liveOutputPublishSchema` / `youtubeLiveMessageSchema`로 엄격한 Zod 검증을 거칩니다. 스튜디오 UI는 React JSX 자동 이스케이프, 독립 렌더러(`LiveStudioOutput.ts`)는 전량 `textContent` DOM 노드만 사용합니다(`dangerouslySetInnerHTML`, `innerHTML` 미사용).
2. **OBS 출력 접속 키 및 릴레이 격리:** `POST /api/v2/workspaces/:workspaceId/live-studio/channels`로 발급된 256비트 읽기 키는 서버에 SHA-256 해시로만 저장하고 `crypto.timingSafeEqual`로 상수 시간 검증합니다. URL에서는 `#key=` 프래그먼트에만 배치해 HTTP 로그·Referer 유출을 차단하며, React 메모리 상태에만 일시 보관하고 `localStorage`/`sessionStorage`에 기록하지 않습니다. 또한 워크스페이스 ID 일치를 매 쓰기 요청마다 확인해 크로스 워크스페이스 IDOR을 차단합니다.
3. **YouTube URL SSRF·키 유출 차단:** `parseYouTubeVideoId`는 `youtube.com`, `www.youtube.com`, `m.youtube.com`, `youtu.be` 호스트와 11자리 영상 ID만 화이트리스트 허용하며, Google API 엔드포인트(`https://www.googleapis.com/youtube/v3/...`)에만 요청합니다. YouTube API 키 역시 브라우저 메모리에만 임시 보관합니다.
4. **카메라 참고 캡처 파일 검증:** 스튜디오 카메라 스크린샷 미리보기는 `image/png`, `image/jpeg`, `image/webp` MIME 화이트리스트와 `10MB` 크기 상한을 적용하며, 브라우저 로컬 `ObjectURL`은 교체·언마운트 시 `URL.revokeObjectURL`로 즉시 해제합니다.
5. **권한 실패 안전(Fail-Closed RBAC):** 서버 AI 제안은 `cuesheet.edit`, OBS 릴레이 채널 발급·송출 상태 푸시는 `playout.rehearse`, 그리드 저장은 `draft.edit` 권한을 각각 확인하며 권한이 없으면 차단합니다.
6. **입력 중 단축키 오송출 방지:** `Space` 키의 `TAKE` 송출 단축키는 `INPUT`, `TEXTAREA`, `SELECT`, `BUTTON`, `contentEditable` 및 열린 모달 내부에서는 무조건 무시하여 자막 입력 중 의도치 않은 송출을 차단합니다.

---

## 6. 향후 로드맵 (Phase 3)

- **Phase 3 (AI 동적 HTML 그래픽 루프):** 카메라 안전 영역 좌표와 채널 스타일 브리프를 WebCG MCP / HTML AI에 전달해, 승인 시점에 맞춤형 HTML 모션 그래픽을 즉시 생성·게시·송출하는 End-to-End 자동화.
- **실장비 검증 항목 (별도 현장 검증 필요):** OBS Studio 실제 CEF 브라우저 소스 장시간 Alpha 합성 안정성, 실제 YouTube 라이브 방송의 프로덕션 API 쿼터 및 채팅 폭주 부하 테스트, 현장 마이크 잡음 환경에서의 Web Speech 인식률 점검.
