# WebCG Studio

React/Vite 기반의 실제 제품 화면입니다. 그래픽·HTML 편집기, 작업공간 자산,
큐시트, 송출 프로젝트와 오퍼레이터 화면을 포함합니다.

[루트 설치 안내](../../README.md)를 따라 `corepack pnpm dev`를 실행한 뒤
`http://127.0.0.1:5278/login/`에 접속합니다. 개발 계정 정보는 `.local/v2/login.txt`에 있습니다.

`corepack pnpm run dev:v2:reference`는 `http://127.0.0.1:5280`에서 합성 데이터의
UI reference 모드를 엽니다. 이 모드의 예시 자료·계정은 운영 데이터가 아니며,
실제 제품/API 연결 검증과 구분해야 합니다.

`corepack pnpm --filter @webcg/studio build`로 빌드합니다. 외부 환경의 공개 Auth 설정과
선택적 로컬 클라이언트 주소는 [.env.example](.env.example)을 참고하세요.
비밀 API 키와 DB 접속 문자열을 `VITE_*` 환경변수에 넣지 마세요.

내장 도움말 이미지와 랜딩 화면은 합성 UI의 예시 화면입니다.
`tests/usage-guides.spec.ts`가 도움말 이미지와 사용 흐름을 검증합니다.
