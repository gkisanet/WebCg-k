import type { HtmlDocument } from "./html-graphic-document";

/** Editable starter content. The surrounding canvas stays transparent. */
export function htmlScoreboardStarter(): Omit<
  HtmlDocument,
  "revision" | "layout"
> {
  return {
    html: `<!-- 투명 캔버스의 하단에만 점수판을 표시합니다. -->
<article class="graphic scoreboard" aria-label="경기 스코어보드">
  <header class="board-meta">
    <span>LIVE SCORE</span>
    <span data-field="round"></span>
    <span class="result" hidden>경기 종료</span>
  </header>
  <div class="match">
    <span class="team team-home" data-field="homeName"></span>
    <div class="score">
      <span data-field="home"></span>
      <span class="separator">:</span>
      <span data-field="away"></span>
    </div>
    <span class="team team-away" data-field="awayName"></span>
  </div>
</article>`,
    css: `/* 위치와 크기는 선택한 그리드 영역 안의 로컬 좌표입니다. */
:host { --accent: #82dfca; --surface: #102b39; font-family: 'WebCG Preview', sans-serif; }
* { box-sizing: border-box; }
html, body { margin: 0; width: 100%; height: 100%; background: transparent; }
.scoreboard { position: absolute; left: 5%; bottom: 6%; width: min(620px, 90%); color: #fff; background: var(--surface); border-left: 4px solid var(--accent); border-radius: 4px; overflow: hidden; font-variant-numeric: tabular-nums; }
.board-meta { display: flex; align-items: center; gap: 16px; padding: 8px 18px; background: #091b25; color: var(--accent); font-size: clamp(10px, .7cqw, 14px); line-height: 1.2; }
.board-meta [data-field="round"] { margin-left: auto; }
.result { color: #fff; }
.match { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: 16px; padding: 14px 18px; }
.team { min-width: 0; font-size: clamp(12px, 1.4cqw, 27px); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.team-away { text-align: right; }
.score { display: flex; align-items: center; gap: 14px; font-size: clamp(24px, 2.2cqw, 42px); font-weight: 700; line-height: 1; }
.separator { color: var(--accent); font-size: .65em; }`,
    js: `// 조작 버튼 → 입력값 변경 → update. 팀 이름과 점수는 data-field로 자동 연결됩니다.
export default (graphic) => {
  const render = ({ data }) => {
    for (const { root } of graphic.targets) {
      const result = root.querySelector('.result');
      if (result) result.hidden = data.finished !== true;
    }
  };
  return { prepare: render, update: render };
};`,
    fields: [
      { id: "homeName", key: "homeName", label: "홈팀", type: "text" },
      { id: "awayName", key: "awayName", label: "원정팀", type: "text" },
      { id: "home", key: "home", label: "홈 점수", type: "number" },
      { id: "away", key: "away", label: "원정 점수", type: "number" },
      {
        id: "round",
        key: "round",
        label: "경기 구간",
        type: "select",
        options: ["전반", "후반", "연장"],
      },
      { id: "finished", key: "finished", label: "경기 종료", type: "boolean" },
    ],
    values: {
      homeName: "HOME",
      awayName: "AWAY",
      home: 0,
      away: 0,
      round: "전반",
      finished: false,
    },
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
    steps: [{ id: "intro", label: "스코어보드" }],
  };
}
