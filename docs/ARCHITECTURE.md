# 시스템 구조

```mermaid
flowchart LR
  Studio[Studio: 편집과 송출 조작] --> API[중앙 API: 권한과 상태]
  API --> DB[(PostgreSQL)]
  API --> Assets[파일과 폰트 저장소]
  API --> Renderer[독립 렌더러]
  API --> Client[출력 PC: 동기화 클라이언트]
  Client --> Cache[(로컬 파일과 SQLite)]
  Cache --> LocalRenderer[미리 준비한 로컬 렌더러]
  Studio -->|준비된 TAKE| Client
  Client -->|재생 결과 확인| API
```

중앙 API는 계정, 작업공간 권한, 그래픽 버전, 송출 상태의 기준입니다. 출력 클라이언트는
등록 키와 할당 범위에 따라 매니페스트·자산을 내려받아 해시를 확인합니다. 파일은 로컬에,
메타데이터와 동기화·명령 상태는 SQLite에 보관합니다. 캐시 용량과 이전 묶음 보관 정책을
설정할 수 있습니다. 브라우저 localStorage를 자산 원본 저장소로 사용하지 않습니다.

같은 PC의 Studio가 유효한 재생 준비 상태를 확보하면 loopback 출력 클라이언트로 TAKE를
전달할 수 있습니다. 준비된 로컬 경로가 아닌 명령은 중앙 경로를 사용합니다. 중앙 권한
확인과 상태 동기화는 계속 필요하며, 이 구성이 무제한 오프라인 송출을 뜻하지는 않습니다.

파일 다운로드, HTML 실행 준비와 첫 화면 구성은 TAKE 전에 수행할 수 있지만, 그래픽
자체의 Three.js 초기화·GPU 셰이더 준비·이미지 디코딩·장면 전환 비용은 별도로 남습니다.
실제 지연은 같은 측정 경계에서 비교해야 합니다. 소프트웨어의 첫 프레임과 물리 SDI
출력 지연은 서로 다른 측정입니다.

이 공개본에는 CasparCG/DeckLink 장비 매핑, SDI 케이블·Key/Fill 검증, 다른 PC 사이의
직접 TAKE 연결을 완성된 설치 기능으로 포함하지 않습니다.
