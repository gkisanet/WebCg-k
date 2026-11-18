# 📋 작업 및 학습 관리 보드 (TASKS.md)

## 📌 Doing (진행 중)
- [ ] WebCg-k 데모 환경 기동 준비 및 사전 리허설
  - **학습 목표 (Learning Objective):** WebCg-k 단독 격리 런타임에서 Docker Compose 및 앱 프로세스를 안정적으로 기동하는 라이프사이클을 확립한다.

---

## 📌 Todo (예정)
- [ ] WebCg-k 로컬 서비스 일괄 기동 (`python3 scripts/start-services.py --start`)
  - **학습 목표:** Docker Compose 서비스(DB/Auth/Gateway)와 Node.js 프론트/백엔드 서비스의 상호 의존성 확인.
- [ ] 데모 시나리오 사전 리허설 (Studio 접속 및 Renderer 송출 테스트)
  - **학습 목표:** WebCG Studio(5278)와 Standalone Renderer(5277) 간 TAKE 명령의 초저지연 루프백 동작 검증.

---

## 📌 Done (완료)
- [x] 불필요한 타 프로젝트 도커 서비스(`kbs-ourtown-db`) 컨테이너 중지 및 제거 (2026-11-18)
  - **학습 목표:** 미사용 백그라운드 데몬 정지를 통한 네트워크 소켓 및 메모리 버퍼 오버헤드 최소화 (데이터 볼륨 보존).
- [x] 현재 호스트 머신(Windows & WSL2) 시스템 리소스 및 Docker 컨테이너 점검 (2026-11-18)
  - **학습 목표:** WSL2 가상화 환경과 Windows 호스트 간의 메모리, CPU, 네트워크 포트 바인딩 구조를 진단하고 병목 요인을 식별한다.
- [x] 프로젝트 핵심 5대 지식 베이스(CONTEXT, TASKS, CHANGELOG, HANDOVER, LESSONS) 구축 (2026-11-18)
  - **학습 목표:** 대규모 실시간 방송 시스템의 아키텍처 및 런타임 제약 조건을 표준 엔지니어링 문서로 체계화한다.

---

## 📌 Failed (실패 및 지뢰밭 - 영구 보존)
<!-- 실패한 태스크는 절대 삭제하지 않고 아래 포맷으로 보존합니다:
- [!] [태스크명] - 실패 사유: [1줄 요약] (참조: LESSONS.md #항목번호)
-->
*(현재 실패 항목 없음)*
