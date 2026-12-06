# 방송 그래픽 예제

통합 [start-seed](../../infra/start-seed/README.md)와 함께 사용하는 독립 HTML·수정 소스입니다.
외부 CDN 요청 없이 완성 HTML을 열 수 있습니다. HTML 문서는 통합 시드의 본사 공간에 포함됩니다.

| 예제 | 미리보기 / 소스 | WebCG 문서 | 버전 |
| --- | --- | --- | --- |
| 뉴스7 좌하단 CSS 3D 로고 | [HTML](news7-logo/news7-grid-fit.html) | [JSON](news7-logo/document.json) | 영역 맞춤 r3 |
| 누리호 발사·비행 | [HTML](nuri-flight/index.html) | [JSON](nuri-flight/document.json) | 2026-11-09 v6 |
| 라이브 대담 4단계 패키지 (BBC/CNN 문법) | [HTML](live-debate-package/graphic.html) · [CSS](live-debate-package/graphic.css) · [JS](live-debate-package/graphic.js) | [JSON](live-debate-package/document.json) | r1 (스튜디오 쇼케이스 연동) |
| 국제 축구 스코어버그 (FIFA/EPL 문법) | [HTML](match-scorebug/graphic.html) · [CSS](match-scorebug/graphic.css) · [JS](match-scorebug/graphic.js) | [JSON](match-scorebug/document.json) | r2 (스튜디오 쇼케이스 연동) |
| 탁구 매치 스코어보드 (WTT/올림픽 문법) | [HTML](table-tennis-scoreboard/graphic.html) · [CSS](table-tennis-scoreboard/graphic.css) · [JS](table-tennis-scoreboard/graphic.js) | [JSON](table-tennis-scoreboard/document.json) | r1 (스튜디오 쇼케이스 연동) |
| 야구 중계 스코어버그 (MLB/KBO 문법) | [HTML](baseball-scorebug/graphic.html) · [CSS](baseball-scorebug/graphic.css) · [JS](baseball-scorebug/graphic.js) | [JSON](baseball-scorebug/document.json) | r1 (스튜디오 쇼케이스 연동) |
| 농구 중계 스코어바 (NBA/FIBA 문법) | [HTML](basketball-scorebug/graphic.html) · [CSS](basketball-scorebug/graphic.css) · [JS](basketball-scorebug/graphic.js) | [JSON](basketball-scorebug/document.json) | r1 (스튜디오 쇼케이스 연동) |
| 배구 매치 스코어보드 (FIVB/VNL 문법) | [HTML](volleyball-scoreboard/graphic.html) · [CSS](volleyball-scoreboard/graphic.css) · [JS](volleyball-scoreboard/graphic.js) | [JSON](volleyball-scoreboard/document.json) | r1 (스튜디오 쇼케이스 연동) |

![5대 스포츠 방송 스코어보드 HTML 패키지 미리보기](../../docs/assets/sports-scoreboard-package.webp)

소스 수정 후 저장소 루트에서 재생성할 수 있습니다.

```sh
node examples/broadcast/nuri-flight/build.mjs
```

뉴스7 로고는 `graphic.html`, `graphic.css`, `graphic.js`와 가져오기 JSON을 제공합니다.
예제를 수정·빌드하는 작업은 설치된 DB나 고정된 시드를 자동 변경하지 않습니다.
시드의 버전과 소스가 다르면 단위 검사에서 알려줍니다.

누리호는 공개 비행 계획을 설명하는 시각화이며 실시간 계측 데이터가 아닙니다.
누리호의 상세 근거·NASA 지구 이미지 출처는 [sources.json](nuri-flight/sources.json)에 있습니다.

Three.js의 MIT 고지와 SUIT/Pretendard의 글꼴 고지를 각 폴더에 동봉했습니다.
방송사 로고·참고 이미지·제3자 자산을 프로젝트 코드의 Apache-2.0으로 재표시하지 않습니다.
과거 녹화 영상·검수 스크린샷·계정 연결 스크립트·옛 버전 ZIP은 제외했습니다.
