# v2 정적 Scene fixture

`scene.ts`가 모든 surface의 공통 입력이다. 외부 CDN·로그인·운영 데이터를 사용하지 않는다.
Vite가 `assets/`를 각 빌드의 public 자산으로 복사하므로 renderer 배포도 독립적이다.

`scene.ts`의 `legacyFixture()`는 기존 schema 1 입력이고 `fixture()`는 이를 Runtime 버전
`scene/0.7.0`의 schema 5로 정규화한다. 출력 정책은 명시적 `allow-upscale`이다.
`nested.ts`는 같은 폰트·이미지로 3단 제목 그룹, 본문 클립과 회전된 이미지
그룹을 만든다. 화면 없는 Scene 비교 도구와 renderer의 `?fixture=nested`에서 사용한다.
부분 서식 fixture는 기존 저장소의 SUIT Bold와 스포카 Regular/Bold를 수정 없이 복사해 사용한다.

`tests/v2/extensions.test.ts`는 버전/트리 경계와 독립 좌표를 검사한다.
`tests/v2/browser/extensions.spec.ts`의 화면 없는 사각형 probe는 투명 배경에서 회전된 clip의
안/밖·교집합·형제 순서와 native HD/UHD 배율을 별도로 확인한다. 같은 Runtime끼리의
PNG 비교만으로 올바른 렌더링을 판정하지 않는다.

`tests/v2/media-contracts.test.ts`는 schema 1/2/3 호환, 필드/소스/효과의 경계와 원본 보존,
정규화 key를 검사한다. `tests/v2/browser/media-contracts.spec.ts`는 같은 패턴 이미지로
다섯 surface의 바인딩·기본값, 두 데이터 입력의 독립성과 미구현 기능 차단/복구를 확인한다.

`media.ts`는 같은 구도의 native 1920×1080 / 3840×2160 family를 사용하는 이미지 입력이다.
`make-media.mjs`로 만든 CC0 사분면 패턴에서 crop과 세 fit의 독립 색상 probe를 확인한다.
`tests/v2/images.test.ts`는 수치/선택, `assets.test.ts`는 bitmap 수명·예산을 검사하며,
`browser/images.spec.ts`는 실제 hash/decode·품질 오류/경고·다섯 surface·native 출력·경합을 검사한다.

`compositing.ts`는 외부 자산 없이 만든 사각형 겹침/중첩 alpha·그룹 밖 backdrop·blend 입력이다.
`tests/v2/compositing.test.ts`는 표시 경계·동시 버퍼량·할당/해제를,
`browser/compositing.spec.ts`는 독립 RGBA·분수 clip 경계·다섯 surface·native HD/UHD·실패/복구를 검사한다.

`effects.ts`는 feather·반투명 이미지 마스크·blur·순차 그림자를 함께 사용한다.
`tests/v2/effects.test.ts`는 수치·CDF·예산을, `browser/effects.spec.ts`는 실제 픽셀·native 출력·
마스크 교체 경합·필터 실패/해제를 검사한다. alpha-mask는 RGB가 검정/흰색이어도 같은 alpha를 갖는다.

| 파일 | 출처와 라이선스 | SHA-256 |
|---|---|---|
| `SUIT-Regular.woff2` | 별도 v1 보존 저장소 `webcg-k/public/fonts/suit/`의 수정하지 않은 SUIT Regular. SUNN, SIL OFL 1.1. 원문은 `assets/SUIT-LICENSE.txt`에 포함 | `7a1971b4e54d6d797f105f2d8ad2fc5f5d6fd532195f582d74f4403177e83185` |
| `SUIT-Bold.woff2` | 같은 SUIT 원본의 Bold, SIL OFL 1.1 | `044e7df5d44e38ea371e9d808165fdec8d05257589bdad21da8f3b79ad4000de` |
| `SpoqaHanSansNeo-Regular.woff2` | 별도 v1 보존 저장소 `webcg-k/public/fonts/`의 스포카 한 산스 Neo Regular, SIL OFL 1.1. `assets/Spoqa-LICENSE.txt` 포함 | `4249bafc6673772edd9f3ed64589496ffbbd084a81dd85d6e170058fad86d117` |
| `SpoqaHanSansNeo-Bold.woff2` | 같은 스포카 원본의 Bold, SIL OFL 1.1 | `c85faa3fa812cae9fad6eadc662b0e68c84f010b61c5c0ebc769a7b43e0fcd4d` |
| `pattern-1.png` | 이 작업에서 작성한 색상·좌표 검사용 기하 패턴. CC0 1.0 | `b0eb5bb92ddd2c2e3fdf47c1c8e0016e035e7b8d81c0ed186259a7088748788f` |
| `pattern-2.png` | 같은 생성기의 두 번째 색상 순서. CC0 1.0 | `b589347366413f3e83eadc95a9846ef568a3f10e4cdba62a83b183d5bed262ff` |
| `media-hd.png` | 직접 작성한 사분면 패턴 1920×1080. CC0 1.0 | `83653e0015e4fb4a22cfda95ba81ecbce85d830249795d00ee9d45126dde9ecf` |
| `media-uhd.png` | 같은 구도의 3840×2160 패턴. CC0 1.0 | `c61adcd9ac7de2b9139b36bfa2bbd7931be4629067655ad4a38cfc6eecfc5469` |
| `alternate-hd.png` | 사진 교체 검사용으로 별도 작성한 1920×1080 사분면 패턴. CC0 1.0 | `bb7d73f44ef71493e77554ad029b88387e5d55cde6ec2e3704fb3ca5d16a12ed` |
| `alternate-uhd.png` | 두 번째 사진 family의 같은 구도 3840×2160 패턴. CC0 1.0 | `c980e4ed9c51550600ef14d781f3e17881af41ffb2061e80e661c18c98dd5e8b` |
| `alpha-mask.png` | 직접 작성한 600×480 검정/흰색 반투명 마스크. CC0 1.0 | `27e74f65619924e8533a8c5a5f183e4bdded758546062373b0c20234ca730237` |

SUIT의 공식 저장소는 `https://github.com/sun-typeface/SUIT`, 라이선스 원문 출처는
`https://github.com/sun-typeface/SUIT/blob/main/LICENSE`다. 2026-09-08에 원문을 확인했다.
폰트는 수정·서브셋하지 않았다. 파일을 다른 폰트로 교체할 때는 출처·라이선스·해시와
fixture revision을 함께 갱신한다.

스포카의 [공식 라이선스](https://github.com/spoqa/spoqa-han-sans/blob/main/LICENSE)는
2026-09-17 확인해 원문을 포함했다. 새 폰트도 수정·서브셋하지 않았다.
`browser/rich-text.spec.ts`는 혼합 face 계측/픽셀과 run 전용 폰트 누락을 확인한다.

PNG는 600×300의 비정사각 패턴이다. `node tests/v2/fixtures/make-patterns.mjs`로
동일 바이트를 재생성할 수 있다. 얼굴·사진·운영 장비를 묘사하지 않는 테스트 데이터다.

HD/UHD PNG는 `node tests/v2/fixtures/make-media.mjs`로 동일 바이트를 재생성한다.
두 번째 사진 family는 `node tests/v2/fixtures/make-alternate-media.mjs`로 재생성한다.

반투명 마스크 PNG는 `node tests/v2/fixtures/make-effects.mjs`로 동일 바이트를 재생성한다.

`studio-media.ts`는 같은 HD/UHD 사분면과 alpha-mask를 재사용해 `photo`·`title`·
`media-group`을 배치한다. 사진/제목의 stable 필드 ID와 선택 기본값으로 실제 Inspector·
데이터/출력 조작을 검증한다. 실시간 사진이나 방송 데이터를 나타내지 않는다.

`acceptance.ts`는 `studio-media.ts`에 photo feather/blur/shadow·그룹 opacity,
독립 alpha/순차 효과 probe·multiply/screen·회전 clip을 함께 넣은 V2-03 최종 복합 fixture다.
1920×1080 문서의 같은 배치로 HD/UHD 변형본을 선택하며 외부 파일은 추가하지 않는다.
`browser/acceptance.spec.ts`의 독립 좌표/색 probe와 `browser/performance.spec.ts`의
첫 프레임·10회 예열·고정 입력 100회 측정에 사용한다.

`graphics.ts`는 같은 로컬 media 문서를 불변 정의/base·대체 구도와 공개 스타일 목록으로 감싼다.
`tests/v2/graphics.test.ts`에서 두 인스턴스의 string/image 데이터 격리·원본 보존·명시적 변형과
revision 선택·override 한도/타입·own key·registry 참조 해제를 검사한다. 04-a는 순수 계약이며
이 fixture를 실제 송출 UI나 CasparCG에 연결한 상태가 아니다.

04-b의 `graphicPair()`는 독립 A/B 데이터, `graphicRevisionFixture()`는 같은 필드/공개 속성을
보존하며 제목 위치를 바꾼 r2 정의다. 개발 비교 화면과 독립 renderer에서 이 fixture를 사용한다.
`browser/graphics.spec.ts`는 두 key 캡처·명시적 revision·속성 복원·필드/출력 변경·현재/이전
자산 실패·동시 native 출력 격리와 desktop/mobile 조작을 검증한다.

`reuse.ts`의 `reuseInput`은 고정/이름 계측에서 기존 복합 fixture를 사용하고, 사진 교체 계측에서만
두 번째 HD/UHD family catalog를 추가한다. `reuseGraphic`은 같은 효과 장면을 정의/변형/인스턴스로
감싼다. `browser/reuse-acceptance.spec.ts`는 다섯 surface와 native HD/UHD에서 캐시·인스턴스·
현재/이전 실패·복구·해제 격리를 확인한다. `browser/performance.spec.ts`는 출력/변경 유형마다
cache off/on을 각각 cold 1회·예열 10회·측정 100회로 비교하고 원시 timing/자원/효과 계수를 첨부한다.

`photo-guidelines.ts`는 사진 제작 가이드의 독립 비교 fixture다. 기존 family를 복제하고
`make-photo-guide-media.mjs`로 직접 작성한 CC0 640×360/1280×720 사분면 패턴 4개를 추가한다.
기존 원본 파일은 편집하지 않는다. 파일별 bytes·SHA-256·크기는 `photo-guide-assets.json`에 기록한다.
재생성: `node tests/v2/fixtures/make-photo-guide-media.mjs`.

`pnpm run test:v2:photo-guidelines`는 `benchmarks/photo-guidelines.spec.ts`를 1 worker로 실행한다.
HD/UHD별 원본 크기·고정/사진 shadow·blur 영역·crop·feather의 9조건, 각 cold 1회·예열 5회·
측정 20회다. 작은 영역은 문서 640×360, 큰 영역은 960×540이며 출력 배율을 각각 적용한다.
`small-fit`은 충분한 최소 후보를 자동 선택하고 나머지는 양 출력에서 3840×2160 후보만 남겨
원본 크기를 고정한다. 단순 패턴의 최종 cache off/on과 동등 비교 3쌍의 RGBA, 색 probe,
선택/hash·효과 횟수·실제 자원 한도/해제를 검사한다. 사진 품질·실제 TAKE를 인증하지 않는다.
보고서는 `playwright-report/photo-guidelines/`, 추적은 `test-results/photo-guidelines/`에 둔다.
기존 브라우저 100회 회귀와 분리된 탐색 계측이며 `verify:v2`에는 자동 추가하지 않는다.

## 자동 배치 Runtime fixture

`auto-layout.ts`는 schema 4의 이름/직책 가로 배치와 남은 영역의 사진을 만든다. 이름은
한 줄 hug, 직책은 최대 두 줄 fill, 두 배경은 group background다. 기존 SUIT 폰트와
CC0 media HD/UHD 파일을 재사용하며 외부 자산·DB가 필요하지 않다.
`browser/auto-layout.spec.ts`는 실제 폰트·원본 보존·오류 복구·해결 폭의 이미지 품질·
캐시/효과·측정 자원 해제를 검사한다. 줄 수와 최소/최대 폭은 검사 사례의 선택값이며
모든 방송 그래픽의 제작 기본값으로 확정하지 않는다.

같은 파일의 `autoLayoutPair()`는 하나의 정의를 사용하는 A/B 인스턴스에 서로 다른 이름·직책을
지정한다. 제작 비교 화면의 ‘자동 배치 문서’와 ‘자동 배치 인스턴스 A/B’에서 사용한다.
`browser/layout-inspector.spec.ts`는 관계·크기·초과·배경·순서 편집, 자유 전환과 현재 box 보존,
원본/인스턴스 독립성, 같은 작업 안의 설정 변경과 드래그 취소, 데스크톱/모바일 넘침을 확인한다.

## 자동 배치 통합 인수·최대 규모

`layout-acceptance.ts`의 복합 문서는 이름/직책/사진 배치에 그룹 배경·마스크·shadow·opacity와
독립 blur 장식을 포함한다. 같은 문서를 native HD/UHD와 다섯 surface에 그린다.
`browser/layout-acceptance.spec.ts`는 cache off/on RGBA, HD/UHD 문서 기하·이미지 선택,
Studio 없는 독립 인스턴스의 실패/복구/종료와 최대 노드·깊이 초과 거부를 확인한다.

같은 fixture 파일의 `layoutStressFixture()`는 총 1,000개 노드의 가로(깊이 2)·중첩(깊이 16)
자동 배치를 만든다. 1단위 합성 글자는 계산량 검사용이며 방송 템플릿의 권장값이 아니다.
`browser/layout-capacity.spec.ts`는 HD/UHD × 두 구조 × cache off/on의 cold 1회·예열 5회·
변경 입력 20회를 기록한다. 독립 배분 수치·DAG 상한·실제 Canvas 해제·원본 보존을 검사하고,
시간·관리 메모리·V8 heap 관측과 원시 sample을 JSON 첨부한다. 상세 방법과 한계는
이 저장소의 `tests/v2/auto-layout` 테스트를 따른다.

## 정적 원본 제작 계약

`authoring.ts`는 기존 `graphics.ts`의 로컬 합성 fixture를 초안·게시 후보·사용 항목으로 감싼다.
실제 DB·워크스페이스 권한·방송 원고를 사용하지 않는다. `authoring.test.ts`는 구조화된 미완성
초안/게시 후보·폼/ID·조건부 교체·typed 값·데이터 사진/family·시험 원문 서식의 분리를 검증한다.
`browser/authoring.spec.ts`는 기존 `alternate-hd.png`로 새 사진을 사용하고 5개 surface 픽셀을
대조한다. 작은 `alpha-mask.png`는 strict 품질에서 저해상도 거부를 시험하는 자료이며 정상 사진
교체 fixture로 쓰지 않는다. 시험 서식의 비승계·새 사진 누락/준비 실패도 확인한다.
이 검증은 후보/렌더 입력 경계이며 영속 저장·실제 게시·큐시트 업무 인수의 완료가 아니다.
