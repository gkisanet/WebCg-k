import {
  choice,
  field,
  increment,
  set,
  showcaseDocument,
  toggle,
} from "./shared";

/**
 * MLB / KBO broadcast-grade Baseball scorebug + Step 2 9-inning line score strap.
 * Transparent 1920x1080 canvas, sharp 0-2px obsidian/ivory plates, SVG base diamond,
 * B-S-O lights, pitch counter, and atomic count/inning resets.
 */
export function baseballScorebugShowcase() {
  return showcaseDocument({
    html: `<main class="stage" aria-label="야구 중계 스코어버그">
  <section class="bug" data-bug>
    <div class="bug-main">
      <div class="teams">
        <div class="team-row">
          <span class="rail rail-away" aria-hidden="true"></span>
          <span class="code" data-field="awayCode"></span>
          <strong class="runs" data-field="awayRuns"></strong>
        </div>
        <div class="team-row">
          <span class="rail rail-home" aria-hidden="true"></span>
          <span class="code" data-field="homeCode"></span>
          <strong class="runs" data-field="homeRuns"></strong>
        </div>
      </div>

      <div class="inning-box">
        <span class="half" data-half-arrow aria-hidden="true">▲</span>
        <strong class="inning-num" data-field="inning"></strong>
      </div>

      <div class="diamond-box" aria-label="주자 현황">
        <svg viewBox="0 0 88 64" width="88" height="64" class="diamond-svg">
          <rect class="base" data-base="second" x="35" y="6" width="18" height="18" transform="rotate(45 44 15)" />
          <rect class="base" data-base="third" x="15" y="26" width="18" height="18" transform="rotate(45 24 35)" />
          <rect class="base" data-base="first" x="55" y="26" width="18" height="18" transform="rotate(45 64 35)" />
        </svg>
      </div>

      <div class="count-box">
        <div class="bs-line">
          <span class="bs-val" data-bs-text>0-0</span>
          <span class="bs-tag">B·S</span>
        </div>
        <div class="outs-line" aria-label="아웃 카운트">
          <span class="out-dot" data-out="1"></span>
          <span class="out-dot" data-out="2"></span>
          <span class="out-label">OUT</span>
        </div>
      </div>
    </div>

    <footer class="pitch-bar" data-pitch-bar>
      <span class="pitcher" data-field="pitcher"></span>
      <span class="pitch-meta">
        <span data-field="pitchCount"></span>
        <span class="sep">·</span>
        <span class="velo" data-field="pitchVelo"></span>
      </span>
    </footer>
  </section>

  <section class="linescore" data-step="linescore">
    <div class="ls-head">
      <span class="ls-tag" data-field="league"></span>
      <span class="ls-title">INNING LINE SCORE</span>
      <span class="ls-status" data-ls-inning>TOP 7</span>
    </div>
    <div class="ls-grid">
      <div class="ls-row ls-cols">
        <span>TEAM</span><span>1</span><span>2</span><span>3</span><span>4</span><span>5</span><span>6</span><span>7</span><span>8</span><span>9</span>
        <span class="rhe">R</span><span class="rhe">H</span><span class="rhe">E</span>
      </div>
      <div class="ls-row">
        <span class="ls-team"><i class="bar bar-away"></i><b data-field="awayCode"></b></span>
        <span data-field="a1"></span><span data-field="a2"></span><span data-field="a3"></span><span data-field="a4"></span><span data-field="a5"></span><span data-field="a6"></span><span data-field="a7"></span><span data-field="a8"></span><span data-field="a9"></span>
        <strong class="rhe r-col" data-field="awayRuns"></strong><span class="rhe" data-field="awayHits"></span><span class="rhe" data-field="awayErrors"></span>
      </div>
      <div class="ls-row">
        <span class="ls-team"><i class="bar bar-home"></i><b data-field="homeCode"></b></span>
        <span data-field="h1"></span><span data-field="h2"></span><span data-field="h3"></span><span data-field="h4"></span><span data-field="h5"></span><span data-field="h6"></span><span data-field="h7"></span><span data-field="h8"></span><span data-field="h9"></span>
        <strong class="rhe r-col" data-field="homeRuns"></strong><span class="rhe" data-field="homeHits"></span><span class="rhe" data-field="homeErrors"></span>
      </div>
    </div>
  </section>
</main>`,
    css: `:host {
  --obsidian: #0b0f17;
  --slate: #141c2b;
  --ivory: #f4f3ee;
  --away-color: #1d4ed8;
  --home-color: #c8102e;
  --base-on: #facc15;
  --out-on: #ef4444;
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
  top: 5%;
  width: 472px;
  border-radius: 2px;
  overflow: hidden;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.48);
}
.bug-main {
  display: grid;
  grid-template-columns: 192px 58px 104px 118px;
  height: 84px;
  background: var(--obsidian);
  color: #f8fafc;
}
.teams {
  display: grid;
  grid-template-rows: 1fr 1fr;
}
.team-row {
  display: grid;
  grid-template-columns: 7px 1fr 56px;
  align-items: stretch;
  background: var(--ivory);
  color: #0f172a;
}
.team-row + .team-row {
  border-top: 1px solid rgba(15, 23, 42, 0.16);
}
.rail-away { background: var(--away-color); }
.rail-home { background: var(--home-color); }
.code {
  display: flex;
  align-items: center;
  padding-left: 12px;
  font-size: 22px;
  font-weight: 900;
  letter-spacing: 0.06em;
}
.runs {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--obsidian);
  color: #ffffff;
  font-size: 26px;
  font-weight: 900;
}
.inning-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  background: var(--slate);
  border-left: 1px solid rgba(255, 255, 255, 0.12);
}
.half {
  font-size: 13px;
  color: var(--base-on);
  line-height: 1;
}
.inning-num {
  font-size: 28px;
  font-weight: 900;
  line-height: 1;
}
.diamond-box {
  display: flex;
  align-items: center;
  justify-content: center;
  background: #0f1624;
  border-left: 1px solid rgba(255, 255, 255, 0.1);
}
.base {
  fill: rgba(148, 163, 184, 0.22);
  stroke: rgba(248, 250, 252, 0.48);
  stroke-width: 1.6;
  transition: fill 140ms ease;
}
.base[data-on="true"] {
  fill: var(--base-on);
  stroke: #fef08a;
}
.count-box {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 9px;
  padding: 0 14px;
  background: var(--obsidian);
  border-left: 1px solid rgba(255, 255, 255, 0.12);
}
.bs-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}
.bs-val {
  font-size: 26px;
  font-weight: 900;
  letter-spacing: 0.04em;
}
.bs-tag {
  font-size: 11px;
  font-weight: 800;
  color: #94a3b8;
  letter-spacing: 0.08em;
}
.outs-line {
  display: flex;
  align-items: center;
  gap: 7px;
}
.out-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: rgba(148, 163, 184, 0.24);
  border: 1.5px solid rgba(248, 250, 252, 0.45);
}
.out-dot[data-on="true"] {
  background: var(--out-on);
  border-color: #fca5a5;
}
.out-label {
  margin-left: auto;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.08em;
  color: #94a3b8;
}
.pitch-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 28px;
  padding: 0 12px;
  background: #141c2b;
  border-top: 1px solid rgba(255, 255, 255, 0.12);
  font-size: 13px;
  font-weight: 700;
  color: #cbd5e1;
}
.pitch-bar[hidden] { display: none !important; }
.pitch-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.sep { color: rgba(255, 255, 255, 0.35); }
.velo { color: var(--base-on); font-weight: 800; }

.linescore {
  position: absolute;
  left: 12%;
  right: 12%;
  bottom: 6.4%;
  background: rgba(11, 15, 23, 0.96);
  border-top: 4px solid var(--home-color);
  color: #f8fafc;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
}
.linescore[hidden] { display: none !important; }
.ls-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 20px;
  background: var(--slate);
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
}
.ls-tag {
  padding: 3px 10px;
  background: var(--home-color);
  color: #ffffff;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.08em;
}
.ls-title {
  font-size: 15px;
  font-weight: 800;
  letter-spacing: 0.1em;
  color: #e2e8f0;
}
.ls-status {
  font-size: 14px;
  font-weight: 800;
  color: var(--base-on);
  letter-spacing: 0.06em;
}
.ls-row {
  display: grid;
  grid-template-columns: 150px repeat(9, 1fr) 64px 56px 56px;
  align-items: center;
  height: 44px;
  padding: 0 20px;
  font-size: 20px;
  font-weight: 700;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.ls-row > :not(:first-child) { text-align: center; }
.ls-cols {
  height: 30px;
  font-size: 12px;
  color: #94a3b8;
  letter-spacing: 0.08em;
  border-top: 0;
}
.ls-team {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 20px;
}
.bar { display: inline-block; width: 6px; height: 22px; }
.bar-away { background: var(--away-color); }
.bar-home { background: var(--home-color); }
.rhe { border-left: 1px solid rgba(255, 255, 255, 0.12); }
.r-col { color: var(--base-on); font-weight: 900; font-size: 23px; }
@media (prefers-reduced-motion: reduce) {
  * { animation: none !important; transition: none !important; }
}`,
    js: `export default (graphic) => {
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const apply = ({ data, step }) => {
    const isTop = String(data.half || 'TOP') === 'TOP';
    const balls = Math.max(0, Math.min(3, Number(data.balls || 0)));
    const strikes = Math.max(0, Math.min(2, Number(data.strikes || 0)));
    const outs = Math.max(0, Math.min(2, Number(data.outs || 0)));
    for (const { root } of graphic.targets) {
      const host = root.host;
      if (host && typeof data.awayColor === 'string') host.style.setProperty('--away-color', data.awayColor);
      if (host && typeof data.homeColor === 'string') host.style.setProperty('--home-color', data.homeColor);
      const halfEl = root.querySelector('[data-half-arrow]');
      if (halfEl) halfEl.textContent = isTop ? '▲' : '▼';
      const lsInning = root.querySelector('[data-ls-inning]');
      if (lsInning) lsInning.textContent = (isTop ? 'TOP ' : 'BOT ') + String(data.inning || 1);
      const bs = root.querySelector('[data-bs-text]');
      if (bs) bs.textContent = balls + '-' + strikes;
      for (const idx of [1, 2]) {
        const dot = root.querySelector('[data-out="' + idx + '"]');
        if (dot) dot.dataset.on = outs >= idx ? 'true' : 'false';
      }
      const b1 = root.querySelector('[data-base="first"]');
      if (b1) b1.dataset.on = data.onFirst ? 'true' : 'false';
      const b2 = root.querySelector('[data-base="second"]');
      if (b2) b2.dataset.on = data.onSecond ? 'true' : 'false';
      const b3 = root.querySelector('[data-base="third"]');
      if (b3) b3.dataset.on = data.onThird ? 'true' : 'false';
      const pitchBar = root.querySelector('[data-pitch-bar]');
      if (pitchBar) pitchBar.hidden = !data.showPitchBar;
      const bug = root.querySelector('[data-bug]');
      if (bug) bug.hidden = false;
    }
  };
  const wipe = async ({ data, step, signal }, leaving = false) => {
    apply({ data, step });
    if (reduced()) return;
    const jobs = [];
    for (const { root } of graphic.targets) {
      const target = root.querySelector(step === 'linescore' ? '.linescore' : '.bug');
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
      for (const el of root.querySelectorAll('.bug, .linescore')) {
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
      field("league", "리그 표기"),
      field("awayCode", "원정 팀 코드"),
      field("homeCode", "홈 팀 코드"),
      field("awayColor", "원정 팀 컬러", "color"),
      field("homeColor", "홈 팀 컬러", "color"),
      field("awayRuns", "원정 득점", "number"),
      field("homeRuns", "홈 득점", "number"),
      field("awayHits", "원정 안타", "number"),
      field("homeHits", "홈 안타", "number"),
      field("awayErrors", "원정 실책", "number"),
      field("homeErrors", "홈 실책", "number"),
      field("inning", "이닝", "number"),
      field("half", "초/말", "select", ["TOP", "BOT"]),
      field("balls", "볼", "number"),
      field("strikes", "스트라이크", "number"),
      field("outs", "아웃", "number"),
      field("onFirst", "1루 주자", "boolean"),
      field("onSecond", "2루 주자", "boolean"),
      field("onThird", "3루 주자", "boolean"),
      field("pitcher", "투수 정보"),
      field("pitchCount", "투구 수"),
      field("pitchVelo", "구속"),
      field("showPitchBar", "투수 바 표시", "boolean"),
      field("a1", "원정 1회"),
      field("a2", "원정 2회"),
      field("a3", "원정 3회"),
      field("a4", "원정 4회"),
      field("a5", "원정 5회"),
      field("a6", "원정 6회"),
      field("a7", "원정 7회"),
      field("a8", "원정 8회"),
      field("a9", "원정 9회"),
      field("h1", "홈 1회"),
      field("h2", "홈 2회"),
      field("h3", "홈 3회"),
      field("h4", "홈 4회"),
      field("h5", "홈 5회"),
      field("h6", "홈 6회"),
      field("h7", "홈 7회"),
      field("h8", "홈 8회"),
      field("h9", "홈 9회"),
    ],
    values: {
      league: "PRO BASEBALL · LIVE",
      awayCode: "LAD",
      homeCode: "NYY",
      awayColor: "#1d4ed8",
      homeColor: "#c8102e",
      awayRuns: 4,
      homeRuns: 3,
      awayHits: 8,
      homeHits: 7,
      awayErrors: 0,
      homeErrors: 1,
      inning: 7,
      half: "BOT",
      balls: 3,
      strikes: 2,
      outs: 1,
      onFirst: true,
      onSecond: false,
      onThird: true,
      pitcher: "P: YAMAMOTO",
      pitchCount: "88 P",
      pitchVelo: "154 km/h",
      showPitchBar: true,
      a1: "0",
      a2: "2",
      a3: "0",
      a4: "1",
      a5: "0",
      a6: "1",
      a7: "0",
      a8: "—",
      a9: "—",
      h1: "1",
      h2: "0",
      h3: "0",
      h4: "0",
      h5: "2",
      h6: "0",
      h7: "0",
      h8: "—",
      h9: "—",
    },
    controls: [
      choice("half", "초/말"),
      increment("inning", "이닝 +1", 1, 1, 15),
      increment("inning", "이닝 −1", -1, 1, 15),
      increment("awayRuns", "원정 +1", 1, 0, 99),
      increment("awayRuns", "원정 −1", -1, 0, 99),
      increment("homeRuns", "홈 +1", 1, 0, 99),
      increment("homeRuns", "홈 −1", -1, 0, 99),
      toggle("onFirst", "1루"),
      toggle("onSecond", "2루"),
      toggle("onThird", "3루"),
      increment("balls", "볼 +1", 1, 0, 3),
      increment("strikes", "스트라이크 +1", 1, 0, 2),
      increment("outs", "아웃 +1", 1, 0, 2),
      toggle("showPitchBar", "투수 바"),
      set("reset-count", "볼카운트 초기화", { balls: 0, strikes: 0 }),
      set("reset-half-inning", "이닝 교대 초기화", {
        balls: 0,
        strikes: 0,
        outs: 0,
        onFirst: false,
        onSecond: false,
        onThird: false,
      }),
    ],
    steps: [
      { id: "bug", label: "스코어버그" },
      { id: "linescore", label: "이닝 라인스코어" },
    ],
  });
}
