import {
  createHtmlDocument,
  type HtmlDocument,
  type HtmlLayout,
} from "./html-graphic-document";

export function htmlControlExample(
  kind: "scoreboard" | "timer",
  layout: HtmlLayout,
): HtmlDocument {
  const doc = createHtmlDocument(layout);
  if (kind === "scoreboard")
    return {
      ...doc,
      html: '<article class="graphic"><span class="eyebrow" data-field="round"></span><h1><span data-field="home"></span> : <span data-field="away"></span></h1><p class="result">경기 종료</p></article>',
      fields: [
        { id: "home", key: "home", label: "홈 점수", type: "number" },
        { id: "away", key: "away", label: "원정 점수", type: "number" },
        {
          id: "round",
          key: "round",
          label: "경기 구간",
          type: "select",
          options: ["전반", "후반", "연장"],
        },
        {
          id: "finished",
          key: "finished",
          label: "경기 종료",
          type: "boolean",
        },
      ],
      values: { home: 0, away: 0, round: "전반", finished: false },
      controls: [
        {
          id: "round-choice",
          label: "경기 구간",
          kind: "choice",
          fieldId: "round",
        },
        ...(["home", "away"] as const).flatMap((fieldId) =>
          [1, -1].map((amount) => ({
            id: `${fieldId}-${amount}`,
            label: `${fieldId === "home" ? "홈" : "원정"} ${amount > 0 ? "+1" : "−1"}`,
            kind: "action" as const,
            effects: [
              { op: "increment" as const, fieldId, amount, min: 0, max: 999 },
            ],
          })),
        ),
        {
          id: "finished-toggle",
          label: "경기 종료",
          kind: "toggle",
          fieldId: "finished",
        },
        {
          id: "reset",
          label: "점수 초기화",
          kind: "action",
          effects: [
            { op: "set", fieldId: "home", value: 0 },
            { op: "set", fieldId: "away", value: 0 },
            { op: "set", fieldId: "finished", value: false },
          ],
        },
      ],
      js: `// 조작 버튼 → 입력값 변경 → update 호출. UI에서 임의 함수를 실행하지 않습니다.
export default (graphic) => {
  const render = ({ data }) => {
    for (const target of graphic.targets) target.root.querySelector('.result').hidden = !data.finished;
  };
  return { prepare: render, show: render, update: render, goto: render };
};`,
    };
  return {
    ...doc,
    html: '<article class="graphic"><span class="eyebrow">DEBATE TIMER</span><h1 class="clock">01:00</h1><p data-field="speaker"></p></article>',
    fields: [
      {
        id: "speaker",
        key: "speaker",
        label: "발언자",
        type: "select",
        options: ["찬성", "반대"],
      },
      {
        id: "duration",
        key: "duration",
        label: "제한 시간(초)",
        type: "number",
      },
      { id: "running", key: "running", label: "진행", type: "boolean" },
      {
        id: "elapsedMs",
        key: "elapsedMs",
        label: "누적 시간(ms)",
        type: "number",
      },
      {
        id: "startedAtMs",
        key: "startedAtMs",
        label: "시작 기준 시각(ms)",
        type: "number",
      },
    ],
    values: {
      speaker: "찬성",
      duration: 60,
      running: false,
      elapsedMs: 0,
      startedAtMs: 0,
    },
    controls: [
      {
        id: "speaker-choice",
        label: "발언자",
        kind: "choice",
        fieldId: "speaker",
      },
      {
        id: "running-toggle",
        label: "타이머 진행",
        kind: "timer",
        operation: "toggle",
        runningFieldId: "running",
        elapsedFieldId: "elapsedMs",
        startedAtFieldId: "startedAtMs",
      },
      {
        id: "reset",
        label: "시간 초기화",
        kind: "timer",
        operation: "reset",
        runningFieldId: "running",
        elapsedFieldId: "elapsedMs",
        startedAtFieldId: "startedAtMs",
      },
    ],
    playoutMotion: { in: true, out: true },
    js: `// 출력 조작은 서버가 기준 시각과 누적 시간을 확정합니다.
export default (graphic) => {
  let data = {}, timer = null;
  const paint = () => {
    const elapsed = Number(data.elapsedMs) + (data.running ? Math.max(0, graphic.now() - Number(data.startedAtMs)) : 0);
    const seconds = Math.ceil(Math.max(0, Math.min(86400, Number(data.duration)) * 1000 - elapsed) / 1000);
    const text = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
    for (const target of graphic.targets) target.root.querySelector('.clock').textContent = text;
  };
  const stop = () => { clearInterval(timer); timer = null; };
  const render = (next) => { data = next; paint(); };
  const show = ({ data }) => { stop(); render(data); timer = setInterval(paint, 50); };
  return {
    prepare({ data }) { render(data); },
    settle: show, show,
    update({ data }) { render(data); },
    goto({ data }) { render(data); },
    out: stop, dispose: stop,
  };
};`,
  };
}
