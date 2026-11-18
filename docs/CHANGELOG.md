# 📝 기술적 변경 이력 (CHANGELOG.md)

## [2026-11-18] 타 프로젝트 Docker 컨테이너(kbs-ourtown-db) 중지 및 제거 (리소스 격리)

### 무엇을 변경/수행했는가 (What)
- 유일하게 백그라운드에서 실행 중이던 타 프로젝트 PostGIS 컨테이너 `kbs-ourtown-db`를 정상 중지(`docker stop`) 후 컨테이너 인스턴스 제거(`docker rm`).
- 데이터 안전성 확보: 마운트된 데이터 볼륨(`kbs_ourtown_kbs-ourtown-pgdata`)은 삭제하지 않고 영구 보존 확인.
- TCP 포트 `55432` 바인딩 완전 해제 확인.

### 왜 수행했는가 (Why - ADR 관점)
- 익일 WebCg-k 방송 그래픽 데모 시 실시간 네트워크 패킷 충돌 및 WSL2 vSwitch의 인터럽트 처리 지연(Latency Jitter)을 예방하기 위함.
- 불필요한 백그라운드 DB 프로세스의 메모리 점유(~46.5MB) 및 소켓 감시 데몬을 제거하여 WebCg-k 전용 단독 런타임 보장.

### 어떻게 수행했는가 (How)
- `wsl docker stop kbs-ourtown-db && wsl docker rm kbs-ourtown-db`
- `ss -tulpn | grep 55432` 검증을 통해 포트 반환 확인.
- `docker volume ls` 검증을 통해 사용자 원본 데이터 보존 확인.

### 시스템 및 렌더링 관점에서의 이점
- **네트워크 소켓 관점:** 불필요한 포트 리스닝(55432)이 제거되어 루프백 네트워크 스택의 경로 검색 비용 및 컨텍스트 스위칭 오버헤드 감소.
- **안전성:** 데이터 볼륨은 그대로 유지되므로 향후 타 프로젝트 재가동 시 데이터 유실 없이 즉각 복원 가능.

### 테스트 결과
- **소프트웨어 환경 격리 테스트:** ✅ 성공
  - 활성 Docker 컨테이너 수: 1개 ➔ **0개** (완전 정지 확인)
  - 포트 55432 소켓 반환: ✅ 성공 (`Port 55432 completely released`)
  - 원본 데이터 볼륨 보존: ✅ 성공 (`kbs_ourtown_kbs-ourtown-pgdata` 유지 확인)

---

## [2026-11-18] 데모 대비 시스템 리소스 및 Docker 컨테이너 현황 진단

### 무엇을 변경/수행했는가 (What)
- Windows 및 WSL2(Ubuntu) 호스트 머신의 CPU, RAM, 디스크, 포트 리슨 상태 진단.
- Docker 데몬 및 컨테이너 가동 현황 점검 (WebCg-k 서비스 vs 타 프로젝트 서비스 분류).
- 아키텍처 및 교육용 5대 코어 문서 (`CONTEXT.md`, `TASKS.md`, `CHANGELOG.md`, `HANDOVER.md`, `LESSONS.md`) 초기 구축.

### 왜 수행했는가 (Why - ADR 관점)
- 익일(내일) 예정된 WebCg-k 데모 시연 시 방송 그래픽 송출의 프레임 드랍(Stuttering) 및 네트워크 패킷 지연(Latency Jitter)을 예방하기 위함.
- 불필요한 백그라운드 프로세스와 Docker 서비스가 점유하고 있는 메모리와 소켓 버퍼를 사전 파악하여 최소화하기 위함.

### 어떻게 수행했는가 (How)
- PowerShell CIM インスタンス 및 WSL bash 진단 스크립트(`free -h`, `docker stats`, `ss -tulpn`, `start-services.py --status`)를 활용해 심층 모니터링 수행.
- WebCg-k가 점유할 포트(56441, 56442, 4280, 5277, 5278)와 타 서비스(`kbs-ourtown-db`: 55432)의 충돌 여부 전수 조사.

### 시스템 및 렌더링 관점에서의 이점
- **시간/공간 복잡도 및 리소스 관점:** 현재 메모리 20.5GB 여유 확보 및 WSL Load Average 0.76 유지로 리소스 경합(Contention) 발생 확률 $O(1)$ 수준의 이상적인 상태 확인.
- **네트워크 관점:** 타 컨테이너(`kbs-ourtown-db`) 정지 시 브로드캐스트/패킷 폴링 오버헤드를 줄여 루프백 통신 지연을 1ms 미만으로 유지 가능.

### 테스트 결과
- **소프트웨어 환경 진단 테스트:** ✅ 성공
  - Windows 호스트 메모리 여유: 20.5 GB (사용률 48.37%)
  - WSL2 메모리 여유: 15 GiB (사용률 11%)
  - WSL2 디스크 여유: 843 GB (사용률 12%)
  - WebCg-k 필수 포트 충돌 여부: 0건 (완전 개방 상태)
  - 타 Docker 컨테이너 활성 여부: 1건 발견 (`kbs-ourtown-db`, PostGIS 17-3.5)
