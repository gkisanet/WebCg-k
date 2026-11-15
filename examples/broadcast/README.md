# 방송 그래픽 예제

통합 [start-seed](../../infra/start-seed/README.md)와 함께 사용하는 독립 HTML·수정 소스입니다.
외부 CDN 요청 없이 완성 HTML을 열 수 있습니다. HTML 문서는 통합 시드의 본사 공간에 포함됩니다.

| 예제 | 미리보기 | WebCG 문서 | 버전 |
| --- | --- | --- | --- |
| 뉴스7 좌하단 CSS 3D 로고 | [HTML](news7-logo/news7-grid-fit.html) | [JSON](news7-logo/document.json) | 영역 맞춤 r3 |
| 누리호 발사·비행 | [HTML](nuri-flight/index.html) | [JSON](nuri-flight/document.json) | 2026-11-09 v6 |
| 구룡마을 화재 | [HTML](guryong-fire/preview.html) | [JSON](guryong-fire/document.json) | 2026-11-06 v2 |
| 청주 폭우·침수 | [HTML](cheongju-flood/preview.html) | [JSON](cheongju-flood/document.json) | 2026-11-06 v2 |

소스 수정 후 저장소 루트에서 재생성할 수 있습니다.

```sh
node examples/broadcast/nuri-flight/build.mjs
node examples/broadcast/guryong-fire/build.mjs
node examples/broadcast/cheongju-flood/build.mjs
```

화재의 입력/그리드 정의는 `guryong-fire/definition.json`에 포함되어 과거 폴더를 참조하지 않습니다.
뉴스7 로고는 `graphic.html`, `graphic.css`, `graphic.js`와 가져오기 JSON을 제공합니다.
예제를 수정·빌드하는 작업은 설치된 DB나 고정된 시드를 자동 변경하지 않습니다.
시드의 버전과 소스가 다르면 단위 검사에서 알려줍니다.

재난 지형·건물·풍향·헬기·침수는 설명용 재구성입니다. 실측 지도나 현재 현황이 아닙니다.
누리호는 공개 비행 계획을 설명하는 시각화이며 실시간 계측 데이터가 아닙니다.
구룡마을은 2023-01-20 화재 보도사진에서 착안한 절차적 재구성이며 원본 사진을 런타임에 가져오지 않습니다.
청주 폭우는 2017-07-16 사건의 설명용 장면입니다.
누리호의 상세 근거·NASA 지구 이미지 출처는 [sources.json](nuri-flight/sources.json)에 있습니다.

Three.js의 MIT 고지와 SUIT/Pretendard의 글꼴 고지를 각 폴더에 동봉했습니다.
방송사 로고·참고 이미지·제3자 자산을 프로젝트 코드의 Apache-2.0으로 재표시하지 않습니다.
과거 녹화 영상·검수 스크린샷·계정 연결 스크립트·옛 버전 ZIP은 제외했습니다.
