# 🏛 WebCg-k 시스템 아키텍처 및 런타임 컨텍스트 (CONTEXT.md)

> **멘토의 한마디 (Feynman's Analogy)**  
> 방송 자막 그래픽 시스템은 마치 **"실시간 TV 생방송 중 무대 뒤에서 대본을 검수하고 조명을 조작하는 상황실(Studio)과, 무대 스크린에 0.01초의 오차도 없이 자막을 투사하는 영사기(Renderer)"**의 관계와 같습니다. 관객(시청자)에게 버벅임 없는 화면을 보여주기 위해, 중앙 서버는 권한과 대본만을 쥐고 있고 실제 무거운 그래픽 처리는 영사기가 로컬 캐시를 활용해 즉각 렌더링합니다.

---

## 🏗 핵심 아키텍처 및 데이터 흐름 (Data Flow)

WebCg-k는 HTML5 Canvas / WebGL 기반 실시간 방송 그래픽 송출 시스템입니다.
중앙 집중형 인증 및 메타데이터 동기화와 고성능 로컬 루프백 렌더링을 결합한 하이브리드 아키텍처를 채택했습니다.

```mermaid
sequenceDiagram
    autonumber
    actor Director as 방송 송출 감독 (User)
    participant Studio as WebCG Studio (포트: 5278)
    participant Gateway as Auth Gateway (포트: 56441 / Nginx+GoTrue)
    participant API as Authoring API (포트: 4280 / Fastify)
    participant DB as Postgres DB (포트: 56442)
    participant Renderer as Standalone Renderer (포트: 5277 / Output)

    Note over Director,Renderer: 1단계: 인증 및 씬 준비 (Staging)
    Director->>Studio: 1. 그래픽 프로젝트 및 큐시트 로드
    Studio->>Gateway: 2. JWT 인증 세션 유효성 검증
    Gateway->>DB: 3. 유저 권한 조회
    DB-->>Gateway: 4. 권한 승인 (Editor/Viewer)
    Gateway-->>Studio: 5. 200 OK & JWT Bearer
    Studio->>API: 6. 씬 템플릿 및 그래픽 자산(Assets) 요청
    API->>DB: 7. 매니페스트 조회
    DB-->>API: 8. 레코드 반환
    API-->>Studio: 9. 템플릿 메타데이터 제공

    Note over Director,Renderer: 2단계: 방송 송출 조작 (On-Air TAKE)
    Director->>Studio: 10. 자막/그래픽 송출 트리거 (TAKE)
    Studio->>Renderer: 11. WebSocket/Loopback 초저지연 상태 전송
    Renderer->>Renderer: 12. GPU 셰이더/Three.js 프레임 렌더링 (60fps)
    Renderer-->>Studio: 13. 송출 상태 ACK 및 재생 피드백
    Studio->>API: 14. 송출 로그 및 이력 동기화
```

---

## 🧩 적용된 주요 디자인 패턴 및 선정 이유 (Trade-off & ADR)

### 1. CQRS (Command Query Responsibility Segregation) 변형 모델
- **선정 이유:** 일반적인 웹 앱은 읽기/쓰기가 동일한 경로를 거치지만, 방송 송출 시스템은 **초저지연 명령(Command: TAKE, CUT)**과 **메타데이터 관리(Query: 템플릿 조회, 에셋 로드)**의 임계 지연시간이 완전히 다릅니다.
- **Trade-off:**
  - *이점:* Studio에서 Renderer로의 TAKE 명령은 중앙 서버를 거치지 않고 로컬 루프백 통신(WebSocket / Shared Local State)을 통해 밀리초 단위로 실행됩니다.
  - *비용:* 로컬 상태와 중앙 DB 간의 궁극적 일관성(Eventual Consistency) 동기화 로직이 요구됩니다.

### 2. API Gateway & Reverse Proxy 패턴 (Nginx + GoTrue)
- **선정 이유:** Fastify 백엔드 애플리케이션이 사용자 인증, JWT 갱신, 세션 만료 등의 무거운 인증 로직에 리소스를 빼앗기지 않도록 분리했습니다.
- **Trade-off:**
  - *이점:* 백엔드 API 서버는 순수 비즈니스 로직(그래픽 레이아웃, 큐시트 연산)에만 집중할 수 있어 렌더링/API 응답 지연이 최소화됩니다.
  - *비용:* 도커 컨테이너 간 네트워크 홉(Hop)이 1단계 추가되므로 로컬 개발 시 정확한 포트 매핑(56441 -> 8080) 설정이 필수적입니다.
