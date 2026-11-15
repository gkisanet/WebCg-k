# 독립 Renderer

Studio UI와 별도로 HTML·Scene 방송 그래픽을 그리는 Vite 앱입니다.
공통 `@webcg/scene`과 `@webcg/contracts`를 사용합니다.

```sh
corepack pnpm run dev:v2:renderer
corepack pnpm --filter @webcg/renderer build
```

로컬 개발 주소는 `http://127.0.0.1:5277`입니다. 루트 개발 명령은
`http://127.0.0.1:4280`의 API로 렌더러 요청을 프록시합니다.
다른 API를 사용하려면 renderer 패키지를 직접 실행하면서 `WEBCG_V2_API_PROXY`를 지정하세요.

Studio의 출력창·주소 복사로 발급한 프로젝트 출력 URL을 사용합니다. 출력 키는
사용자 로그인 키와 다르며 편집·TAKE 권한을 주지 않습니다. 해당 URL은 공개 문서나
Git에 게시하지 마세요. 계약은 [playout-session](../../docs/v2/playout-session.openapi.json)과
[output-client](../../docs/v2/output-client.openapi.json)에 정의되어 있습니다.

미리 동기화한 자산을 쓰는 실행은 [로컬 클라이언트 안내](../output-client/README.md)를
참고하세요. Chromium 기반 소프트웨어 검증과 CasparCG CEF·DeckLink 실물 검증은 별도입니다.
