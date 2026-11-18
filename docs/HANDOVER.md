# 🤝 인수인계 및 작업 전환 문서 (HANDOVER.md)

## 📌 마지막 작업 상태 (Current State)
- **점검 일시:** 2026-11-18 16:19 KST
- **시스템 상태:**
  - 활성 Docker 컨테이너: **0개 (모든 타 프로젝트 컨테이너 중지 및 제거 완료)**
  - 포트 55432 완전 해제 완료. 타 프로젝트 원본 데이터 볼륨(`kbs_ourtown_kbs-ourtown-pgdata`)은 안전하게 보존됨.
  - 호스트 자원(CPU/RAM/디스크)이 완벽한 단독 실행 환경(Cleanroom)으로 준비되었습니다.

## 🎯 다음에 할 일 (Next Steps for Demo)
1. **WebCg-k 서비스 일괄 기동:**
   ```bash
   # WSL 내 프로젝트 루트 (/home/genk/2026-study/WebCg-k)에서 실행
   python3 scripts/start-services.py --start
   # 또는
   ./start-dev.sh
   ```
2. **가동 상태 및 계정 확인:**
   ```bash
   python3 scripts/start-services.py --status
   ```
   - Studio: `http://127.0.0.1:5278`
   - Standalone Renderer: `http://127.0.0.1:5277`
   - 로그인 계정: `.local/v2/login.txt` 확인

---

## 💡 오늘 배운 핵심 개념 요약 (TL;DR) 및 주의할 점
- **WSL2와 호스트 간 네트워크 브릿지 특성:**
  - WSL2는 Hyper-V 가상 스위치를 통해 호스트와 통신합니다. 로컬 데모 시 `localhost` 포워딩이 동작하지만, 대용량 비디오 에셋이나 60fps 렌더링 프레임 동기화 시 불필요한 Docker 서비스가 떠 있으면 가상 네트워크 인터페이스의 인터럽트 부하가 증가할 수 있습니다.
  - 따라서 데모 직전에는 `docker stop kbs-ourtown-db`로 완전히 단일 프로젝트 격리 환경을 만드는 것이 권장됩니다.
- **주의할 점:**
  - `start-services.py --start` 시 백그라운드에서 Docker Compose가 `webcg-k-public-dev` 프로젝트를 기동하므로, 포트 `56441`, `56442`가 성공적으로 바인딩되었는지 확인해야 합니다.

---

## ⚠️ 실패 이력 (지뢰밭)
> 🚨 새 AI 세션 또는 작업자는 아래의 실패 접근법을 절대 반복하지 마십시오.

*(현재 실패 이력 없음 - 최초 점검 정상 완료)*
