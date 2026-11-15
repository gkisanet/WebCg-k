# 로컬 출력 클라이언트

중앙 API에서 할당된 자료를 동기화하고, 파일 캐시·SQLite 상태·로컬 렌더러를 관리하는
Node 프로세스입니다. 중앙 서버와 같은 PC 또는 출력 PC에 별도로 설치합니다.
현재 직접 TAKE 연결은 **Studio와 클라이언트가 같은 PC**인 구성을 대상으로 합니다.

## 설정

1. Studio의 출력 클라이언트 관리 화면에서 클라이언트를 등록하고 재생할 프로젝트를 할당합니다.
2. 발급된 등록 키를 `.local/output-client/registration.key`에 저장합니다. Unix 권한은 `0600`이어야 합니다.
3. 루트에서 `corepack pnpm build`로 렌더러를 빌드합니다.
4. 아래 설정을 `.local/output-client/config.json`으로 저장합니다.

```json
{
  "apiUrl": "http://127.0.0.1:4280/api/v2",
  "operatorOrigin": "http://127.0.0.1:5278",
  "registrationKeyFile": "./registration.key",
  "dataDir": "./cache",
  "rendererDir": "../../apps/renderer/dist",
  "port": 4617,
  "pollIntervalMs": 30000,
  "maxCacheBytes": 4294967296,
  "minFreeBytes": 268435456,
  "retainBundles": 3,
  "retentionMs": 86400000,
  "concurrency": 2
}
```

경로는 설정 파일 위치를 기준으로 해석합니다.

```sh
chmod 600 .local/output-client/registration.key
corepack pnpm --filter @webcg/output-client start --config ../../.local/output-client/config.json
```

Studio 프로세스에 `VITE_WEBCG_V2_OUTPUT_CLIENT_URL=http://127.0.0.1:4617`을 전달해
실행하거나 해당 값으로 빌드합니다. `operatorOrigin`은 실제 Studio origin과 정확히
일치해야 합니다. 빌드된 Studio를 API에서 제공하면 `http://127.0.0.1:4280`으로 바꾸세요.
브라우저가 로컬 네트워크 접근 권한을 요청하면 해당 연결을 허용해야 합니다.

등록 키는 브라우저 URL이나 공개 Git 저장소에 넣지 않습니다. 키 폐기·프로젝트 할당·
준비 상태는 중앙 API를 통해 관리합니다. API 계약은
[output-client.openapi.json](../../docs/v2/output-client.openapi.json)에 있습니다.

`pollIntervalMs`는 자산 동기화 주기이며 TAKE마다 기다리는 시간은 아닙니다. 준비된 로컬
재생에는 별도 짧은 유효기간의 권한 확인이 사용됩니다. 이 클라이언트는 CasparCG 실행·
DeckLink 채널 매핑·SDI 출력을 설치하거나 구성하지 않습니다.
