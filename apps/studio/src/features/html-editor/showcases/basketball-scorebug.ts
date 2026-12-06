import {
  choice,
  field,
  increment,
  set,
  showcaseDocument,
  toggle,
} from "./shared";

/**
 * NBA / FIBA broadcast-grade Basketball lower-right scorebar + Step 2 team box stats strap.
 * Transparent 1920x1080 canvas, 0-2px architectural plates, quarter clock (timer), 24s shot clock,
 * team BONUS tags, and 1/2/3-point basketball operator steppers.
 */
export function basketballScorebugShowcase() {
  return showcaseDocument({
    html: `<main class="stage" aria-label="농구 중계 스코어보드">
  <section class="scorebar" data-bug>
    <div class="team-block team-away">
      <span class="kit kit-away" aria-hidden="true"></span>
      <div class="team-meta">
        <span class="code" data-field="awayCode"></span>
        <span class="sub-line">
          <span class="record" data-field="awayRecord"></span>
          <span class="bonus" data-bonus="away" hidden>BONUS</span>
        </span>
      </div>
      <strong class="pts" data-field="awayScore"></strong>
    </div>

    <div class="team-block team-home">
      <span class="kit kit-home" aria-hidden="true"></span>
      <div class="team-meta">
        <span class="code" data-field="homeCode"></span>
        <span class="sub-line">
          <span class="record" data-field="homeRecord"></span>
          <span class="bonus" data-bonus="home" hidden>BONUS</span>
        </span>
      </div>
      <strong class="pts" data-field="homeScore"></strong>
    </div>

    <div class="clock-cluster">
      <span class="quarter" data-field="quarter"></span>
      <span class="game-clock" data-game-clock>04:18</span>
      <span class="shot-clock" data-shot-clock>14</span>
    </div>
  </section>

  <section class="stats-strap" data-step="stats">
    <header class="stats-head">
      <span class="st-team"><i class="sw sw-away"></i><b data-field="awayName"></b></span>
      <span class="st-badge" data-field="statsTitle"></span>
      <span class="st-team st-right"><b data-field="homeName"></b><i class="sw sw-home"></i></span>
    </header>
    <div class="st-rows">
      <div class="st-row"><strong data-field="awayFg"></strong><span>FIELD GOALS</span><strong data-field="homeFg"></strong></div>
      <div class="st-row"><strong data-field="awayThree"></strong><span>3-POINTERS</span><strong data-field="homeThree"></strong></div>
      <div class="st-row"><strong data-field="awayReb"></strong><span>REBOUNDS</span><strong data-field="homeReb"></strong></div>
      <div class="st-row"><strong data-field="awayAst"></strong><span>ASSISTS</span><strong data-field="homeAst"></strong></div>
    </div>
  </section>
</main>`,
    css: `:host {
  --obsidian: #0b0f17;
  --slate: #141c2b;
  --ivory: #f4f3ee;
  --away-color: #16a34a;
  --home-color: #d97706;
  --shot-warn: #dc2626;
  --bonus-gold: #f59e0b;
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
.scorebar {
  position: absolute;
  right: 4.8%;
  bottom: 6%;
  display: inline-flex;
  align-items: stretch;
  height: 66px;
  border-radius: 2px;
  overflow: hidden;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
}
.team-block {
  display: grid;
  grid-template-columns: 8px 136px 76px;
  align-items: stretch;
  background: var(--ivory);
  color: #0f172a;
}
.team-block + .team-block {
  border-left: 2px solid var(--obsidian);
}
.kit-away { background: var(--away-color); }
.kit-home { background: var(--home-color); }
.team-meta {
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 0 12px;
  gap: 2px;
}
.code {
  font-size: 24px;
  font-weight: 900;
  letter-spacing: 0.04em;
  line-height: 1.05;
}
.sub-line {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 700;
  color: #475569;
}
.bonus {
  padding: 1px 5px;
  background: var(--bonus-gold);
  color: #0b0f17;
  font-size: 10px;
  font-weight: 900;
  letter-spacing: 0.06em;
}
.bonus[hidden] { display: none !important; }
.pts {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--obsidian);
  color: #ffffff;
  font-size: 32px;
  font-weight: 900;
}
.clock-cluster {
  display: inline-flex;
  align-items: stretch;
  background: var(--slate);
  color: #ffffff;
  border-left: 2px solid var(--obsidian);
}
.quarter {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 14px;
  font-size: 19px;
  font-weight: 900;
  color: #facc15;
  letter-spacing: 0.05em;
  border-right: 1px solid rgba(255, 255, 255, 0.12);
}
.game-clock {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 108px;
  padding: 0 14px;
  font-size: 27px;
  font-weight: 900;
  letter-spacing: 0.02em;
}
.shot-clock {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 60px;
  padding: 0 12px;
  background: #1f293d;
  color: #f8fafc;
  font-size: 27px;
  font-weight: 900;
  border-left: 1px solid rgba(255, 255, 255, 0.14);
}
.shot-clock[data-warn="true"] {
  background: var(--shot-warn);
  color: #ffffff;
}

.stats-strap {
  position: absolute;
  left: 20%;
  right: 20%;
  bottom: 14.5%;
  background: rgba(11, 15, 23, 0.96);
  border-top: 4px solid var(--home-color);
  color: #f8fafc;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
}
.stats-strap[hidden] { display: none !important; }
.stats-head {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  padding: 11px 22px;
  background: var(--slate);
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
}
.st-team {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 19px;
  letter-spacing: 0.04em;
}
.st-right { justify-content: flex-end; }
.sw { display: inline-block; width: 6px; height: 22px; }
.sw-away { background: var(--away-color); }
.sw-home { background: var(--home-color); }
.st-badge {
  padding: 3px 12px;
  background: var(--home-color);
  color: #0b0f17;
  font-size: 13px;
  font-weight: 900;
  letter-spacing: 0.1em;
}
.st-row {
  display: grid;
  grid-template-columns: 180px 1fr 180px;
  align-items: center;
  padding: 10px 24px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 21px;
}
.st-row span {
  text-align: center;
  font-size: 14px;
  font-weight: 800;
  color: #94a3b8;
  letter-spacing: 0.1em;
}
.st-row strong:last-child { text-align: right; }
@media (prefers-reduced-motion: reduce) {
  * { animation: none !important; transition: none !important; }
}`,
    js: `export default (graphic) => {
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let state = {}, timer = null;
  const paint = () => {
    const startSec = Math.max(0, Number(state.quarterStartSec || 0));
    const elapsedMs = Number(state.elapsedMs || 0) + (state.running ? Math.max(0, graphic.now() - Number(state.startedAtMs || 0)) : 0);
    const remSec = Math.max(0, startSec - Math.floor(elapsedMs / 1000));
    const mins = String(Math.floor(remSec / 60)).padStart(2, '0');
    const secs = String(remSec % 60).padStart(2, '0');
    const clockStr = mins + ':' + secs;
    const shotVal = Math.max(0, Math.min(24, Number(state.shotClock || 0)));
    for (const { root } of graphic.targets) {
      const host = root.host;
      if (host && typeof state.awayColor === 'string') host.style.setProperty('--away-color', state.awayColor);
      if (host && typeof state.homeColor === 'string') host.style.setProperty('--home-color', state.homeColor);
      const gc = root.querySelector('[data-game-clock]');
      if (gc) gc.textContent = clockStr;
      const sc = root.querySelector('[data-shot-clock]');
      if (sc) {
        sc.textContent = String(shotVal).padStart(2, '0');
        sc.dataset.warn = shotVal <= 5 ? 'true' : 'false';
      }
      const ba = root.querySelector('[data-bonus="away"]');
      if (ba) ba.hidden = !state.awayBonus;
      const bh = root.querySelector('[data-bonus="home"]');
      if (bh) bh.hidden = !state.homeBonus;
    }
  };
  const stopTimer = () => { clearInterval(timer); timer = null; };
  const syncTimer = () => {
    if (state.running && !timer) timer = setInterval(paint, 200);
    if (!state.running && timer) stopTimer();
  };
  const wipe = async ({ data, step, signal }, leaving = false) => {
    state = data;
    paint();
    syncTimer();
    if (reduced()) return;
    const jobs = [];
    for (const { root } of graphic.targets) {
      const target = root.querySelector(step === 'stats' ? '.stats-strap' : '.scorebar');
      if (!target) continue;
      const anim = target.animate(
        leaving
          ? [{ opacity: 1, clipPath: 'inset(0 0% 0 0)' }, { opacity: 0, clipPath: 'inset(0 0 0 100%)' }]
          : [{ opacity: 0, clipPath: 'inset(0 0 0 100%)' }, { opacity: 1, clipPath: 'inset(0 0% 0 0)' }],
        { duration: leaving ? 210 : 320, easing: leaving ? 'cubic-bezier(0.4, 0, 1, 1)' : 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
      );
      const abort = () => anim.cancel();
      signal?.addEventListener('abort', abort, { once: true });
      jobs.push(anim.finished.catch(() => {}).finally(() => signal?.removeEventListener('abort', abort)));
    }
    await Promise.all(jobs);
  };
  const cancelAll = () => {
    stopTimer();
    for (const { root } of graphic.targets) {
      for (const el of root.querySelectorAll('.scorebar, .stats-strap')) {
        for (const a of el.getAnimations()) a.cancel();
      }
    }
  };
  return {
    prepare({ data }) { state = data; paint(); },
    settle({ data }) { cancelAll(); state = data; paint(); syncTimer(); },
    show: (ctx) => wipe(ctx, false),
    goto: (ctx) => wipe(ctx, false),
    update({ data }) { state = data; paint(); syncTimer(); },
    out: (ctx) => { stopTimer(); return wipe(ctx, true); },
    dispose: cancelAll,
  };
};`,
    fields: [
      field("awayCode", "원정 팀 코드"),
      field("homeCode", "홈 팀 코드"),
      field("awayName", "원정 팀 이름"),
      field("homeName", "홈 팀 이름"),
      field("awayRecord", "원정 전적·파울"),
      field("homeRecord", "홈 전적·파울"),
      field("awayColor", "원정 팀 컬러", "color"),
      field("homeColor", "홈 팀 컬러", "color"),
      field("awayScore", "원정 점수", "number"),
      field("homeScore", "홈 점수", "number"),
      field("awayBonus", "원정 BONUS", "boolean"),
      field("homeBonus", "홈 BONUS", "boolean"),
      field("quarter", "쿼터", "select", ["Q1", "Q2", "Q3", "Q4", "OT"]),
      field("quarterStartSec", "쿼터 잔여 초", "number"),
      field("shotClock", "샷클락(초)", "number"),
      field("running", "시계 진행", "boolean"),
      field("elapsedMs", "누적 경과(ms)", "number"),
      field("startedAtMs", "시작 기준(ms)", "number"),
      field("statsTitle", "통계 제목"),
      field("awayFg", "원정 야투율"),
      field("homeFg", "홈 야투율"),
      field("awayThree", "원정 3점슛"),
      field("homeThree", "홈 3점슛"),
      field("awayReb", "원정 리바운드"),
      field("homeReb", "홈 리바운드"),
      field("awayAst", "원정 어시스트"),
      field("homeAst", "홈 어시스트"),
    ],
    values: {
      awayCode: "BOS",
      homeCode: "LAL",
      awayName: "BOSTON CELTICS",
      homeName: "LOS ANGELES LAKERS",
      awayRecord: "FOULS 4",
      homeRecord: "FOULS 5",
      awayColor: "#16a34a",
      homeColor: "#d97706",
      awayScore: 98,
      homeScore: 101,
      awayBonus: false,
      homeBonus: true,
      quarter: "Q4",
      quarterStartSec: 258,
      shotClock: 14,
      running: false,
      elapsedMs: 0,
      startedAtMs: 0,
      statsTitle: "TEAM BOX STATS",
      awayFg: "48.2% (39/81)",
      homeFg: "51.9% (41/79)",
      awayThree: "14 / 36",
      homeThree: "12 / 29",
      awayReb: "41",
      homeReb: "45",
      awayAst: "24",
      homeAst: "27",
    },
    controls: [
      choice("quarter", "쿼터"),
      increment("awayScore", "원정 +1", 1, 0, 299),
      increment("awayScore", "원정 +2", 2, 0, 299),
      increment("awayScore", "원정 +3", 3, 0, 299),
      increment("awayScore", "원정 −1", -1, 0, 299),
      increment("homeScore", "홈 +1", 1, 0, 299),
      increment("homeScore", "홈 +2", 2, 0, 299),
      increment("homeScore", "홈 +3", 3, 0, 299),
      increment("homeScore", "홈 −1", -1, 0, 299),
      {
        id: "game-clock-toggle",
        label: "경기 시계 시작/정지",
        kind: "timer",
        operation: "toggle",
        runningFieldId: "running",
        elapsedFieldId: "elapsedMs",
        startedAtFieldId: "startedAtMs",
      },
      set("shot-24", "샷클락 24초", { shotClock: 24 }),
      set("shot-14", "샷클락 14초", { shotClock: 14 }),
      increment("shotClock", "샷클락 −1", -1, 0, 24),
      toggle("awayBonus", "원정 BONUS"),
      toggle("homeBonus", "홈 BONUS"),
    ],
    steps: [
      { id: "bug", label: "스코어바" },
      { id: "stats", label: "팀 기록 비교" },
    ],
  });
}
