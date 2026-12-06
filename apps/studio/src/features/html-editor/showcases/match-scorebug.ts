import {
  choice,
  field,
  increment,
  set,
  showcaseDocument,
  toggle,
} from "./shared";

/**
 * FIFA / Premier League broadcast-grade compact top-left scorebug + match stats strap.
 * Transparent 1920x1080 canvas, 0-2px architectural plates, red-card pips, tabular-nums clock,
 * proportional possession bar, and directional WAAPI entrance/exit wipes.
 */
export function matchScorebugShowcase() {
  return showcaseDocument({
    html: `<main class="stage" aria-label="축구 중계 스코어버그">
  <header class="scorebug">
    <span class="comp" data-field="competition"></span>
    <div class="team team-home">
      <span class="kit kit-home" aria-hidden="true"></span>
      <span class="code" data-field="homeCode"></span>
      <span class="red-card" data-red="home" hidden aria-label="홈 퇴장"></span>
    </div>
    <div class="score-core">
      <strong data-field="homeScore"></strong>
      <span class="dash">-</span>
      <strong data-field="awayScore"></strong>
    </div>
    <div class="team team-away">
      <span class="red-card" data-red="away" hidden aria-label="원정 퇴장"></span>
      <span class="code" data-field="awayCode"></span>
      <span class="kit kit-away" aria-hidden="true"></span>
    </div>
    <div class="clock-box">
      <span class="period" data-field="period"></span>
      <span class="clock" data-clock>00:00</span>
    </div>
    <span class="stoppage" data-stoppage hidden></span>
  </header>

  <section class="stats-strap" data-step="stats">
    <div class="stats-head">
      <span class="st-team"><i class="sw sw-home"></i><b data-field="homeName"></b></span>
      <span class="stats-title" data-field="statsTitle"></span>
      <span class="st-team st-right"><b data-field="awayName"></b><i class="sw sw-away"></i></span>
    </div>
    <div class="stat-row">
      <strong data-field="homePossession"></strong>
      <div class="stat-mid">
        <span>POSSESSION</span>
        <div class="dual-bar"><i class="fill-home" data-poss-bar></i></div>
      </div>
      <strong data-field="awayPossession"></strong>
    </div>
    <div class="stat-row">
      <strong data-field="homeShots"></strong>
      <span>SHOTS ON TARGET</span>
      <strong data-field="awayShots"></strong>
    </div>
    <div class="stat-row">
      <strong data-field="homeXg"></strong>
      <span>EXPECTED GOALS (xG)</span>
      <strong data-field="awayXg"></strong>
    </div>
  </section>
</main>`,
    css: `:host {
  --obsidian: #0b0f17;
  --slate: #141c2b;
  --ivory: #f4f3ee;
  --home-kit: #c8102e;
  --away-kit: #1d4ed8;
  --gold: #eab308;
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
.scorebug {
  position: absolute;
  top: 5%;
  left: 4.8%;
  display: inline-flex;
  align-items: stretch;
  height: 56px;
  border-radius: 2px;
  overflow: hidden;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.46);
}
.comp {
  display: inline-flex;
  align-items: center;
  padding: 0 14px;
  background: var(--slate);
  color: #cbd5e1;
  font-size: 14px;
  font-weight: 800;
  letter-spacing: 0.1em;
  border-right: 1px solid rgba(255, 255, 255, 0.12);
}
.team {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 104px;
  background: var(--ivory);
  color: #0f172a;
}
.team-home { padding-right: 14px; }
.team-away { padding-left: 14px; justify-content: flex-end; }
.kit { width: 7px; height: 100%; flex-shrink: 0; }
.kit-home { background: var(--home-kit); }
.kit-away { background: var(--away-kit); }
.code {
  font-size: 24px;
  font-weight: 900;
  letter-spacing: 0.05em;
}
.red-card {
  width: 9px;
  height: 14px;
  background: #dc2626;
  border: 1px solid #7f1d1d;
  flex-shrink: 0;
}
.red-card[hidden] { display: none !important; }
.score-core {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 0 18px;
  background: var(--obsidian);
  color: #ffffff;
  font-size: 32px;
  font-weight: 900;
}
.dash { color: rgba(255, 255, 255, 0.42); font-size: 22px; }
.clock-box {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 0 16px;
  background: #182133;
  color: #ffffff;
  border-left: 1px solid rgba(255, 255, 255, 0.12);
}
.period {
  font-size: 14px;
  font-weight: 800;
  color: #94a3b8;
  letter-spacing: 0.06em;
}
.clock {
  font-size: 23px;
  font-weight: 900;
  letter-spacing: 0.02em;
}
.stoppage {
  display: inline-flex;
  align-items: center;
  padding: 0 14px;
  background: var(--gold);
  color: #0f172a;
  font-size: 20px;
  font-weight: 900;
}
.stoppage[hidden] { display: none !important; }

.stats-strap {
  position: absolute;
  left: 22%;
  right: 22%;
  bottom: 6.4%;
  background: rgba(11, 15, 23, 0.96);
  border-top: 4px solid var(--home-kit);
  color: #f8fafc;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
}
.stats-strap[hidden] { display: none !important; }
.stats-head {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  padding: 12px 24px;
  background: var(--slate);
  font-size: 19px;
  font-weight: 800;
  letter-spacing: 0.04em;
}
.st-team { display: inline-flex; align-items: center; gap: 10px; }
.st-right { justify-content: flex-end; }
.sw { display: inline-block; width: 6px; height: 22px; }
.sw-home { background: var(--home-kit); }
.sw-away { background: var(--away-kit); }
.stats-title {
  padding: 3px 12px;
  background: var(--home-kit);
  color: #ffffff;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.1em;
}
.stat-row {
  display: grid;
  grid-template-columns: 120px 1fr 120px;
  align-items: center;
  padding: 11px 24px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  font-size: 22px;
}
.stat-mid {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
.stat-row span {
  text-align: center;
  font-size: 14px;
  font-weight: 800;
  color: #94a3b8;
  letter-spacing: 0.08em;
}
.dual-bar {
  width: 240px;
  height: 5px;
  background: var(--away-kit);
  overflow: hidden;
}
.fill-home {
  display: block;
  height: 100%;
  width: 54%;
  background: var(--home-kit);
}
.stat-row strong:last-child { text-align: right; }
@media (prefers-reduced-motion: reduce) {
  * { animation: none !important; transition: none !important; }
}`,
    js: `export default (graphic) => {
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let state = {}, timer = null;
  const paint = () => {
    const elapsedMs = Number(state.elapsedMs || 0) + (state.running ? Math.max(0, graphic.now() - Number(state.startedAtMs || 0)) : 0);
    const totalSec = Math.floor(elapsedMs / 1000) + Number(state.startMinute || 0) * 60;
    const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const secs = String(totalSec % 60).padStart(2, '0');
    const clockStr = mins + ':' + secs;
    const possNum = Math.max(0, Math.min(100, parseInt(String(state.homePossession || '50'), 10) || 50));
    for (const { root } of graphic.targets) {
      const host = root.host;
      if (host && typeof state.homeColor === 'string') host.style.setProperty('--home-kit', state.homeColor);
      if (host && typeof state.awayColor === 'string') host.style.setProperty('--away-kit', state.awayColor);
      const clock = root.querySelector('[data-clock]');
      if (clock) clock.textContent = clockStr;
      const stop = root.querySelector('[data-stoppage]');
      if (stop) {
        const minsAdded = Number(state.stoppageMin || 0);
        stop.hidden = !state.showStoppage || minsAdded <= 0;
        stop.textContent = '+' + minsAdded + "'";
      }
      const hr = root.querySelector('[data-red="home"]');
      if (hr) hr.hidden = !state.homeRedCard;
      const ar = root.querySelector('[data-red="away"]');
      if (ar) ar.hidden = !state.awayRedCard;
      const pbar = root.querySelector('[data-poss-bar]');
      if (pbar) pbar.style.width = possNum + '%';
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
      const target = root.querySelector(step === 'stats' ? '.stats-strap' : '.scorebug');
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
    stopTimer();
    for (const { root } of graphic.targets) {
      for (const el of root.querySelectorAll('.scorebug, .stats-strap')) {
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
      field("competition", "대회 표기"),
      field("homeCode", "홈 팀 코드"),
      field("awayCode", "원정 팀 코드"),
      field("homeName", "홈 팀 이름"),
      field("awayName", "원정 팀 이름"),
      field("homeColor", "홈 유니폼 색", "color"),
      field("awayColor", "원정 유니폼 색", "color"),
      field("homeScore", "홈 점수", "number"),
      field("awayScore", "원정 점수", "number"),
      field("homeRedCard", "홈 퇴장 카드", "boolean"),
      field("awayRedCard", "원정 퇴장 카드", "boolean"),
      field("period", "경기 구간", "select", ["1ST", "HT", "2ND", "FT"]),
      field("startMinute", "시작 분", "number"),
      field("running", "시계 진행", "boolean"),
      field("elapsedMs", "누적 시간(ms)", "number"),
      field("startedAtMs", "시작 기준 시각(ms)", "number"),
      field("stoppageMin", "추가 시간(분)", "number"),
      field("showStoppage", "추가 시간 표시", "boolean"),
      field("statsTitle", "통계 제목"),
      field("homePossession", "홈 점유율"),
      field("awayPossession", "원정 점유율"),
      field("homeShots", "홈 유효슈팅"),
      field("awayShots", "원정 유효슈팅"),
      field("homeXg", "홈 기대득점(xG)"),
      field("awayXg", "원정 기대득점(xG)"),
    ],
    values: {
      competition: "CHAMPIONS CUP",
      homeCode: "KOR",
      awayCode: "ENG",
      homeName: "KOREA REPUBLIC",
      awayName: "ENGLAND",
      homeColor: "#c8102e",
      awayColor: "#1d4ed8",
      homeScore: 2,
      awayScore: 1,
      homeRedCard: false,
      awayRedCard: false,
      period: "2ND",
      startMinute: 67,
      running: false,
      elapsedMs: 0,
      startedAtMs: 0,
      stoppageMin: 3,
      showStoppage: false,
      statsTitle: "MATCH STATS",
      homePossession: "54%",
      awayPossession: "46%",
      homeShots: "6",
      awayShots: "4",
      homeXg: "1.84",
      awayXg: "1.12",
    },
    controls: [
      choice("period", "구간"),
      increment("homeScore", "홈 +1", 1, 0, 99),
      increment("homeScore", "홈 −1", -1, 0, 99),
      increment("awayScore", "원정 +1", 1, 0, 99),
      increment("awayScore", "원정 −1", -1, 0, 99),
      {
        id: "clock-toggle",
        label: "시계 시작/정지",
        kind: "timer",
        operation: "toggle",
        runningFieldId: "running",
        elapsedFieldId: "elapsedMs",
        startedAtFieldId: "startedAtMs",
      },
      toggle("showStoppage", "추가시간"),
      toggle("homeRedCard", "홈 퇴장"),
      toggle("awayRedCard", "원정 퇴장"),
      set("reset-scores", "점수 초기화", {
        homeScore: 0,
        awayScore: 0,
        showStoppage: false,
        homeRedCard: false,
        awayRedCard: false,
      }),
    ],
    steps: [
      { id: "bug", label: "스코어버그" },
      { id: "stats", label: "경기 통계" },
    ],
  });
}
