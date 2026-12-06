import {
  choice,
  field,
  increment,
  set,
  showcaseDocument,
  toggle,
} from "./shared";

/**
 * WTT / Olympic broadcast-grade Table Tennis scoreboard overlay.
 * Transparent 1920x1080 canvas, bottom-left Title-Safe bug + Step 2 game-by-game summary strap.
 * Sharp 0-2px obsidian/ivory architectural plates, serve indicator, tabular-nums, directional WAAPI wipe.
 */
export function tableTennisScoreboardShowcase() {
  return showcaseDocument({
    html: `<main class="stage" aria-label="탁구 중계 스코어보드">
  <section class="bug" data-bug>
    <header class="bug-head">
      <span class="league" data-field="tournament"></span>
      <span class="meta">
        <span class="format" data-field="matchFormat"></span>
        <span class="status-tag" data-status-tag hidden></span>
      </span>
    </header>
    <div class="row row-a" data-player="a">
      <span class="rail rail-a" aria-hidden="true"></span>
      <span class="nat" data-field="playerACountry"></span>
      <span class="name" data-field="playerAName"></span>
      <span class="serve" data-serve="a" aria-label="서브권"></span>
      <span class="games" data-field="playerAGames"></span>
      <strong class="points" data-field="playerAPoints"></strong>
    </div>
    <div class="row row-b" data-player="b">
      <span class="rail rail-b" aria-hidden="true"></span>
      <span class="nat" data-field="playerBCountry"></span>
      <span class="name" data-field="playerBName"></span>
      <span class="serve" data-serve="b" aria-label="서브권"></span>
      <span class="games" data-field="playerBGames"></span>
      <strong class="points" data-field="playerBPoints"></strong>
    </div>
  </section>

  <section class="summary-strap" data-step="summary">
    <div class="summary-head">
      <span class="summary-kicker" data-field="summaryTitle"></span>
      <span class="summary-match">
        <span data-field="playerAName"></span>
        <em>VS</em>
        <span data-field="playerBName"></span>
      </span>
      <span class="summary-round" data-field="tournament"></span>
    </div>
    <div class="summary-grid">
      <div class="g-col g-head"><span>PLAYER</span><span>G1</span><span>G2</span><span>G3</span><span>G4</span><span>G5</span><span class="g-tot">GAMES</span></div>
      <div class="g-col g-row">
        <span class="g-player"><i class="dot dot-a"></i><b data-field="playerACountry"></b> <span data-field="playerAName"></span></span>
        <span data-field="aG1"></span><span data-field="aG2"></span><span data-field="aG3"></span><span data-field="aG4"></span><span data-field="aG5"></span>
        <strong class="g-tot" data-field="playerAGames"></strong>
      </div>
      <div class="g-col g-row">
        <span class="g-player"><i class="dot dot-b"></i><b data-field="playerBCountry"></b> <span data-field="playerBName"></span></span>
        <span data-field="bG1"></span><span data-field="bG2"></span><span data-field="bG3"></span><span data-field="bG4"></span><span data-field="bG5"></span>
        <strong class="g-tot" data-field="playerBGames"></strong>
      </div>
    </div>
  </section>
</main>`,
    css: `:host {
  --obsidian: #0b0f17;
  --slate: #141c2b;
  --ivory: #f4f3ee;
  --color-a: #e11d48;
  --color-b: #0284c7;
  --signal: #f59e0b;
  font-family: 'WebCG Preview', sans-serif;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 100%; height: 100%; background: transparent; overflow: hidden; }
.stage {
  position: relative;
  width: 100%;
  height: 100%;
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
.bug {
  position: absolute;
  left: 4.8%;
  bottom: 6.4%;
  width: 528px;
  border-radius: 2px;
  overflow: hidden;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.48);
}
.bug-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 30px;
  padding: 0 12px;
  background: var(--obsidian);
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
}
.league {
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.1em;
  color: #e2e8f0;
  text-transform: uppercase;
}
.meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.format {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: #94a3b8;
}
.status-tag {
  padding: 2px 8px;
  background: var(--signal);
  color: #0b0f17;
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.08em;
}
.status-tag[hidden] { display: none !important; }
.row {
  display: grid;
  grid-template-columns: 7px 62px 1fr 28px 60px 72px;
  align-items: stretch;
  height: 48px;
  background: var(--ivory);
  color: #0f172a;
}
.row + .row {
  border-top: 1px solid rgba(15, 23, 42, 0.16);
}
.rail-a { background: var(--color-a); }
.rail-b { background: var(--color-b); }
.nat {
  display: flex;
  align-items: center;
  justify-content: center;
  background: #e6e4dc;
  font-size: 14px;
  font-weight: 800;
  letter-spacing: 0.08em;
  color: #334155;
}
.name {
  display: flex;
  align-items: center;
  padding: 0 14px;
  font-size: 21px;
  font-weight: 800;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.serve {
  display: flex;
  align-items: center;
  justify-content: center;
}
.serve::after {
  content: "";
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: var(--signal);
  opacity: 0;
  transform: scale(0.5);
  transition: opacity 150ms ease, transform 150ms ease;
}
.serve[data-active="true"]::after {
  opacity: 1;
  transform: scale(1);
}
.games {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--slate);
  color: #e2e8f0;
  font-size: 24px;
  font-weight: 800;
  border-left: 1px solid rgba(255, 255, 255, 0.12);
}
.points {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--obsidian);
  color: #ffffff;
  font-size: 30px;
  font-weight: 900;
  border-left: 2px solid var(--signal);
}
.row[data-serving="false"] .points {
  border-left-color: rgba(255, 255, 255, 0.14);
}
.summary-strap {
  position: absolute;
  left: 18%;
  right: 18%;
  bottom: 6.4%;
  background: rgba(11, 15, 23, 0.96);
  border-top: 4px solid var(--color-a);
  color: #f8fafc;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
}
.summary-strap[hidden] { display: none !important; }
.summary-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 22px;
  background: var(--slate);
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
}
.summary-kicker {
  padding: 3px 10px;
  background: var(--color-a);
  color: #ffffff;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.08em;
}
.summary-match {
  font-size: 18px;
  font-weight: 800;
  letter-spacing: 0.02em;
}
.summary-match em {
  font-style: normal;
  color: #94a3b8;
  margin: 0 10px;
  font-size: 14px;
}
.summary-round {
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: #94a3b8;
}
.summary-grid { display: flex; flex-direction: column; }
.g-col {
  display: grid;
  grid-template-columns: 1.9fr repeat(5, 72px) 92px;
  align-items: center;
  padding: 0 22px;
}
.g-head {
  height: 32px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: #94a3b8;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}
.g-head > span:not(:first-child) { text-align: center; }
.g-row {
  height: 46px;
  font-size: 21px;
  font-weight: 700;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.g-row > :not(:first-child) { text-align: center; }
.g-player {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 19px;
}
.g-player b { color: #94a3b8; font-size: 14px; letter-spacing: 0.06em; }
.dot { display: inline-block; width: 6px; height: 22px; }
.dot-a { background: var(--color-a); }
.dot-b { background: var(--color-b); }
.g-tot {
  color: var(--signal);
  font-weight: 900;
  font-size: 24px;
}
@media (prefers-reduced-motion: reduce) {
  * { animation: none !important; transition: none !important; }
}`,
    js: `export default (graphic) => {
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const apply = ({ data, step }) => {
    for (const { root } of graphic.targets) {
      const host = root.host;
      if (host && typeof data.colorA === 'string') host.style.setProperty('--color-a', data.colorA);
      if (host && typeof data.colorB === 'string') host.style.setProperty('--color-b', data.colorB);
      const bug = root.querySelector('[data-bug]');
      if (bug) bug.hidden = step === 'summary';
      const serve = String(data.server || 'A');
      for (const side of ['a', 'b']) {
        const active = serve.toLowerCase() === side;
        const row = root.querySelector('[data-player="' + side + '"]');
        if (row) row.dataset.serving = active ? 'true' : 'false';
        const ind = root.querySelector('[data-serve="' + side + '"]');
        if (ind) ind.dataset.active = active ? 'true' : 'false';
      }
      const tag = root.querySelector('[data-status-tag]');
      if (tag) {
        const situation = String(data.situation || 'NONE');
        tag.hidden = !data.showStatus || situation === 'NONE';
        tag.textContent = situation;
      }
    }
  };
  const wipe = async ({ data, step, signal }, leaving = false) => {
    apply({ data, step });
    if (reduced()) return;
    const jobs = [];
    for (const { root } of graphic.targets) {
      const target = root.querySelector(step === 'summary' ? '.summary-strap' : '.bug');
      if (!target) continue;
      const anim = target.animate(
        leaving
          ? [{ opacity: 1, clipPath: 'inset(0 0% 0 0)' }, { opacity: 0, clipPath: 'inset(0 100% 0 0)' }]
          : [{ opacity: 0, clipPath: 'inset(0 100% 0 0)' }, { opacity: 1, clipPath: 'inset(0 0% 0 0)' }],
        { duration: leaving ? 210 : 320, easing: leaving ? 'cubic-bezier(0.4, 0, 1, 1)' : 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
      );
      const abort = () => anim.cancel();
      signal?.addEventListener('abort', abort, { once: true });
      jobs.push(anim.finished.catch(() => {}).finally(() => signal?.removeEventListener('abort', abort)));
    }
    await Promise.all(jobs);
  };
  const cancelAll = () => {
    for (const { root } of graphic.targets) {
      for (const el of root.querySelectorAll('.bug, .summary-strap')) {
        for (const a of el.getAnimations()) a.cancel();
      }
    }
  };
  return {
    prepare: apply,
    settle(ctx) { cancelAll(); apply(ctx); },
    show: (ctx) => wipe(ctx, false),
    goto: (ctx) => wipe(ctx, false),
    update: apply,
    out: (ctx) => wipe(ctx, true),
    dispose: cancelAll,
  };
};`,
    fields: [
      field("tournament", "대회·라운드"),
      field("matchFormat", "경기 방식"),
      field("playerACountry", "선수 A 국가"),
      field("playerAName", "선수 A 이름"),
      field("colorA", "선수 A 컬러", "color"),
      field("playerAGames", "선수 A 게임", "number"),
      field("playerAPoints", "선수 A 점수", "number"),
      field("playerBCountry", "선수 B 국가"),
      field("playerBName", "선수 B 이름"),
      field("colorB", "선수 B 컬러", "color"),
      field("playerBGames", "선수 B 게임", "number"),
      field("playerBPoints", "선수 B 점수", "number"),
      field("server", "서브권", "select", ["A", "B"]),
      field("situation", "경기 상황", "select", [
        "NONE",
        "DEUCE",
        "GAME POINT",
        "MATCH POINT",
      ]),
      field("showStatus", "상황 배지 표시", "boolean"),
      field("summaryTitle", "요약 제목"),
      field("aG1", "A 1게임"),
      field("aG2", "A 2게임"),
      field("aG3", "A 3게임"),
      field("aG4", "A 4게임"),
      field("aG5", "A 5게임"),
      field("bG1", "B 1게임"),
      field("bG2", "B 2게임"),
      field("bG3", "B 3게임"),
      field("bG4", "B 4게임"),
      field("bG5", "B 5게임"),
    ],
    values: {
      tournament: "WTT CHAMPIONS · FINAL",
      matchFormat: "BO5",
      playerACountry: "KOR",
      playerAName: "SHIN YUBIN",
      colorA: "#e11d48",
      playerAGames: 2,
      playerAPoints: 10,
      playerBCountry: "JPN",
      playerBName: "HAYATA H.",
      colorB: "#0284c7",
      playerBGames: 1,
      playerBPoints: 9,
      server: "A",
      situation: "MATCH POINT",
      showStatus: true,
      summaryTitle: "GAME SUMMARY",
      aG1: "11",
      aG2: "9",
      aG3: "11",
      aG4: "10",
      aG5: "—",
      bG1: "8",
      bG2: "11",
      bG3: "7",
      bG4: "9",
      bG5: "—",
    },
    controls: [
      choice("server", "서브권"),
      choice("situation", "상황 배지"),
      toggle("showStatus", "상황 표시"),
      increment("playerAPoints", "A +1", 1, 0, 99),
      increment("playerAPoints", "A −1", -1, 0, 99),
      increment("playerBPoints", "B +1", 1, 0, 99),
      increment("playerBPoints", "B −1", -1, 0, 99),
      increment("playerAGames", "A 게임 +1", 1, 0, 7),
      increment("playerBGames", "B 게임 +1", 1, 0, 7),
      set("reset-game-points", "현재 게임 점수 초기화", {
        playerAPoints: 0,
        playerBPoints: 0,
        situation: "NONE",
      }),
    ],
    steps: [
      { id: "bug", label: "스코어버그" },
      { id: "summary", label: "게임별 요약" },
    ],
  });
}
