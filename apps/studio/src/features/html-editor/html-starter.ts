import type { HtmlDocument } from "./html-graphic-document";

/** Editable starter content. Transparent canvas with sharp broadcast scorebug plates. */
export function htmlScoreboardStarter(): Omit<
  HtmlDocument,
  "revision" | "layout"
> {
  return {
    html: `<!-- 투명 캔버스의 Title-Safe 위치에 방송 스코어버그를 배치합니다. -->
<article class="graphic scoreboard" aria-label="경기 스코어보드">
  <div class="bug-row">
    <span class="bug-league">MATCHDAY</span>
    <div class="team-cell team-home">
      <span class="kit-bar kit-home" aria-hidden="true"></span>
      <span class="team" data-field="homeName"></span>
    </div>
    <div class="score-box">
      <span data-field="home"></span>
      <span class="separator">-</span>
      <span data-field="away"></span>
    </div>
    <div class="team-cell team-away">
      <span class="team" data-field="awayName"></span>
      <span class="kit-bar kit-away" aria-hidden="true"></span>
    </div>
    <span class="period-cell" data-field="round"></span>
    <span class="result" hidden>FT</span>
  </div>
</article>`,
    css: `/* 위치와 크기는 선택한 그리드 영역 안의 로컬 좌표입니다. */
:host {
  --surface: #0b0f17;
  --ivory: #f4f1ea;
  --accent: #c8102e;
  --away-accent: #1d4ed8;
  font-family: 'WebCG Preview', sans-serif;
}
* { box-sizing: border-box; }
html, body { margin: 0; width: 100%; height: 100%; background: transparent; }
.scoreboard {
  position: absolute;
  left: 5%;
  bottom: 7%;
  max-width: 90%;
  font-variant-numeric: tabular-nums;
  border-radius: 2px;
  overflow: hidden;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
}
.bug-row {
  display: inline-flex;
  align-items: stretch;
  min-height: clamp(48px, 6.2cqh, 74px);
  background: var(--surface);
  color: #f8fafc;
}
.bug-league {
  display: inline-flex;
  align-items: center;
  padding: 0 clamp(10px, 1cqw, 18px);
  background: #141b29;
  color: #cbd5e1;
  font-size: clamp(10px, .72cqw, 14px);
  font-weight: 800;
  letter-spacing: 0.1em;
  border-right: 1px solid rgba(255, 255, 255, 0.12);
}
.team-cell {
  display: inline-flex;
  align-items: center;
  gap: clamp(8px, .75cqw, 14px);
  min-width: clamp(92px, 8cqw, 156px);
  padding: 0 clamp(10px, 1cqw, 18px);
  background: var(--ivory);
  color: #0f172a;
}
.team-home { padding-left: 0; }
.team-away { padding-right: 0; justify-content: flex-end; }
.kit-bar {
  width: 6px;
  align-self: stretch;
  flex-shrink: 0;
}
.kit-home { background: var(--accent); }
.kit-away { background: var(--away-accent); }
.team {
  font-size: clamp(14px, 1.25cqw, 24px);
  font-weight: 800;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  white-space: nowrap;
}
.score-box {
  display: inline-flex;
  align-items: center;
  gap: clamp(8px, .65cqw, 14px);
  padding: 0 clamp(12px, 1.1cqw, 22px);
  background: #0b0f17;
  color: #ffffff;
  font-size: clamp(20px, 1.75cqw, 34px);
  font-weight: 800;
  line-height: 1;
}
.separator {
  color: rgba(255, 255, 255, 0.48);
  font-weight: 600;
}
.period-cell {
  display: inline-flex;
  align-items: center;
  padding: 0 clamp(10px, .9cqw, 18px);
  background: #1a2233;
  color: #f8fafc;
  font-size: clamp(11px, .85cqw, 16px);
  font-weight: 700;
  letter-spacing: 0.04em;
  white-space: nowrap;
}
.result {
  display: inline-flex;
  align-items: center;
  padding: 0 clamp(10px, .9cqw, 16px);
  background: var(--accent);
  color: #ffffff;
  font-size: clamp(11px, .85cqw, 16px);
  font-weight: 800;
  letter-spacing: 0.08em;
}
.result[hidden] { display: none; }`,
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
