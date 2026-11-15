# 개발용 승인 폰트 파일

`apps/api/src/local-dev.ts`가 이 디렉터리의 파일로 로컬 승인 목록
(`.local/v2/registered-fonts.json`)을 만든다. 서버는 등록 시마다 woff2 구조와 아래
SHA-256을 다시 검사하고, 작업공간 등록에는 `font.register` 권한이 필요하다.
이 디렉터리는 운영 폰트 저장소가 아니며 실제 배포의 라이선스 심사를 대신하지 않는다.

여기에는 **상업 이용·수정·재배포가 모두 허용된 SIL Open Font License 1.1 폰트만** 둔다.
재배포가 제한된 폰트(판매 금지 조건만 명시된 무료 폰트 등)는 파일을 저장소에 넣지 않고
운영자 환경의 `WEBCG_V2_FONT_CATALOG`에서 직접 경로를 지정한다.

| 파일 | 폰트 | 굵기 | 출처 | 형식 | SHA-256 |
|---|---|---|---|---|---|
| `Pretendard-Regular.woff2` | Pretendard | 400 | [orioncactus/pretendard](https://github.com/orioncactus/pretendard) v1.3.9 공식 배포 woff2 | 원본 그대로 | `fad853f7f47c6c8b103171e7193fa095708cdcd70850a71d93aa5379e8a61d63` |
| `Pretendard-Medium.woff2` | Pretendard | 500 | 같은 배포본 | 원본 그대로 | `d03481330eeba0659ab5b87f25ceb504a35de377dd90a0d0aba2982eb2d05e2c` |
| `Pretendard-Bold.woff2` | Pretendard | 700 | 같은 배포본 | 원본 그대로 | `4609c3356e536fafe38f4add0daeceb3d8595d3057bce13c428c33ddbd43d362` |
| `BlackHanSans-Regular.woff2` | 검은고딕 | 400 | [google/fonts `ofl/blackhansans`](https://fonts.google.com/specimen/Black+Han+Sans) | 원본 TTF를 woff2로 형식만 변환 | `5070305d5a829981e884f2370d5c53b18252bf24ef414bb3e6ba9404e90d4af7` |
| `GowunBatang-Regular.woff2` | 고운바탕 | 400 | [google/fonts `ofl/gowunbatang`](https://fonts.google.com/specimen/Gowun+Batang) | 원본 TTF를 woff2로 형식만 변환 | `d0d18ee70a986cb3a5050789635f4e0874204b9e9e0bdd3809cd9184f29cbd8a` |
| `GowunBatang-Bold.woff2` | 고운바탕 | 700 | 같은 원본의 Bold | 원본 TTF를 woff2로 형식만 변환 | `9159e3c6d3442bce3c8959ed62df301b7eeae4d562f3abaaa18ba7fb55694f8c` |
| `DoHyeon-Regular.woff2` | 도현 | 400 | [google/fonts `ofl/dohyeon`](https://fonts.google.com/specimen/Do+Hyeon) | 원본 TTF를 woff2로 형식만 변환 | `0388ecd04ff99f6669a03db42ce859ee73901d5c15d702694e1c1e4106c569e6` |

라이선스 원문은 같은 디렉터리의 `*-LICENSE.txt`다. 2026-09-21에 각 배포본에서 받았다.
`검은고딕`·`고운바탕`·`도현`은 눈누(noonnu.cc)에도 등재된 폰트이며 원문 라이선스는
google/fonts 저장소의 `OFL.txt`를 그대로 보존했다.

## 형식 변환 방법

woff2로 변환한 세 폰트는 **글리프를 서브셋하지 않았다**. 한글 11,172자 음절과 라틴·숫자
글리프가 원본과 같이 남아 있다. 같은 바이트를 재현하려면 저장소 밖의 임시 환경에서
`fonttools 4.62.1` + `brotli`로 원본 TTF를 다시 변환한다.

```sh
python3 -m venv /tmp/webcg-woff2
/tmp/webcg-woff2/bin/pip install "fonttools==4.62.1" brotli
curl -sSLO https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/dohyeon/DoHyeon-Regular.ttf
/tmp/webcg-woff2/bin/python -c "
from fontTools.ttLib import TTFont
font = TTFont('DoHyeon-Regular.ttf')
font.flavor = 'woff2'
font.save('DoHyeon-Regular.woff2')
"
```

변환 도구는 저장소 의존성이 아니다. 파일을 바꿀 때는 출처·라이선스·SHA-256을 함께 갱신하고
기존 `.local/v2/registered-fonts.json`의 항목은 직접 확인한 뒤 정리한다.

## 2026-10-26 눈누 서체 20종 추가

눈누의 인쇄·웹·포장·영상·임베딩·BI/CI 허용 범위와 공식 배포본의 OFL 1.1을 대조했다.
기존 5종은 유지하고 아래 **20개 패밀리·33개 굵기**를 추가했다. 용도에 따른 추가 구매는 없으며
폰트 파일 단독 판매 금지·저작권/라이선스 동봉·Reserved Font Name 조건은 유지한다.
[OFL 공식 안내](https://openfontlicense.org/how-to-use-ofl-fonts)와
[WOFF 변환 조건](https://openfontlicense.org/ofl-faq/#22-can-i-make-and-use-woff-web-open-font-format-versions-of-ofl-fonts)을 따른다.

목록은 `packages/contracts/src/additional-editor-fonts.ts`에 고정한다.
Google Fonts 배포본은 커밋과 원본 SHA-256, 네이버 원본은 다운로드 파일의 SHA-256으로 식별한다.
동일한 WOFF2와 라이선스를 Studio의 `public/fonts` 및 이 승인 파일 디렉터리에 함께 둔다.
로컬 API의 승인 목록에는 추가하되 기존 항목은 덮어쓰지 않으며, 작업공간 등록 권한은 유지한다.
실행 중인 API는 시작 시 읽은 목록을 사용하므로 추가 후 API를 다시 시작해야 새 승인 목록을 제공한다.
원본·장면과 자산 해석의 폰트 개수 상한은 64개이며, HTML 문서의 32개/32MiB 제한과 업로드 검사 제한은 유지한다.

| 서체 | 굵기 | 분류 | 눈누 | 공식 배포본 |
|---|---|---|---|---|
| 본고딕 · Noto Sans KR | 400, 700 | 고딕 | [허용 범위](https://noonnu.cc/font_page/34) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/notosanskr) |
| 본명조 · Noto Serif KR | 400, 700 | 명조 | [허용 범위](https://noonnu.cc/font_page/35) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/notoserifkr) |
| 나눔고딕 | 400, 700 | 고딕 | [허용 범위](https://noonnu.cc/font_page/39) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/nanumgothic) |
| 나눔명조 | 400, 700 | 명조 | [허용 범위](https://noonnu.cc/font_page/41) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/nanummyeongjo) |
| 나눔고딕코딩 | 400, 700 | 고딕 | [허용 범위](https://noonnu.cc/font_page/40) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/nanumgothiccoding) |
| 나눔손글씨펜 | 400 | 손글씨 | [허용 범위](https://noonnu.cc/font_page/44) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/nanumpenscript) |
| 나눔손글씨붓 | 400 | 손글씨 | [허용 범위](https://noonnu.cc/font_page/43) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/nanumbrushscript) |
| IBM Plex Sans KR | 400, 700 | 고딕 | [허용 범위](https://noonnu.cc/font_page/448) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/ibmplexsanskr) |
| 함렛 | 400, 700 | 명조 | [허용 범위](https://noonnu.cc/font_page/757) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/hahmlet) |
| 고운돋움 | 400 | 고딕 | [허용 범위](https://noonnu.cc/font_page/734) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/gowundodum) |
| 주아체 | 400 | 제목용 | [허용 범위](https://noonnu.cc/font_page/53) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/jua) |
| 개구쟁이 · Gaegu | 400, 700 | 손글씨 | [허용 범위](https://noonnu.cc/font_page/762) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/gaegu) |
| 동글 | 400, 700 | 제목용 | [허용 범위](https://noonnu.cc/font_page/748) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/dongle) |
| 송명 · Song Myung | 400 | 명조 | [허용 범위](https://noonnu.cc/font_page/766) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/songmyung) |
| 해바라기 · Sunflower | 500, 700 | 제목용 | [허용 범위](https://noonnu.cc/font_page/765) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/sunflower) |
| 연성체 | 400 | 손글씨 | [허용 범위](https://noonnu.cc/font_page/54) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/yeonsung) |
| Gothic A1 | 400, 700 | 고딕 | [허용 범위](https://noonnu.cc/font_page/891) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/gothica1) |
| 기랑해랑체 | 400 | 제목용 | [허용 범위](https://noonnu.cc/font_page/56) | [배포본](https://github.com/google/fonts/tree/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/kiranghaerang) |
| 나눔스퀘어 | 400, 700 | 고딕 | [허용 범위](https://noonnu.cc/font_page/37) | [배포본](https://hangeul.naver.com/font) |
| 나눔스퀘어라운드 | 400, 700 | 고딕 | [허용 범위](https://noonnu.cc/font_page/38) | [배포본](https://hangeul.naver.com/font) |

### 파일·권리 보존 검증

- TTF에서 WOFF2로 변환할 때 글리프/문자 맵을 서브셋하지 않고 이름·저작권·라이선스 메타데이터를 보존했다.
- Noto Sans KR·Noto Serif KR·Hahmlet은 공식 가변 글꼴의 400/700 정적 인스턴스다.
  해당 표시명은 원문에 지정된 Reserved Font Name을 침해하지 않는다. 인스턴스 생성 사실은 메타데이터의 `variableInstance`에 남긴다.
- 네이버 스퀘어 2종은 [공식 웹폰트 배포](https://hangeul.naver.com/font)에서 받았고, 파일에 포함된 저작권과
  [공식 라이선스 전문](https://help.naver.com/service/30016/contents/18088)을 동봉했다.
- 이름·문자 맵·글리프 수가 변환 전후 일치하는지 확인했다. 모든 서체가 한글 11,172자를 제공하는 것은 아니다.
  Hahmlet·주아·개구쟁이·송명·해바라기·연성·기랑해랑은 원본이 제공하는 범위를 그대로 유지한다.
- `fonttools 4.62.1`, `brotli 1.2.1`을 임시 환경에서 사용했으며 제품 의존성을 추가하지 않았다.
- Studio의 견본·편집기 선택과 API의 바이트 기반 서체 식별이 같은 패밀리/굵기를 사용한다.
  API 승인 목록은 로컬 시작/준비 시 기존 목록에 누락된 항목만 추가한다. 운영에서는 동일 파일을 승인 카탈로그에 포함한다.

| 파일 | SHA-256 | 원본 한글 음절 수 |
|---|---|---|
| `NotoSansKR-Regular.woff2` | `4ce825524318af188f6eef65e10c7ada99b4a02a63531f3d0c6945512e116c37` | 11,172 |
| `NotoSansKR-Bold.woff2` | `63ae9220b8ff19569157192fbc4c51364c36aa05e217d311b867dedb64669b3d` | 11,172 |
| `NotoSerifKR-Regular.woff2` | `1f06a0e651864f63117b164011643a4d88dad3632e2a51956bb278fccab3afbb` | 11,172 |
| `NotoSerifKR-Bold.woff2` | `b7abfc309e40f7c43fa900e70a338d23b9a342d14204b5c48e49df3d22dd2e15` | 11,172 |
| `NanumGothic-Regular.woff2` | `b2b25ce9c9179e0a4c867bd2610e1db5595965345aa1cdb857964ab802c4ee3e` | 11,172 |
| `NanumGothic-Bold.woff2` | `f1a3a97599e73746b1af08f88bc542c0f6b091818ffa67b31efb5b88d49ebc2e` | 11,172 |
| `NanumMyeongjo-Regular.woff2` | `52d27bf4ee205020a4aa9eb19ef4835e4aa04a94f7742b13e69e5c8b9a74072a` | 11,172 |
| `NanumMyeongjo-Bold.woff2` | `65c47ec072dd91cbaac538f4482be3185fb0896b5f3909aa8a9834604b1eec08` | 11,172 |
| `NanumGothicCoding-Regular.woff2` | `3efd5278307d10b6369c8a5bd2f932f9474bb94c3d9c0e8aeca99344a4606197` | 11,172 |
| `NanumGothicCoding-Bold.woff2` | `c9878016f325e778cc3fccd1a68534084d7d169757aad83469b42f17a50d222a` | 11,172 |
| `NanumPenScript-Regular.woff2` | `7b980e463b30a4a3498c0dbdc44d827e6b20e701faa9a205af61e301e50b5575` | 11,172 |
| `NanumBrushScript-Regular.woff2` | `7fc834e74b483d38abf6717f7c0470e57c1d262d080d88e74c017e864ecdc684` | 11,172 |
| `IBMPlexSansKR-Regular.woff2` | `b3bfb53453ebb3d6efcf0e2883e454cc57dd95d3dcf455a84e4ab9d25fc97918` | 11,172 |
| `IBMPlexSansKR-Bold.woff2` | `c621077cb62cd09e9d000f48c2c0c43b76a82662cbacc84bc10d5bf5aba0cf6e` | 11,172 |
| `Hahmlet-Regular.woff2` | `800141d6fc0f8205fb6630285d0470d087c203afd7dfd7a061bfc5011c2cf6b6` | 2,788 |
| `Hahmlet-Bold.woff2` | `11cdb4f24b00d5051a16b14ad9240f231dc902d6d4c74a3337efdcadbb5927be` | 2,788 |
| `GowunDodum-Regular.woff2` | `e9a509a9f93da14481d9c971a39ab6a12510128ae3e23908a56b9d50d2267a78` | 11,172 |
| `Jua-Regular.woff2` | `14ce6936181ba782ef55d9382e7a789046cf65e1a1a2a1d6a8eef6beaf8e5d05` | 2,367 |
| `Gaegu-Regular.woff2` | `8314ea34638997811307b967e465af3f85139b8274f790580c3e56ad16e5fd00` | 2,350 |
| `Gaegu-Bold.woff2` | `608b9e74ed272f45a4e57c086e4a1f2005a5478cac0dc894854772b4cfb26e9a` | 2,350 |
| `Dongle-Regular.woff2` | `b5be125d8f53ea6be681a83d4257f19c86d1bb89cab4a2c9814a48dd0c63d430` | 11,172 |
| `Dongle-Bold.woff2` | `2e304546c7de96f1b0bcc476d66a240ed26b03f981946a46f1900828a1b60ab6` | 11,172 |
| `SongMyung-Regular.woff2` | `161b506c208e55e1e7f7ed12885fbe773d80eb6f44e20989404d2f0cb51a9a31` | 2,350 |
| `Sunflower-Medium.woff2` | `14bd8e6da71937d3a1d0d523d9a7ab416c3cbd3cb146c45039f1020973834c5e` | 2,350 |
| `Sunflower-Bold.woff2` | `7d83e48c44556e649cd4ee40c10d7848d7abc78f8f0ef85b4d86b860358b659f` | 2,350 |
| `YeonSung-Regular.woff2` | `d70f07bd41c7be95564a4b8ad8ff77804c0be98fc2d62e88d5aa47c542fb6e01` | 2,436 |
| `GothicA1-Regular.woff2` | `947cfcb3be18d3a3d2e252a9cf02eaaa6c9f01e42e7c8b7645322910d2471e35` | 11,172 |
| `GothicA1-Bold.woff2` | `fa99a5aa449d28f74593dc560a69253018f3184ff32c4014d3880bf89559c4ae` | 11,172 |
| `KirangHaerang-Regular.woff2` | `1e2a7442ee694e6c35d019f690215720f556310c72ae78aa04dafe083179f4e1` | 2,479 |
| `NanumSquare-Regular.woff2` | `4d809613cb2ee258b1f04c30cec78411ed80dc01319aad0b954b6a7a841407b0` | 11,172 |
| `NanumSquare-Bold.woff2` | `8deddeec28b38acf36f12ad2a145b767547283cec2da516eff12e54d4c6223fb` | 11,172 |
| `NanumSquareRound-Regular.woff2` | `6d670573f49b526ae55aa6907621405f288f572bc894f9011a0dbc316c6fee5e` | 11,172 |
| `NanumSquareRound-Bold.woff2` | `30a38dcf06dde6a55f8ddd2bee94d7b849353c68b9bf359421343343c9c4682e` | 11,172 |

Noto Sans KR·Noto Serif KR·Gowun Dodum은 WOFF2 glyf 변환 없이 압축했다. 동일한 문자·글리프·이름을 보존하면서 기존 128MiB 검사 워커에서 처리할 수 있도록 했으며 검사 한도는 완화하지 않았다.
