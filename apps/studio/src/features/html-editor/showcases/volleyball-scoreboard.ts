import {
  choice,
  field,
  increment,
  set,
  showcaseDocument,
  toggle,
} from "./shared";

/**
 * FIVB / VNL / V-League broadcast-grade Volleyball scoreboard + Step 2 set & attack summary strap.
 * Transparent 1920x1080 canvas, top-left Title-Safe bug, directional serve chevron,
 * sets won + set points hierarchy, timeout pips, and SET/MATCH POINT / VIDEO CHECK banner.
 */
export function volleyballScoreboardShowcase() {
  return showcaseDocument({
    html: `<main class="stage" aria-label="배구 중계 스코어보드">
  <section class="bug" data-bug>
    <header class="bug-head">
      <span class="league" data-field="league"></span>
      <span class="head-right">
        <span class="set-tag" data-field="currentSet"></span>
        <span class="alert-tag" data-alert-tag hidden></span>
      </span>
    </header>
    <div class="row" data-team="home">
      <span class="rail rail-home" aria-hidden="true"></span>
      <span class="code" data-field="homeCode"></span>
      <span class="to-pips" aria-label="홈 작전타임">
        <i class="pip" data-to="home-1"></i>
        <i class="pip" data-to="home-2"></i>
      </span>
      <span class="serve" data-serve="home" aria-hidden="true">◀</span>
      <span class="sets" data-field="homeSets"></span>
      <strong class="pts" data-field="homePoints"></strong>
    </div>
    <div class="row" data-team="away">
      <span class="rail rail-away" aria-hidden="true"></span>
      <span class="code" data-field="awayCode"></span>
      <span class="to-pips" aria-label="원정 작전타임">
        <i class="pip" data-to="away-1"></i>
        <i class="pip" data-to="away-2"></i>
      </span>
      <span class="serve" data-serve="away" aria-hidden="true">◀</span>
      <span class="sets" data-field="awaySets"></span>
      <strong class="pts" data-field="awayPoints"></strong>
    </div>
  </section>

  <section class="summary-strap" data-step="summary">
    <header class="sum-head">
      <span class="sum-badge" data-field="summaryTitle"></span>
      <span class="sum-match">
        <span data-field="homeName"></span>
        <em>VS</em>
        <span data-field="awayName"></span>
      </span>
      <span class="sum-league" data-field="league"></span>
    </header>
    <div class="sum-table">
      <div class="s-row s-cols">
        <span>TEAM</span><span>S1</span><span>S2</span><span>S3</span><span>S4</span><span>S5</span>
        <span class="s-div">ATK</span><span>BLK</span><span>ACE</span><span class="s-tot">SETS</span>
      </div>
      <div class="s-row">
        <span class="s-team"><i class="sw sw-home"></i><b data-field="homeCode"></b></span>
        <span data-field="hS1"></span><span data-field="hS2"></span><span data-field="hS3"></span><span data-field="hS4"></span><span data-field="hS5"></span>
        <span class="s-div" data-field="homeAttack"></span><span data-field="homeBlock"></span><span data-field="homeAce"></span>
        <strong class="s-tot" data-field="homeSets"></strong>
      </div>
      <div class="s-row">
        <span class="s-team"><i class="sw sw-away"></i><b data-field="awayCode"></b></span>
        <span data-field="aS1"></span><span data-field="aS2"></span><span data-field="aS3"></span><span data-field="aS4"></span><span data-field="aS5"></span>
        <span class="s-div" data-field="awayAttack"></span><span data-field="awayBlock"></span><span data-field="awayAce"></span>
        <strong class="s-tot" data-field="awaySets"></strong>
      </div>
    </div>
  </section>
</main>`,
    css: `:host {
  --obsidian: #0b0f17;
  --slate: #141c2b;
  --ivory: #f4f3ee;
  --home-color: #0284c7;
  --away-color: #dc2626;
  --signal: #facc15;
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
  width: 396px;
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
}
.head-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.set-tag {
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.08em;
  color: #94a3b8;
}
.alert-tag {
  padding: 2px 7px;
  background: var(--signal);
  color: #0b0f17;
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.08em;
}
.alert-tag[hidden] { display: none !important; }
.row {
  display: grid;
  grid-template-columns: 7px 1fr 44px 30px 58px 74px;
  align-items: stretch;
  height: 46px;
  background: var(--ivory);
  color: #0f172a;
}
.row + .row {
  border-top: 1px solid rgba(15, 23, 42, 0.16);
}
.rail-home { background: var(--home-color); }
.rail-away { background: var(--away-color); }
.code {
  display: flex;
  align-items: center;
  padding-left: 14px;
  font-size: 23px;
  font-weight: 900;
  letter-spacing: 0.06em;
}
.to-pips {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
}
.pip {
  width: 6px;
  height: 16px;
  background: rgba(15, 23, 42, 0.18);
  display: block;
}
.pip[data-used="true"] {
  background: #0284c7;
}
.serve {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  color: #d97706;
  opacity: 0;
  transition: opacity 140ms ease;
}
.serve[data-active="true"] {
  opacity: 1;
}
.sets {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--slate);
  color: #e2e8f0;
  font-size: 23px;
  font-weight: 800;
  border-left: 1px solid rgba(255, 255, 255, 0.12);
}
.pts {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--obsidian);
  color: #ffffff;
  font-size: 30px;
  font-weight: 900;
  border-left: 2px solid var(--signal);
}
.row[data-serving="false"] .pts {
  border-left-color: rgba(255, 255, 255, 0.14);
}

.summary-strap {
  position: absolute;
  left: 12%;
  right: 12%;
  bottom: 6.4%;
  background: rgba(11, 15, 23, 0.96);
  border-top: 4px solid var(--home-color);
  color: #f8fafc;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
}
.summary-strap[hidden] { display: none !important; }
.sum-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 22px;
  background: var(--slate);
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
}
.sum-badge {
  padding: 3px 10px;
  background: var(--home-color);
  color: #ffffff;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.08em;
}
.sum-match {
  font-size: 18px;
  font-weight: 800;
}
.sum-match em {
  font-style: normal;
  color: #94a3b8;
  margin: 0 10px;
  font-size: 14px;
}
.sum-league {
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: #94a3b8;
}
.s-row {
  display: grid;
  grid-template-columns: 156px repeat(5, 1fr) 74px 74px 74px 82px;
  align-items: center;
  height: 45px;
  padding: 0 22px;
  font-size: 20px;
  font-weight: 700;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.s-row > :not(:first-child) { text-align: center; }
.s-cols {
  height: 30px;
  font-size: 12px;
  color: #94a3b8;
  letter-spacing: 0.08em;
  border-top: 0;
}
.s-team {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 20px;
}
.sw { display: inline-block; width: 6px; height: 22px; }
.sw-home { background: var(--home-color); }
.sw-away { background: var(--away-color); }
.s-div { border-left: 1px solid rgba(255, 255, 255, 0.14); }
.s-tot {
  color: var(--signal);
  font-weight: 900;
  font-size: 24px;
  border-left: 1px solid rgba(255, 255, 255, 0.14);
}
@media (prefers-reduced-motion: reduce) {
  * { animation: none !important; transition: none !important; }
}`,
    js: `export default (graphic) => {
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const apply = ({ data }) => {
    const server = String(data.server || 'HOME').toLowerCase();
    const homeTo = Math.max(0, Math.min(2, Number(data.homeTimeouts || 0)));
    const awayTo = Math.max(0, Math.min(2, Number(data.awayTimeouts || 0)));
    for (const { root } of graphic.targets) {
      const host = root.host;
      if (host && typeof data.homeColor === 'string') host.style.setProperty('--home-color', data.homeColor);
      if (host && typeof data.awayColor === 'string') host.style.setProperty('--away-color', data.awayColor);
      for (const side of ['home', 'away']) {
        const active = server === side;
        const row = root.querySelector('[data-team="' + side + '"]');
        if (row) row.dataset.serving = active ? 'true' : 'false';
        const ind = root.querySelector('[data-serve="' + side + '"]');
        if (ind) ind.dataset.active = active ? 'true' : 'false';
      }
      for (const idx of [1, 2]) {
        const hp = root.querySelector('[data-to="home-' + idx + '"]');
        if (hp) hp.dataset.used = homeTo >= idx ? 'true' : 'false';
        const ap = root.querySelector('[data-to="away-' + idx + '"]');
        if (ap) ap.dataset.used = awayTo >= idx ? 'true' : 'false';
      }
      const tag = root.querySelector('[data-alert-tag]');
      if (tag) {
        const sit = String(data.situation || 'NONE');
        tag.hidden = !data.showSituation || sit === 'NONE';
        tag.textContent = sit;
      }
    }
  };
  const wipe = async ({ data, step, signal }, leaving = false) => {
    apply({ data });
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
      field("league", "대회 표기"),
      field("currentSet", "현재 세트", "select", [
        "SET 1",
        "SET 2",
        "SET 3",
        "SET 4",
        "SET 5",
      ]),
      field("homeCode", "홈 팀 코드"),
      field("awayCode", "원정 팀 코드"),
      field("homeName", "홈 팀 이름"),
      field("awayName", "원정 팀 이름"),
      field("homeColor", "홈 팀 컬러", "color"),
      field("awayColor", "원정 팀 컬러", "color"),
      field("homeSets", "홈 세트", "number"),
      field("awaySets", "원정 세트", "number"),
      field("homePoints", "홈 점수", "number"),
      field("awayPoints", "원정 점수", "number"),
      field("homeTimeouts", "홈 잔여 작전타임", "number"),
      field("awayTimeouts", "원정 잔여 작전타임", "number"),
      field("server", "서브권", "select", ["HOME", "AWAY"]),
      field("situation", "경기 상황", "select", [
        "NONE",
        "SET POINT",
        "MATCH POINT",
        "VIDEO CHECK",
      ]),
      field("showSituation", "상황 배지 표시", "boolean"),
      field("summaryTitle", "요약 제목"),
      field("hS1", "홈 1세트"),
      field("hS2", "홈 2세트"),
      field("hS3", "홈 3세트"),
      field("hS4", "홈 4세트"),
      field("hS5", "홈 5세트"),
      field("aS1", "원정 1세트"),
      field("aS2", "원정 2세트"),
      field("aS3", "원정 3세트"),
      field("aS4", "원정 4세트"),
      field("aS5", "원정 5세트"),
      field("homeAttack", "홈 공격 득점"),
      field("awayAttack", "원정 공격 득점"),
      field("homeBlock", "홈 블로킹"),
      field("awayBlock", "원정 블로킹"),
      field("homeAce", "홈 서브 에이스"),
      field("awayAce", "원정 서브 에이스"),
    ],
    values: {
      league: "VNL · LIVE",
      currentSet: "SET 4",
      homeCode: "KOR",
      awayCode: "POL",
      homeName: "KOREA",
      awayName: "POLAND",
      homeColor: "#0284c7",
      awayColor: "#dc2626",
      homeSets: 2,
      awaySets: 1,
      homePoints: 24,
      awayPoints: 22,
      homeTimeouts: 1,
      awayTimeouts: 2,
      server: "HOME",
      situation: "MATCH POINT",
      showSituation: true,
      summaryTitle: "SET & MATCH SUMMARY",
      hS1: "25",
      hS2: "22",
      hS3: "25",
      hS4: "24",
      hS5: "—",
      aS1: "21",
      aS2: "25",
      aS3: "19",
      aS4: "22",
      aS5: "—",
      homeAttack: "52",
      awayAttack: "47",
      homeBlock: "11",
      awayBlock: "9",
      homeAce: "6",
      awayAce: "4",
    },
    controls: [
      choice("currentSet", "세트"),
      choice("server", "서브권"),
      choice("situation", "상황 배지"),
      toggle("showSituation", "상황 표시"),
      increment("homePoints", "홈 +1", 1, 0, 99),
      increment("homePoints", "홈 −1", -1, 0, 99),
      increment("awayPoints", "원정 +1", 1, 0, 99),
      increment("awayPoints", "원정 −1", -1, 0, 99),
      increment("homeSets", "홈 세트 +1", 1, 0, 3),
      increment("awaySets", "원정 세트 +1", 1, 0, 3),
      increment("homeTimeouts", "홈 TO −1", -1, 0, 2),
      increment("awayTimeouts", "원정 TO −1", -1, 0, 2),
      set("reset-set-points", "현재 세트 점수 초기화", {
        homePoints: 0,
        awayPoints: 0,
        homeTimeouts: 2,
        awayTimeouts: 2,
        situation: "NONE",
      }),
    ],
    steps: [
      { id: "bug", label: "스코어버그" },
      { id: "summary", label: "세트별 요약" },
    ],
  });
}
