# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

1. **방송 제작·송출 팀 (Broadcast Pro):** 뉴스·교양·스포츠 제작 현장의 PD, 기자, 모션 디자이너, 송출 오퍼레이터, 기술 엔지니어. 큐시트 작성 → 그래픽 저작/게시 → 리허설·생방송 송출을 역할별로 분업·협업합니다.
2. **1~2인 라이브 크리에이터 팀 (AI-First Creator Live):** 유튜브 라이브·대담·지식 해설 방송을 진행하는 진행자 및 보조 PD. 수작업 그래픽 제작 대신 대본·시청자 채팅(Q&A)·데이터를 AI/MCP로 즉시 자막화해 승인(Confirm) 후 OBS 투명 브라우저 소스로 송출합니다.

## Product Purpose

WebCg-k Studio는 웹 브라우저에서 방송용 그래픽(네이티브 씬 및 HTML 모션 그래픽)을 제작·관리하고, 큐시트와 AI 제안 큐를 거쳐 독립 렌더러(OBS 브라우저 소스 및 로컬 출력 클라이언트)로 실시간 송출하는 Apache-2.0 방송 그래픽 스튜디오입니다.

성공 기준:
- 첫 방문 사용자가 불필요한 직종·공간 설정 절차 없이 로그인 직후 작업공간으로 진입해 즉시 작업을 시작할 수 있어야 합니다.
- 디자이너와 PD가 그래픽 에디터·타임라인·큐시트에서 복잡한 모달 중첩 없이 직관적으로 모션과 자막을 편집할 수 있어야 합니다.
- 생방송 중 오송출을 방지하는 명확한 PVW/PGM 상태 구분과 Confirm Gate를 유지해야 합니다.

## Positioning

기존 방송국 전용 고가 하드웨어 CG 장비와 달리, 웹 기반 표준(HTML/SVG/Scene) + 로컬 캐시 출력 클라이언트 + AI/MCP 자동화 파이프라인을 단일 오픈소스 코어로 결합해 대형 방송국 워크플로우와 1~2인 크리에이터 라이브 워크플로우를 동시에 지원합니다.

## Operating Context

- **데스크탑 최우선 (Desktop-First Pro Workstation, 구속 원칙):** 1440px~2560px 데스크탑 모니터(보조 1024px+ 태블릿) 환경의 프로 방송 그래픽·송출 워크스테이션으로 설계합니다. 모바일 대응을 위해 데스크탑의 정보 밀도, 다중 패널 공간감, 시각적 완성도, 정밀 조작성을 절대 타협하거나 희생하지 않습니다.
- **송출 환경:** 어두운 방송 부조정실·스튜디오 조명 아래 다크 송출 콘솔(`playout-workspace`)과 OBS Studio 1920×1080 투명 알파 브라우저 소스 연결.
- **언어:** 한국어 기본 UI(`tr(...)`), 영어 번역(`src/i18n/en.json`) 100% 동기화 필수.

## Capabilities and Constraints

- **코어 기능:** 네이티브 그래픽 에디터(도형·서체·오토박스·단계별 모션 타임라인), HTML 그래픽 에디터(AI 생성·시각 검수·인터랙티브 컨트롤), 그리드 가이드, 프로그램·디자인 테마, 큐시트(AI 초안·교정 포함), 송출 타임라인/오퍼레이터 콘솔, 라이브 퀵 스튜디오(`/live-studio/`).
- **하드 제약:**
  - 기존 백엔드 OpenAPI 계약 및 RBAC 권한(`draft.read`, `draft.edit`, `cuesheet.edit`, `playout.rehearse` 등)을 깨뜨리지 않아야 합니다.
  - OBS 단기 출력 키(`#key=`) 등 민감 토큰은 `localStorage`/`sessionStorage`에 저장하지 않습니다.
  - 모든 서체·외부 코드의 원래 라이선스와 제3자 고지를 보존합니다.
  - 소프트웨어 자동 테스트와 실제 방송 장비(SDI/CasparCG/실방송 OBS) 검증을 구분 보고합니다.

## Brand Commitments

- **명칭:** WebCG STUDIO (`WebCg-k`)
- **어조:** 간결하고 실무적인 방송 현업 한국어. 과장된 마케팅 수식이나 불필요한 영문 장식을 배제하고 행동 중심 라벨을 사용합니다.
- **서체:** `SUIT` (로컬 WOFF2 자가 호스팅) + 변동 수치에 `tabular-nums` 필수 적용.

## Evidence on Hand

- 실제 Reference 모드 예시 화면 캡처(`apps/studio/public/landing/*.webp`), 뉴스7·로켓·화재·폭우 시드 데이터, 230개 단위 테스트 및 70여 개 Playwright E2E 스펙이 존재합니다.
- 실제 물리 방송 장비(SDI/DeckLink) 검증 결과는 아직 없으므로 어떤 화면이나 문서에서도 이를 검증 완료로 주장하지 않습니다.

## Product Principles

1. **즉시 진입 (Zero-Ceremony Entry):** 로그인 직후 기본 작업공간으로 바로 진입합니다. 직종 선택, 워크스페이스 전환, 멤버 초대, 계정 관리는 내부 설정(`/workspaces/`, `/preferences/`)으로 위임합니다.
2. **명확한 생방송 안전성 (Broadcast Tally Clarity):** 대기(PVW), 생방송 송출 중(PGM / ON AIR), 승인 대기(Pending) 상태를 색상과 라벨로 이중 표현해 실수를 차단합니다.
3. **단일 시선 작업 공간 (Anti-Cage Spatial Hierarchy):** 겹겹이 쌓인 카드 테두리·중복 툴바·불필요한 아이브로우 라벨을 제거하고, 한 화면의 1차 목표에 시선이 바로 모이게 구성합니다.
4. **단계적 정보 공개 (Progressive Disclosure):** 기본 화면은 핵심 조작만 노출하고, 고급 키프레임·곡선·Pro 송출·다부서 관리 옵션은 필요할 때만 열어 씁니다.

## Accessibility & Inclusion

- WCAG AA 대비 기준(본문 4.5:1 이상, 대형 텍스트 3:1 이상) 준수.
- 키보드 포커스 링(`focus-visible`), 시맨틱 랜드마크 및 ARIA 역할 유지, 입력란 내부에서 송출 단축키(`Space` 등) 오동작 차단.
- 개인 설정 글자 배율(`--ui-font-scale`) 및 `prefers-reduced-motion` 존중.
