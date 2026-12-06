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
      html: `<article class="graphic match-bug" aria-label="경기 스코어보드">
  <span class="bug-tag">LIVE SCORE</span>
  <span class="bug-round" data-field="round"></span>
  <div class="score-strip">
    <span class="club">HOME</span>
    <strong class="score-num" data-field="home"></strong>
    <span class="colon">:</span>
    <strong class="score-num" data-field="away"></strong>
    <span class="club">AWAY</span>
  </div>
  <p class="result" hidden>경기 종료</p>
</article>`,
      css: `:host { --accent: #c8102e; --away: #1d4ed8; --surface: #0b0f17; --ivory: #f4f1ea; }
* { box-sizing: border-box; }
html, body { margin: 0; width: 100%; height: 100%; background: transparent; font-family: 'WebCG Preview', sans-serif; }
.match-bug {
  position: absolute;
  left: 5%;
  bottom: 7%;
  display: inline-flex;
  align-items: stretch;
  border-radius: 2px;
  overflow: hidden;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
  font-variant-numeric: tabular-nums;
}
.bug-tag {
  display: inline-flex;
  align-items: center;
  padding: 0 1.1cqw;
  background: var(--accent);
  color: #ffffff;
  font-size: clamp(11px, 1.5cqh, 16px);
  font-weight: 800;
  letter-spacing: 0.09em;
}
.bug-round {
  display: inline-flex;
  align-items: center;
  padding: 0 1cqw;
  background: #172030;
  color: #e2e8f0;
  font-size: clamp(11px, 1.5cqh, 16px);
  font-weight: 700;
}
.score-strip {
  display: inline-flex;
  align-items: center;
  gap: 0.9cqw;
  padding: 1.1cqh 1.6cqw;
  background: var(--surface);
  color: #f8fafc;
}
.club {
  font-size: clamp(12px, 1.7cqh, 20px);
  font-weight: 800;
  letter-spacing: 0.06em;
  color: #cbd5e1;
}
.score-num {
  font-size: clamp(20px, 3.2cqh, 38px);
  font-weight: 800;
  line-height: 1;
  color: #ffffff;
}
.colon { color: rgba(255, 255, 255, 0.45); font-size: clamp(16px, 2.4cqh, 26px); }
.result {
  margin: 0;
  display: inline-flex;
  align-items: center;
  padding: 0 1.2cqw;
  background: var(--ivory);
  color: #111827;
  font-size: clamp(11px, 1.5cqh, 16px);
  font-weight: 800;
}
.result[hidden] { display: none; }`,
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
    html: `<article class="graphic debate-clock" aria-label="토론 발언 타이머">
  <span class="clock-bar" aria-hidden="true"></span>
  <div class="clock-copy">
    <span class="eyebrow">DEBATE · SPEAKING TIME</span>
    <p class="speaker-line" data-field="speaker"></p>
  </div>
  <h1 class="clock">01:00</h1>
</article>`,
    css: `:host { --accent: #c8102e; --surface: #0b0f17; --ivory: #f4f1ea; }
* { box-sizing: border-box; }
html, body { margin: 0; width: 100%; height: 100%; background: transparent; font-family: 'WebCG Preview', sans-serif; }
.debate-clock {
  position: absolute;
  left: 5%;
  bottom: 7%;
  display: inline-flex;
  align-items: stretch;
  background: var(--surface);
  color: #f8fafc;
  border-radius: 2px;
  overflow: hidden;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
  font-variant-numeric: tabular-nums;
}
.clock-bar { width: 6px; background: var(--accent); flex-shrink: 0; }
.clock-copy {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 0.35cqh;
  padding: 1.1cqh 1.8cqw;
}
.eyebrow {
  color: #94a3b8;
  font-size: clamp(10px, 1.35cqh, 15px);
  font-weight: 800;
  letter-spacing: 0.1em;
}
.speaker-line {
  margin: 0;
  font-size: clamp(14px, 2.2cqh, 24px);
  font-weight: 700;
  color: #ffffff;
}
.clock {
  margin: 0;
  display: inline-flex;
  align-items: center;
  padding: 0 1.8cqw;
  background: var(--ivory);
  color: #111827;
  font-size: clamp(22px, 3.6cqh, 40px);
  font-weight: 800;
  line-height: 1;
}`,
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
