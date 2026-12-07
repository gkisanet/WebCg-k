# WebCg-k

[English (README.md)](README.md) · **한국어**

**OBS Studio와 라이브 방송에 바로 연결해 쓰는 무료 오픈소스 웹 방송 그래픽 스튜디오입니다.**

**Figma처럼** 방송 그래픽을 한 번만 그려 두고, **큐시트**에서 글자만 바꿔가며 여러 장을 쌓은 뒤, **Adobe 프리미어 스타일의 송출 타임라인**으로 **OBS Studio**에 투명 자막을 실시간 송출할 수 있습니다. 크로마키(초록 배경)도, 매번 PNG 이미지를 수십 장씩 뽑을 필요도 없습니다.

여기에 **AI(MCP)**나 **AI 라이브 퀵 스튜디오**를 연결하면, 대본이나 참고 이미지만 넘겨도 방송 그래픽 제작부터 큐시트·송출 준비까지 훨씬 간편하게 자동화할 수 있습니다.

**Apache-2.0** 라이선스로 제공합니다. 동봉 폰트와 외부 구성요소에는 각 원래 라이선스가 적용됩니다([LICENSE](LICENSE) · [제3자 고지](THIRD_PARTY_NOTICES.md)).

![WebCg-k 크리에이터 방송 그래픽 워크플로우](docs/assets/workflow-overview.gif)

---

## 화면으로 보는 핵심 기능 — 한 번 그려서 방송 내내 재사용하기

예를 들어 **물리학·역사·지식 설명 채널**을 운영하면서 방송 중 부가 설명 팁 카드를 여러 번 띄운다고 가정해 보겠습니다.

### 1. 화면 배치 틀 잡기 (레이아웃 그리드)

`1920×1080` 방송 화면에서 진행자 얼굴을 가리지 않고 자막과 팁 카드가 들어갈 안전 영역을 미리 잡아 둡니다.

![WebCG 레이아웃 그리드 디자이너](docs/assets/ui-grid-editor-en.webp)

### 2. Figma처럼 재사용 그래픽 1개만 그리기 (그래픽 에디터)

도형·포인트 바·글꼴·그림자를 배치해 **물리학 팁 카드(Physics Fact Tip Card)** 디자인을 **딱 한 번** 만듭니다. 나중에 글자만 바꿀 항목(카테고리 배지, 개념 제목, 설명 문구, 하단 출처)을 지정하고 게시합니다.

![WebCG Figma 스타일 그래픽 에디터](docs/assets/ui-graphic-editor-en.webp)

### 3. 같은 그래픽을 여러 번 불러와 글자만 다르게 수정하기 (큐시트)

큐시트에서 방금 만든 **똑같은 그래픽 1개를 4번 불러와 쌓고**, 각 줄의 글자만 다르게 입력합니다(**Tip 01 사건의 지평선**, **Tip 02 중력 시간 지연**, **Tip 03 호킹 복사**, **Tip 04 중력 렌즈**). 디자인을 다시 그릴 필요 없이 오른쪽 미리보기에서 바뀐 화면을 즉시 확인합니다.

![WebCG 큐시트에서 동일 그래픽 4회 재사용](docs/assets/ui-cuesheet-en.webp)

### 4. Adobe 스타일 송출 화면에서 미리 보고 라이브 전환하기 (송출 콘솔)

**미리보기(PVW)**와 **방송 출력(PGM)** 두 모니터 뒤에 실제 스튜디오 카메라 화면을 띄워 구도를 확인합니다. 방송에는 **Tip 01(사건의 지평선)**을 띄워 둔 채로, 미리보기에서 **Tip 02(시간 지연)**를 확인하고 `Space` 키 하나로 매끄럽게 전환합니다.

![WebCG Adobe 스타일 송출 타임라인 콘솔](docs/assets/ui-playout-console-en.webp)

### 5. 최종 투명 출력 주소를 OBS Studio에 바로 연결하기

송출 화면에서 **출력 주소**를 한 번 복사해 **OBS Studio의 브라우저(Browser) 소스**에 붙여넣고 카메라 위 레이어에 올리면 끝입니다. 별도 크로마키 없이 투명 배경 그대로 라이브 화면 위에 깔끔하게 얹히며, 송출 화면에서 `TAKE`를 누를 때마다 실시간으로 바뀝니다.

![WebCG 최종 투명 렌더러 출력 및 OBS 적용 화면](docs/assets/ui-obs-renderer-en.webp)

---

## AI · MCP를 접목하면 훨씬 간편해집니다

직접 디자인해서 쓰는 것만으로도 충분하지만, AI를 함께 쓰면 방송 준비 시간을 크게 줄일 수 있습니다.

- **AI 어시스턴트(MCP) 자동 제작:** Claude, Antigravity 같은 AI에 원하는 템플릿 참고 이미지와 방송 자료를 넘기면, AI가 HTML 방송 그래픽을 만들고 큐시트 채우기와 송출 타임라인 구성까지 자동으로 처리해 줍니다.
- **1~2인 방송용 AI 라이브 퀵 스튜디오:** 생방송 중 대본·시청자 Q&A·메모를 붙여넣으면 AI가 자막 카드를 제안하고, 내가 승인한 항목만 골라 **상단·사이드·하단 최대 3개 레이어를 동시에 OBS로 송출**할 수 있습니다.

![WebCG AI 라이브 퀵 스튜디오](docs/assets/ui-live-studio-en.webp)

---

## 스포츠 중계부터 대담·뉴스까지 — 기본 포함 그래픽 예시

지식 채널뿐 아니라 **스포츠 중계, 뉴스, 토크쇼, 팟캐스트, 크리에이터 라이브** 등 어떤 장르에도 그대로 쓸 수 있습니다. 스튜디오 예시 카탈로그와 [examples/broadcast](examples/broadcast/README.md)에 아래 패키지들이 기본 포함되어 있습니다.

### 5대 스포츠 라이브 스코어보드 패키지 (탁구 · 야구 · 축구 · 농구 · 배구)

종목별 전용 조작 버튼(탁구 서브 볼·매치포인트, 야구 주자 다이아몬드·볼카운트, 축구 경기 시계·추가시간, 농구 `+1/+2/+3` 득점·24초 샷클락, 배구 작전타임·세트)과 2단계 경기 통계 화면까지 바로 사용할 수 있습니다.

![WebCg-k 5대 스포츠 방송 스코어보드 패키지](docs/assets/sports-scoreboard-package.webp)

### 라이브 대담 · 뉴스 자막 패키지 (4단계 오버레이)

LIVE·위치 버그, 출연자 이름 자막, 우측 배경 설명 데이터 카드, 핵심 인용구, 시청자 Q&A 자막을 비롯해 뉴스 하단 스크롤 자막과 투표 그래프 예시도 함께 제공합니다.

![WebCg-k 라이브 대담 방송 자막 패키지](docs/assets/broadcast-package-onair.webp)

*참고: 스튜디오 배경 인물 사진(`docs/assets/studio-ref/`)은 문서 설명용 합성 이미지입니다. 이 공개본은 브라우저·OBS 투명 오버레이 송출 기준으로 검증되었으며, 물리 방송국 SDI 장비 출력은 별도 현장 검증 영역입니다.*

---

## 설치 및 시작하기

> **터미널이나 개발 지식이 없어도 괜찮습니다!**
> 이 프로젝트 폴더를 AI 어시스턴트(**Antigravity**, **Claude Code**, **Cursor** 등)로 열고 이렇게 한 마디만 부탁해 보세요:
>
> **“WebCg-k 설치하고 실행해 줘.”**
>
> 필요한 프로그램 확인부터 의존성 설치, 서버 실행까지 AI가 알아서 처리해 줍니다.

### 직접 실행하는 경우

**Node.js 22**, **pnpm (Corepack)**, **Docker Desktop(또는 Docker Engine)**이 필요합니다.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm exec playwright install chromium
corepack pnpm dev
```

실행이 끝나면 브라우저에서 <http://127.0.0.1:5278/login/> 을 열어 로그인하세요(자동 생성된 로컬 계정은 `.local/v2/login.txt`에 저장됩니다). 화면 언어는 한국어·영어 모두 자유롭게 전환할 수 있습니다.

AI 어시스턴트와 **WebCG MCP**를 연결하려면 아래 명령을 실행하면 됩니다.

```sh
bash scripts/setup-mcp.sh --local-dev
```

`Ctrl+C`로 종료해도 작업한 데이터는 보존됩니다. Docker 컨테이너까지 멈추려면 `corepack pnpm local:stop`, 로컬 데이터를 깨끗이 초기화하려면 `./reset-local.sh --confirm WebCg-k`를 실행하세요.

---

## 개발자 · 기여자를 위한 상세 문서

내부 아키텍처, API 규격, 로컬 출력 캐시, 테스트 실행 방법은 아래 기술 문서에 따로 정리해 두었습니다.

- [English README](README.md) · [아키텍처 설명](docs/ARCHITECTURE.md) · [상세 설치·포트 설정](docs/SETUP.md) · [MCP 서버 안내](apps/mcp/README.md)
- [방송 HTML 패키지 예제](examples/broadcast/README.md) · [로컬 출력 클라이언트](apps/output-client/README.md) · [서비스 관리 도구](scripts/README-SERVICES.md)
- [기여 안내](CONTRIBUTING.md) · [보안 보고](SECURITY.md) · [검증 범위](docs/VALIDATION.md) · [라이브 퀵 스튜디오 ADR](docs/CREATOR-LIVE-ADR.md)
