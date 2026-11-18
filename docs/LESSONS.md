# 🌟 트러블슈팅 및 오답 노트 (LESSONS.md)

이 문서는 개발, 진단 및 리허설 과정에서 마주친 에러, 장애 패턴, 그리고 아키텍처적 교훈을 영구 기록하는 오답 노트입니다.

---

## ✅ 해결된 문제 및 교훈 (Resolved Lessons)

### 1. PowerShell과 WSL2 간 Docker CLI 호출 경로 불일치
- **증상:** Windows PowerShell에서 `docker ps` 실행 시 `docker: 'docker' 용어는 cmdlet, 함수, 스크립트 파일 또는 실행 프로그램의 이름으로 인식되지 않습니다.` 에러 반환.
- **원인:** Docker Desktop이 Windows 네이티브 환경에 전역 PATH로 연결되지 않고, WSL2 Ubuntu 배포판 내부에만 Docker 엔진 및 CLI가 설치되어 있거나 WSL context로 격리되어 있음.
- **해결책:** `wsl docker ps` 또는 WSL 쉘 내부(`bash -c "docker ..."`)를 경유하여 Docker 데몬 상태를 정확히 조회함.
- **배운 점:** WSL2 중심의 크로스 플랫폼 개발 환경에서는 호스트의 CLI 래퍼 유무에 의존하지 않고 실제 서비스가 상주하는 런타임 환경(WSL)의 도커 소켓에 직접 질의해야 정확한 진단이 가능하다.

### 2. 타 프로젝트 컨테이너(`kbs-ourtown-db`)의 리소스 격리 및 데이터 볼륨 보존
- **증상:** WebCg-k 서비스는 모두 내려가 있으나 포트 `55432`를 리슨하는 PostGIS 컨테이너가 백그라운드에서 상시 가동 중(`Up 2 hours`).
- **원인:** 이전 작업(KBS Our Town 프로젝트)의 데이터베이스 컨테이너가 자동 재시작 정책 또는 미종료 상태로 방치됨.
- **해결책:** `docker stop` 후 `docker rm`으로 컨테이너 인스턴스를 제거하되, `-v` 플래그를 생략하여 명명된 볼륨(`kbs_ourtown_kbs-ourtown-pgdata`)을 유지함으로써 원본 데이터를 안전하게 보존함.
- **배운 점:** 실시간 방송 송출 시스템은 수십 밀리초 단위의 프레임 타이밍이 생명이므로, 멀티 프로젝트 환경에서는 데모 전용 '클린룸(Cleanroom)' 상태를 유지하는 것이 지터(Jitter)를 방지하는 기본 수칙이다. 아울러 컨테이너를 정리할 때 데이터 볼륨의 라이프사이클을 분리하여 관리해야 영구 데이터 유실 사고를 방지할 수 있다.

---

## 🔴 미해결 문제 (Open Issues / Pending Investigation)

*(현재 미해결 실패 항목 없음)*
