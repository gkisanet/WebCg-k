# ADR: AI-First 라이브 퀵 스튜디오 (Creator Live Hub)

- 상태: Phase 1 ~ 3 구현 완료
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

## 5. Phase 3 AI 동적 HTML 모션 그래픽 루프 (End-to-End Automation)

단순 고정형 텍스트 자막 카드의 시각적 한계를 넘어, **카메라 안전 영역에 맞춘 맞춤형 HTML/WAAPI 모션 그래픽을 AI로 즉시 생성·검증·송출**하는 End-to-End 루프를 구축했습니다.

### 5.1 아키텍처 선택 (Why: 기존 `@webcg/scene/html-runtime` 샌드박스 재사용)

- **트레이드오프:** AI가 생성한 HTML/CSS/JS 코드를 스튜디오나 OBS 렌더러의 메인 DOM에 직접 주입(`innerHTML` 등)하면 단 한 번의 프롬프트 인젝션이나 오작동으로 전체 방송 UI와 인증 세션이 탈취되거나 멈출 수 있습니다.
- **결정:** WebCg-k가 이미 검증해 둔 **`@webcg/scene/html-runtime` (`HtmlRuntimeClient`)**를 스튜디오 모니터(`LiveStudioMonitor`), AI HTML 모션 스튜디오 미리보기(`LiveHtmlStudioDialog`), 로컬 투명 출력창(`/live-output/`), 그리고 독립 OBS 렌더러(`apps/renderer/src/LiveStudioOutput.ts`) **4곳 모두에 동일하게 통합**했습니다.
  - 모든 AI/MCP HTML 그래픽은 **불투명 오리진(`origin === "null"`), `sandbox="allow-scripts"`, `referrerPolicy="no-referrer"`, nonce 검증 `MessageChannel`** 내부에서 실행됩니다.
  - 일반 카드 송출 시에는 초경량 Vanilla DOM 렌더러를 유지하고, `htmlGraphic`이 부착된 항목만 `@webcg/scene/html-runtime`을 동적 임포트하여 초기 로드 비용을 최소화했습니다.

### 5.2 이중 생성 경로 + Pro 라이브러리 승격

1. **서버 HTML AI (`/api/v2/workspaces/:id/ai/html/generate`) + 무키 로컬 합성 폴백:** 연결 모드에서 `draft.edit` 권한과 서버 HTML AI 모델이 설정되어 있으면 카메라 안전 영역(`1920×1080` 타깃 픽셀 박스)·스타일 브리프·사용자 연출 지시를 넘겨 맞춤형 패치를 생성합니다. 미설정·장애·데모 모드에서는 `synthesizeLiveHtmlDocument`가 4종 방송 모션(`키네틱 와이프`, `글래스 펄스`, `에디토리얼 리빌`, `데이터 인포 바`)과 WAAPI `show`/`out`/`settle` 훅을 즉시 합성합니다.
2. **외부 AI / Claude / Antigravity / WebCG MCP 패치 루프:** `LiveHtmlStudioDialog`에서 정확한 픽셀 좌표와 `data-field` 규격이 포함된 HTML 프롬프트를 복사하고, `{ html, css, js }` 패치를 `applyLiveHtmlPatch` 보안 필터와 샌드박스 실시간 미리보기로 검증한 뒤 곧장 큐 항목에 적용할 수 있습니다.
3. **HTML 그래픽 라이브러리 저장 (`/catalog/html`):** 라이브 중 만든 모션 그래픽을 원클릭으로 작업공간 HTML 라이브러리에 저장해, 방송 후 Pro HTML 에디터(`/html-graphics/:id/edit`)에서 영구 자산으로 다듬을 수 있습니다.

---

## 6. 보안 검증 체크리스트 (Security Verification)

1. **XSS 및 AI 생성 HTML 샌드박스 격리:** 비정형 피드·채팅·STT·외부 AI JSON은 엄격한 Zod 스키마로 검증하며, 기본 카드는 React JSX/`textContent`만 사용합니다. Phase 3 동적 HTML 그래픽은 `findLiveHtmlSecurityIssue`가 `<script>`, `<iframe>`, `<object>`, `<embed>`, `<link>`, `<form>`, 인라인 `on*=` 속성, CSS `@import`/외부 `url(...)`, 외부 `<img src="http...">` 및 120KB 초과 페이로드를 사전 차단하며, 실행은 항상 불투명 오리진 `sandbox="allow-scripts"` iframe(`@webcg/scene/html-runtime`)으로 완전 격리합니다.
2. **OBS 출력 접속 키 및 릴레이 메모리 격리:** `POST /api/v2/workspaces/:workspaceId/live-studio/channels`로 발급된 256비트 읽기 키는 서버에 SHA-256 해시로만 저장하고 `crypto.timingSafeEqual`로 상수 시간 검증합니다. URL에서는 `#key=` 프래그먼트에만 배치해 HTTP 로그·Referer 유출을 차단하며, React 메모리 상태에만 일시 보관하고 `localStorage`/`sessionStorage`에 기록하지 않습니다. 또한 채널 상한(200)과 HTML 코드 상한(120KB)으로 릴레이 메모리 사용량을 엄격히 제한하고, 워크스페이스 ID 일치를 매 쓰기 요청마다 확인해 IDOR을 차단합니다.
3. **YouTube URL SSRF·키 유출 차단:** `parseYouTubeVideoId`는 `youtube.com`, `www.youtube.com`, `m.youtube.com`, `youtu.be` 호스트와 11자리 영상 ID만 화이트리스트 허용하며, Google API 엔드포인트(`https://www.googleapis.com/youtube/v3/...`)에만 요청합니다. YouTube API 키 역시 브라우저 메모리에만 임시 보관합니다.
4. **카메라·영상·실시간 캠 참고 배경 검증:** 스튜디오 참고 배경(`useReferenceBackdropMedia.ts`)은 `image/png`·`image/jpeg`·`image/webp`(10MB 이하)와 `video/mp4`·`video/webm`(50MB 이하) 파일, 그리고 `getUserMedia({ video: ..., audio: false })` 기반 실시간 카메라/OBS 가상 카메라 스트림을 오직 **브라우저 메모리**에서만 미리보기 배경으로 사용합니다. 교체·언마운트 시 `URL.revokeObjectURL` 및 `track.stop()`을 즉시 호출하며, API 업로드·`localStorage` 저장·그래픽 출력 포함을 원천 차단합니다.
5. **권한 실패 안전(Fail-Closed RBAC):** 서버 AI 큐시트 제안은 `cuesheet.edit`, 서버 HTML AI 생성·그리드/HTML 라이브러리 저장은 `draft.edit`, OBS 릴레이 채널 발급·송출 상태 푸시는 `playout.rehearse` 권한을 각각 확인하며 권한이 없으면 차단합니다.
6. **입력 중 단축키 오송출 방지 및 Confirm Gate:** `Space` 키의 `TAKE` 송출 단축키는 `INPUT`, `TEXTAREA`, `SELECT`, `BUTTON`, `contentEditable` 및 열린 모달 내부에서는 무조건 무시합니다. "승인 시 HTML 모션 자동 생성"을 켜도 그래픽은 대기 큐에만 머물며 운영자 `TAKE` 전에는 절대 자동 송출되지 않습니다.

---

## 7. Phase 4 — 방송 미술 규격(Anti-Slop) · 맞춤 구도 편집 · 멀티 레이어 동시 송출

### 7.1 왜 '보여주기식 고정 구도'와 'SaaS 칩 디자인'을 버렸는가?

초기 스튜디오 미리보기와 기본 템플릿에는 어두운 틸(`#102b39`) 박스·둥근 필 배지·만화 인물 실루엣(`CameraBackdropSvg` / `HtmlPreviewBackdrop`)과 3종 고정 프리셋, 단일 카드(`card`) 송출만 존재했습니다. 이는 실제 방송국 뉴스·대담·스포츠 중계 환경(출연자 배치 변화, 실시간 카메라 피드 확인, 상단 버그 + 우측 OTS + 하단 애스턴의 동시 운용)을 반영하기 어렵고, 출력물 자체가 일반 웹 SaaS 카드(AI slop)처럼 보이는 문제를 낳았습니다.

| 개선 영역 | 이전 구현의 한계 | 설계 결정 및 트레이드오프 |
| --- | --- | --- |
| **방송 미술 문법 (`webcg-broadcast-craft`, `synthesizeLiveHtmlDocument`, 스타터)** | 둥근 카드(`14px`), 블러 글래스, 민트/네온 테두리, 고정 틸 배경 | **Rec. 709 고대비 0–2px 각진 매트 플레이트(`#0b0f17`·`#f4f1ea` 2단 + `4–7px` 시그널 바)**, `tabular-nums`, 방향성 `clip-path` 와이프 모션 적용. 기존 테스트 필드 ID(`headline`, `home`, `personName`)와 컨트롤 계약은 100% 보존 |
| **유연한 구도 및 그리드 양방향 동기화 (`liveCustomLayoutSchema`)** | 3개 고정 프리셋 + `/catalog/grid` 단방향 저장만 가능 | 프리셋 5종(`panel-three`, `sports-wide` 추가) + **모니터 직접 드래그·리사이즈 편집** + **작업공간 그리드(`/catalog/grid`) 불러오기/저장 양방향 연동**(`gridDocumentToLiveCustomLayout`, `liveLayoutToGridDocument`). Zod로 `0..1` 정규화 경계 및 최대 8구역 제한 강제 |
| **실제 작업환경 참고 배경 (`useReferenceBackdropMedia`)** | 정적 캡처 이미지 1종만 지원, 나머지 화면은 만화 SVG | 정적 이미지 + **MP4/WebM 동영상 루프** + **`getUserMedia` 실시간 웹캠/OBS 가상 카메라** 지원, `HtmlGraphicEditor`·`WorkspacePreview`·`LiveStudio` 3곳 공통 훅으로 통합. 보안상 비디오 스트림은 `audio: false`로 제한하고 출력 HTML/렌더러에는 절대 포함하지 않음 |
| **멀티 레이어 동시 송출 (`layers: { top, side, lower }`)** | 새 항목을 `TAKE`하면 이전 구역 자막이 즉시 덮어써짐 | 구역별 독립 상태 `onAirLayers` 도입으로 `top`(버그/스코어버그)·`side`(OTS 팩트 카드)·`lower`(인물 애스턴/Q&A) 동시 ON AIR 지원, 레이어별 개별 `OUT` 및 전체 `OUT`/`CUT` 분리. `LiveStudioOutput.ts`와 `LiveStudioOutputPage.tsx` 모두 구역별 독립 `HtmlRuntimeClient` 스택과 `layers` 미포함 레거시 페이로드 폴백을 유지 |

### 7.2 프로덕션 수직 슬라이스 마감 (Mockup → Real Connected Stack)

초기 Phase 4 구현 이후 전체 스택을 점검(Vertical-Slice Audit)하여 Mockup/Reference 모드와 실제 연결(Connected) 프로덕션 경로 사이의 4가지 공백을 제거했습니다.

1. **서버 OBS 릴레이 멀티 레이어·커스텀 구도 보존 (`apps/api/src/live-studio-relay.ts`):** `LiveStudioRelayStore.publish()`가 `layers: { top, side, lower }`와 `customLayout`을 유실하지 않고 릴레이 상태에 보존하며, `cut` 동작 시 `layers`를 명시적으로 초기화하도록 보강하고 단위 테스트(`tests/v2/live-studio-relay.test.ts`)로 HTTP Long-Poll 수신 및 워크스페이스 IDOR 차단을 검증했습니다.
2. **실제 연결 송출 콘솔(PVW/PGM) 카메라·영상 참고 배경 연결 (`ProjectWorkspace.tsx`, `PgmPanel.tsx`, `MonitorTools.tsx`, `MonitorViewport.tsx`):** 참고 배경 훅(`useReferenceBackdropMedia`)을 데모 프리뷰뿐 아니라 실제 운영 송출 콘솔의 PVW·PGM 모니터 툴바에도 통합했습니다. 배경은 `z-index: 0`의 로컬 미리보기 레이어로만 렌더링되며, 투명 HTML 그래픽(`z-index: 1`)과 실제 송출 렌더러에는 절대 섞이지 않습니다.
3. **실제 방송 패키지 템플릿 승격 (`live-debate-package.ts`, `match-scorebug.ts`, `examples/broadcast/`):** 스크립트 전용 예시 HTML을 폐기하고, BBC/CNN형 4단계 라이브 대담 패키지(`aston`·`ots`·`quote`·`qa`)와 FIFA/EPL형 컴팩트 스포츠 스코어버그를 스튜디오 HTML 에디터 예시 카탈로그(`showcases/catalog.ts`)와 `examples/broadcast/` 단독 패키지로 승격해 SSOT를 단일화했습니다.
4. **실제 연결 풀스택 Dogfooding 캡처 (`scripts/generate-connected-visuals.ts`):** README의 모든 영문 UI 캡처와 방송 패키지/GIF가 Mockup 모드가 아닌 **실제 PostgreSQL + Fastify API + Connected Studio + Standalone Renderer** 실행 결과에서 생성되도록 전환하고, 3레이어 동시 HTTP Long-Poll 수신 및 4단계 RGBA 알파 렌더링을 자동 단언합니다.

---

## 8. 실장비 현장 검증 항목 (소프트웨어 테스트 외 별도 검증 필요)

- OBS Studio 실제 CEF 브라우저 소스에서의 샌드박스 HTML WAAPI 모션 60fps 프레임 드롭 및 장시간 Alpha 투명 합성 안정성
- 실제 YouTube 라이브 방송의 프로덕션 Data API v3 쿼터 및 대규모 채팅 유입 부하 테스트
- 현장 방송 마이크·배경 소음 환경에서의 Web Speech API 인식률 및 지연 측정
- 프로덕션 LLM API 응답 지연(2~15초) 중 라이브 오퍼레이터의 실시간 `TAKE` 큐 전환 체감 검증
