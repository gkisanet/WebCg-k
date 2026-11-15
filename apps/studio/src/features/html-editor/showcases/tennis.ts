import {
  broadcastCss,
  choice,
  field,
  increment,
  motionJs,
  set,
  showcaseDocument,
  toggle,
} from "./shared";

export function tennisShowcase() {
  return showcaseDocument({
    html: `<article class="broadcast tennis" data-view="score">
  <section class="match-panel" data-reveal>
    <header class="match-heading"><div><i class="tennis-mark"></i><span data-field="competition"></span></div><span data-field="venue"></span></header>
    <section class="scoreboard-scene" data-step="score"><div class="score-table"><div class="score-columns"><span data-field="currentSet"></span><span>S1</span><span>S2</span><span>G</span><span>PTS</span></div>
      <div class="score-row" data-side="A"><div class="player-identity"><span class="serve-dot"></span><div><h2 data-field="playerA"></h2><span><b data-field="countryA"></b><i>·</i><span data-field="seedA"></span> SEED</span></div></div><strong class="past-set" data-field="set1A"></strong><strong class="past-set" data-field="set2A"></strong><strong class="games" data-field="gamesA"></strong><strong class="point" data-field="pointA"></strong></div>
      <div class="score-row" data-side="B"><div class="player-identity"><span class="serve-dot"></span><div><h2 data-field="playerB"></h2><span><b data-field="countryB"></b><i>·</i><span data-field="seedB"></span> SEED</span></div></div><strong class="past-set" data-field="set1B"></strong><strong class="past-set" data-field="set2B"></strong><strong class="games" data-field="gamesB"></strong><strong class="point" data-field="pointB"></strong></div>
    </div><div class="score-context"><span class="pressure-label"></span><span class="serve-caption"></span></div></section>
    <section class="match-stats" data-step="stats"><div class="stats-header"><span data-field="playerA"></span><span>MATCH INSIGHTS</span><span data-field="playerB"></span></div><div class="stat-line"><strong data-field="acesA"></strong><span>ACES</span><strong data-field="acesB"></strong></div><div class="stat-bars"><i class="aces-a"></i><i class="aces-b"></i></div><div class="stat-line"><strong><b data-field="firstServeA"></b><small>%</small></strong><span>1ST SERVE IN</span><strong><b data-field="firstServeB"></b><small>%</small></strong></div><div class="stat-bars"><i class="serve-a"></i><i class="serve-b"></i></div></section>
    <section class="match-result" data-step="result"><div><span class="kicker result-heading">MATCH IN PROGRESS</span><h2 class="winner-name"></h2><p class="result-caption"></p></div><div class="result-scores"><span data-field="set1A"></span><span data-field="set2A"></span><span data-field="gamesA"></span><i>—</i><span data-field="set1B"></span><span data-field="set2B"></span><span data-field="gamesB"></span></div></section>
    <footer class="match-footer"><span data-field="round"></span><span data-field="elapsed"></span></footer>
    <p class="tennis-caption" data-field="caption"></p>
  </section>
</article>`,
    css: `${broadcastCss}
:host{background:transparent}.tennis{--accent:#d6ee80;--green:#103b32;background:transparent;color:#f4f5e8}
.match-panel{position:absolute;left:96px;bottom:64px;width:620px;border-left:4px solid var(--accent);border-radius:3px;background:#0c2e26f5;box-shadow:0 5px 18px #0004;overflow:hidden}
.match-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:27px;padding:7px 15px;background:#08251ef2;font-size:10px;letter-spacing:.12em;color:#b8cfba}.match-heading>div{display:flex;align-items:center;gap:9px;min-width:0}.match-heading span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.match-heading>span{flex:none;font-size:9px}.tennis-mark{display:block;width:7px;height:7px;border-radius:50%;background:var(--accent);flex:none}
.score-table{padding:0 13px}.score-columns,.score-row{display:grid;grid-template-columns:minmax(0,1fr) 34px 34px 46px 64px;align-items:center;gap:5px}.score-columns{height:20px;color:#a9c5b4;font-size:10px;letter-spacing:.1em;text-align:center}.score-columns>span:first-child{text-align:left}.score-columns>span:last-child{color:var(--accent)}.score-row{min-height:47px;border-top:1px solid #d5e7be20}.player-identity{display:flex;align-items:center;gap:11px;min-width:0}.player-identity>div{min-width:0}.player-identity h2{font-size:23px;line-height:1.12;letter-spacing:-.025em;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.player-identity>div>span{display:block;font-size:9px;letter-spacing:.12em;color:#b0cab9;margin-top:4px}.player-identity b{font-weight:500}.player-identity i{font-style:normal;margin:0 7px}.serve-dot{width:7px;height:7px;border:1px solid #abc29a;border-radius:50%;flex:none;opacity:.25}.score-row.serving .serve-dot{background:var(--accent);border-color:var(--accent);opacity:1}.score-row>strong{text-align:center;font-size:24px;font-weight:400}.score-row .past-set{color:#acc7b5;font-size:21px}.score-row .games{font-size:27px;font-weight:600}.score-row .point{display:grid;place-items:center;align-self:stretch;background:#071c1966;color:var(--accent);font-size:31px;font-weight:700;margin:4px 0}.score-row.scored .point{box-shadow:inset 0 0 0 1px #d6ee8060}
.score-context{display:flex;align-items:center;justify-content:space-between;gap:18px;padding:6px 15px;background:#28543eee;font-size:9px;letter-spacing:.1em}.pressure-label{color:var(--accent);font-weight:700;flex:none}.serve-caption{max-width:65%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:#c6d8c6}.match-footer{display:flex;justify-content:space-between;gap:20px;padding:6px 15px;font-size:8px;letter-spacing:.08em;color:#a0baa9;background:#08251ed9}.match-footer>span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.tennis-caption{font-size:11px;line-height:1.35;padding:6px 15px;color:#c8d9c2;background:#103a2df2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tennis[data-view="stats"] .match-panel,.tennis[data-view="result"] .match-panel{width:800px}.match-stats{padding:12px 18px 15px}.stats-header{display:flex;justify-content:space-between;gap:16px;font-size:13px;color:#d3e1d3}.stats-header>span:nth-child(2){font-size:9px;letter-spacing:.14em;color:var(--accent)}.stat-line{display:flex;align-items:center;justify-content:space-between;margin-top:9px}.stat-line strong{font-size:30px;min-width:100px;font-weight:500;line-height:1.1}.stat-line strong:last-child{text-align:right}.stat-line b{font-weight:500}.stat-line small{font-size:14px}.stat-line>span{font-size:10px;letter-spacing:.12em;color:#adc9b6}.stat-bars{display:grid;grid-template-columns:1fr 1fr;gap:18px;height:3px;margin-top:4px}.stat-bars i{display:block;height:100%;max-width:100%;background:var(--accent)}.stat-bars i:last-child{background:#8bb6ad;margin-left:auto}
.match-result{min-height:126px;padding:20px;display:flex;align-items:center;justify-content:space-between;gap:24px}.result-heading{font-size:10px;color:var(--accent);letter-spacing:.16em}.winner-name{font-size:30px;font-weight:700;letter-spacing:-.025em;line-height:1.2;margin-top:9px}.result-caption{font-size:11px;color:#adc9b6;margin-top:7px}.result-scores{display:flex;align-items:center;gap:11px;font-size:19px;flex:none}.result-scores i{font-style:normal;color:#88ac97}
`,
    js: `// Point/game/set inputs are explicit operator values, so a reload, CUT or
// independent renderer always reproduces the same scoreboard.
export default (graphic) => {
${motionJs}
  let previous = {};
  const sync = ({data, step}) => {
    for (const node of all('.tennis')) { node.style.setProperty('--accent', safeColor(data.accent, '#d6ee80')); node.dataset.view = step; }
    for (const node of all('.tennis-caption')) node.hidden = data.showCaption !== true;
    for (const side of ['A','B']) for (const row of all('.score-row[data-side="'+side+'"]')) {
      row.classList.toggle('serving', data.server === side);
      row.classList.toggle('scored', data.emphasis === side);
      if (data.situation === '타이브레이크') row.querySelector('.point').textContent = String(Math.max(0,Math.min(999,Number(data['tie'+side]) || 0)));
      if (previous['point'+side] !== undefined && (previous['point'+side] !== data['point'+side] || previous['tie'+side] !== data['tie'+side]) && !reduced()) {
        const animation = row.querySelector('.point').animate([{opacity:.25,transform:'translateY(12px)'},{opacity:1,transform:'translateY(0)'}],{duration:360,easing:'ease-out'}); motion.add(animation); animation.finished.catch(()=>{}).finally(()=>motion.delete(animation));
      }
    }
    text('.pressure-label', {'일반':'THE FINAL SET','브레이크 포인트':'BREAK POINT','세트 포인트':'SET POINT','매치 포인트':'MATCH POINT','타이브레이크':'TIE-BREAK'}[data.situation] || 'MATCH CENTRE');
    text('.serve-caption', (data.server === 'B' ? data.playerB : data.playerA) + ' / SERVING');
    const hasWinner = data.winner === 'A' || data.winner === 'B';
    text('.result-heading', hasWinner ? 'GAME. SET. MATCH.' : 'MATCH IN PROGRESS');
    text('.winner-name', hasWinner ? data['player'+data.winner] : 'TO BE CONTINUED.');
    text('.result-caption', hasWinner ? 'THE CHAMPION / 우승' : '경기 종료 후 승자를 선택하세요');
    for (const [selector,value] of [['.aces-a',Number(data.acesA)/(Math.max(1,Number(data.acesA)+Number(data.acesB)))*100],['.aces-b',Number(data.acesB)/(Math.max(1,Number(data.acesA)+Number(data.acesB)))*100],['.serve-a',Number(data.firstServeA)],['.serve-b',Number(data.firstServeB)]]) for (const bar of all(selector)) bar.style.width = Math.max(0,Math.min(100,value))+'%';
    previous = {...data};
  };
  return {
    prepare: sync,
    settle(context) { stopMotion(); previous={}; sync(context); },
    show(context) { stopMotion(); previous={}; sync(context); return enter(context.signal); },
    update: sync,
    goto(context) { stopMotion(); sync(context); return animate('.match-panel', [{opacity:.2,transform:'translateY(20px)'},{opacity:1,transform:'translateY(0)'}], 500, 0, context.signal); },
    out({signal}) { stopMotion(); return leave(signal); },
    dispose() { stopMotion(); }
  };
};`,
    fields: [
      field("competition", "대회 이름"),
      field("venue", "코트"),
      field("round", "라운드"),
      field("playerA", "선수 A"),
      field("playerB", "선수 B"),
      field("countryA", "A 국가"),
      field("countryB", "B 국가"),
      field("seedA", "A 시드", "number"),
      field("seedB", "B 시드", "number"),
      field("server", "서브권", "select", ["A", "B"]),
      field("situation", "경기 상황", "select", [
        "일반",
        "브레이크 포인트",
        "세트 포인트",
        "매치 포인트",
        "타이브레이크",
      ]),
      field("currentSet", "진행 세트", "select", [
        "1ST SET",
        "2ND SET",
        "FINAL SET",
      ]),
      field("pointA", "A 포인트", "select", ["0", "15", "30", "40", "AD"]),
      field("pointB", "B 포인트", "select", ["0", "15", "30", "40", "AD"]),
      field("tieA", "A 타이브레이크", "number"),
      field("tieB", "B 타이브레이크", "number"),
      field("gamesA", "A 게임", "number"),
      field("gamesB", "B 게임", "number"),
      field("set1A", "A 1세트 게임", "number"),
      field("set1B", "B 1세트 게임", "number"),
      field("set2A", "A 2세트 게임", "number"),
      field("set2B", "B 2세트 게임", "number"),
      field("emphasis", "점수 강조", "select", ["A", "B", "없음"]),
      field("winner", "승자", "select", ["미정", "A", "B"]),
      field("acesA", "A 에이스", "number"),
      field("acesB", "B 에이스", "number"),
      field("firstServeA", "A 첫 서브 성공률 (%)", "number"),
      field("firstServeB", "B 첫 서브 성공률 (%)", "number"),
      field("elapsed", "경기 경과 시간"),
      field("caption", "해설 문구"),
      field("accent", "점수 강조색", "color"),
      field("showCaption", "해설 문구 표시", "boolean"),
    ],
    values: {
      competition: "THE APEX CHAMPIONSHIPS",
      venue: "CENTRE COURT",
      round: "GENTLEMEN’S SINGLES / FINAL",
      playerA: "DOYUN LEE",
      playerB: "MATEO SOLER",
      countryA: "KOR",
      countryB: "ESP",
      seedA: 12,
      seedB: 3,
      server: "A",
      situation: "매치 포인트",
      currentSet: "FINAL SET",
      pointA: "40",
      pointB: "30",
      tieA: 6,
      tieB: 5,
      gamesA: 5,
      gamesB: 4,
      set1A: 6,
      set1B: 4,
      set2A: 3,
      set2B: 6,
      emphasis: "A",
      winner: "미정",
      acesA: 12,
      acesB: 8,
      firstServeA: 74,
      firstServeB: 67,
      elapsed: "MATCH TIME 02:18:46",
      caption: "남자 단식 결승 · 파이널 세트",
      accent: "#d6ee80",
      showCaption: false,
    },
    controls: [
      choice("server", "서브권 선택"),
      choice("situation", "경기 상황 선택"),
      choice("pointA", "A 포인트 선택"),
      choice("pointB", "B 포인트 선택"),
      increment("gamesA", "A 게임 +1", 1, 0, 99),
      increment("gamesA", "A 게임 −1", -1, 0, 99),
      increment("gamesB", "B 게임 +1", 1, 0, 99),
      increment("gamesB", "B 게임 −1", -1, 0, 99),
      increment("tieA", "A 타이브레이크 +1", 1, 0, 999),
      increment("tieA", "A 타이브레이크 −1", -1, 0, 999),
      increment("tieB", "B 타이브레이크 +1", 1, 0, 999),
      increment("tieB", "B 타이브레이크 −1", -1, 0, 999),
      choice("currentSet", "진행 세트 선택"),
      choice("emphasis", "점수 강조 선택"),
      choice("winner", "승자 선택"),
      toggle("showCaption", "해설 문구 표시"),
      set("reset-points", "포인트 초기화", {
        pointA: "0",
        pointB: "0",
        tieA: 0,
        tieB: 0,
        situation: "일반",
        emphasis: "없음",
      }),
    ],
    steps: [
      { id: "score", label: "라이브 스코어" },
      { id: "stats", label: "매치 인사이트" },
      { id: "result", label: "경기 결과" },
    ],
  });
}
