import { tr } from "../../i18n";
import { type HtmlDocument, htmlTargets } from "./html-graphic-document";
import { htmlRequestTemplate } from "./html-request-templates";

export function htmlExternalAiPrompt(document: HtmlDocument) {
  return `방송용 HTML 그래픽을 제작해 주세요. 아래 형식의 완전한 JSON 하나만 반환하세요. 설명은 JSON 밖에 쓰지 마세요.
맨 아래 제작 요청 양식의 예시를 원하는 내용으로 고쳐 사용합니다.

제작 영역(로컬 좌표, 단위 px): ${JSON.stringify(htmlTargets(document.layout).map(({ width, height }) => ({ width, height })))}
선택 영역의 0,0에서 시작하며 외부 화면 좌표를 더하지 마세요. cqw/cqh와 %를 사용하세요.
외부 CDN, import, fetch, 저장소, parent 접근 없이 동작해야 합니다. 한글 서체는 로컬 'WebCG Preview', sans-serif를 사용하세요. 이미지는 포함 data:image 또는 inline SVG만 사용하세요.
방송 미술 품질 기준: html, body 배경은 transparent로 두고 90% Title-Safe 안쪽에 각진(0~2px) 매트 방송 플레이트(#0b0f17·#f4f1ea 2단 계층과 4~6px 시그널 악센트 바)와 7:1 이상 고대비, 숫자 고정폭(tabular-nums), 방향성 clip-path 와이프 모션을 사용하세요. 둥근 SaaS 칩/필, 블러 글래스 카드, 네온 테두리는 사용하지 마세요.
html은 body 내부 조각, css는 별도 문자열, js는 ES module 문자열입니다.
data-field="key"는 입력값에 연결됩니다. img는 src, 나머지는 textContent에 연결됩니다.
JS가 필요하면 export default (graphic) => ({ prepare, settle, show, update, goto, out, dispose }) 형식입니다.
graphic.targets는 {id,width,height,root:ShadowRoot} 배열입니다. document.querySelector 대신 target.root.querySelector를 사용하세요.
hook은 {data,step,signal}을 받고 짧은 Promise로 완료해야 합니다. 타이머는 out/dispose에서 정리하세요.
IN/OUT 모션을 요청하면 show/out을 구현하고, settle은 애니메이션 없이 현재 data/step의 최종 표시를 준비해야 합니다. signal.abort 시 애니메이션을 취소하세요. CUT은 host의 즉시 전환이며 커스텀 CUT 함수나 지연을 만들지 마세요. 실제 송출의 자체 모션 지원은 사용자가 편집기에서 별도 선택합니다.
HTML 내부 조작 버튼은 만들지 말고 controls를 사용하세요. 앱이 조작 UI를 자동 생성합니다.
필드 ID와 key는 고유하게 유지하고 160자 이하로 작성하세요. key는 영문자로 시작하며 영문/숫자/_만 사용합니다. number는 유한수, boolean은 true/false, color는 #RRGGBB 6자리입니다. 배열/객체 입력 필드는 사용하지 마세요. 타입은 text/multiline/number/boolean/select/color/image, select는 options 문자열 배열입니다.
defaults는 field key를 쓰는 객체입니다. 모든 필드에 타입에 맞는 기본값을 넣으세요.
controls는 최대48개이며 다음 세 종류만 사용합니다:
{id,label,kind:"toggle",fieldId}: boolean을 반전.
{id,label,kind:"choice",fieldId}: select 옵션(최대12개)을 선택 버튼으로 표시.
{id,label,kind:"action",effects:[...]}: 최대16개 서로 다른 필드의 값을 원자 변경.
effect는 {op:"set",fieldId,value} 또는 {op:"increment",fieldId,amount,min,max}만 허용합니다.
임의 함수 호출, 표현식, 중첩 UI 레이아웃은 넣지 마세요. 필드 ID를 참조하면 앱이 관련 버튼을 자동 배치합니다.
조작 버튼 UX 원칙: 버튼 라벨은 오퍼레이터가 즉시 읽을 수 있게 2~6자 한국어로 짧게 쓰고("+1", "-1", "시작/정지", "점수 초기화"), 숫자 증감은 같은 fieldId에 -/+ 쌍으로 두어 스텝퍼로 묶이게 하며, 6개 이하 상호 배타 선택은 choice(세그먼트 바), 이진 상태는 toggle을 사용하고, 다중 필드 초기화는 하나의 일괄 action으로 묶어 마지막에 배치하며 중복 버튼을 만들지 마세요.
steps는 안정 id/label 배열이고 하나 이상 필요합니다. data-step="id"의 표시 여부는 host가 hidden으로 관리합니다.

반환 예:
${JSON.stringify(
  {
    html: '<section class="strap"><div class="bar"></div><div class="tier-main"><span class="tag">LIVE</span><h1 data-field="title"></h1></div><div class="tier-sub"><span data-field="score"></span></div></section>',
    css: ":host{font-family:'WebCG Preview',sans-serif}html,body{margin:0;width:100%;height:100%;background:transparent}.strap{position:absolute;left:5%;bottom:8%;display:grid;grid-template-columns:6px auto;background:#0b0f17;color:#f8fafc;font-variant-numeric:tabular-nums}.bar{grid-row:1/3;background:#c8102e}.tier-main{display:flex;align-items:center;gap:1.2cqw;padding:1.4cqh 2cqw}.tag{background:#c8102e;padding:.3cqh .8cqw;font-size:2.2cqh;font-weight:800;letter-spacing:.08em}h1{margin:0;font-size:4.2cqh}.tier-sub{background:#f4f1ea;color:#111827;padding:.9cqh 2cqw;font-size:2.8cqh;font-weight:700}",
    js: "",
    fields: [
      {
        id: "title",
        key: "title",
        get label() {
          return tr("제목");
        },
        type: "text",
      },
      {
        id: "score",
        key: "score",
        get label() {
          return tr("점수");
        },
        type: "number",
      },
    ],
    defaults: { title: "방송 그래픽", score: 0 },
    controls: [
      {
        id: "up",
        get label() {
          return tr("점수 +1");
        },
        kind: "action",
        effects: [
          { op: "increment", fieldId: "score", amount: 1, min: 0, max: 999 },
        ],
      },
    ],
    steps: [
      {
        id: "intro",
        get label() {
          return tr("소개");
        },
      },
    ],
  },
  null,
  2,
)}

제작 요청:
${htmlRequestTemplate(document)}
`;
}
