import {
  broadcastCss,
  choice,
  field,
  motionJs,
  showcaseDocument,
  toggle,
} from "./shared";

const players = [1, 2, 4, 5, 3, 6, 8, 10, 7, 9, 11];

export function footballTacticsShowcase() {
  return showcaseDocument({
    html: `<article class="broadcast tactics">
  <div class="tactics-texture"></div><header class="topline"><div class="brand"><i class="brand-mark"></i>APEX<span>TACTICAL LAB</span></div><div class="air-tag">MATCH ANALYSIS / <span data-field="match"></span></div></header>
  <section class="tactics-copy"><div class="kicker" data-reveal>INSIDE THE GAME <span>01—11</span></div><p class="team-name" data-field="team" data-reveal></p><h1 data-reveal>THE<br><span>GAME PLAN.</span></h1><div class="formation-title" data-reveal><strong data-field="formation"></strong><span>STARTING<br>STRUCTURE</span></div><div class="tactics-scene" data-step="shape"><h2 data-reveal>공간이 전략이 되는 순간.</h2><p data-reveal>선수의 배치에서 시작해<br>경기의 다음 장면을 읽습니다.</p></div><div class="tactics-scene" data-step="movement"><h2 class="phase-title" data-reveal></h2><p class="phase-description" data-reveal></p></div><div class="tactics-scene" data-step="focus"><h2 data-reveal>THE KEY PLAYER</h2><p class="focus-name" data-reveal></p></div><div class="analysis-key" data-reveal><span><i></i>OUR SHAPE</span><span><i></i>SPACE TO ATTACK</span></div></section>
  <section class="pitch-stage" data-hero><div class="pitch-caption"><span>TACTICAL VIEW / <b class="phase-label"></b></span><span>ATTACKING DIRECTION ↑</span></div>
    <svg class="pitch" viewBox="0 0 1000 755" role="img" aria-label="11명 선수의 포메이션과 패스 동선">
      <defs><linearGradient id="turf" x1="0" y1="1" x2="1" y2="0"><stop stop-color="#153735"/><stop offset="1" stop-color="#0c272e"/></linearGradient><pattern id="grass" width="840" height="120" patternUnits="userSpaceOnUse"><rect width="840" height="60" fill="#ffffff" opacity=".022"/></pattern><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 10 5 0 10Z" fill="#d5fc6c"/></marker></defs>
      <rect class="pitch-shadow" x="54" y="55" width="900" height="710" rx="12"/><rect x="40" y="30" width="920" height="710" rx="8" fill="url(#turf)"/><rect x="80" y="55" width="840" height="660" fill="url(#grass)"/>
      <g class="field-lines" fill="none"><rect x="80" y="55" width="840" height="660"/><path d="M80 385H920"/><circle cx="500" cy="385" r="92"/><circle cx="500" cy="385" r="3" fill="currentColor"/><path d="M310 55V175H690V55 M410 55V100H590V55 M310 715V595H690V715 M410 715V670H590V715"/><path d="M433 175Q500 233 567 175 M433 595Q500 537 567 595"/><path d="M465 55V37H535V55 M465 715V733H535V715"/></g>
      <g class="zones"><path class="zone-wide" d="M90 65H270V370H90Z M730 65H910V370H730Z"/><path class="zone-central" d="M315 220H685V510H315Z"/></g>
      <g class="opponents" fill="#d0d8dd14" stroke="#d0d8dd55">${[
        [330, 140],
        [500, 140],
        [670, 140],
        [220, 290],
        [410, 290],
        [590, 290],
        [780, 290],
        [340, 420],
        [660, 420],
        [500, 520],
      ]
        .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="13"/>`)
        .join("")}</g>
      <g class="routes" fill="none" stroke="#d5fc6c" stroke-width="3" stroke-dasharray="8 10" marker-end="url(#arrow)"><path class="route-a"/><path class="route-b"/><path class="route-c"/></g>
      <g class="squad">${players.map((number, index) => `<g class="player-node" data-player="${index}"><circle class="focus-halo" r="45"/><circle class="player-disc" r="24"/><text class="player-number" text-anchor="middle" dy="8">${number}</text><rect class="nameplate" x="-65" y="34" width="130" height="28" rx="2"/><text class="player-name" text-anchor="middle" y="54"></text></g>`).join("")}</g>
      <g class="match-ball"><circle r="9" fill="#f6f8ef"/><circle r="3" fill="#0b262c"/></g>
    </svg><div class="pitch-meta"><span><b>11</b> PLAYERS / ONE IDENTITY</span><span class="formation-small" data-field="formation"></span></div>
  </section>
  <aside class="tactics-insight" data-reveal><span class="insight-index">A /</span><div><span class="label">ANALYST NOTE</span><p data-field="note"></p></div><div class="insight-coach"><span>HEAD COACH</span><b data-field="coach"></b></div></aside>
  <footer class="bottomline"><span>APEX SPORT / THE ANALYSIS DESK</span><span>POSITION · SPACE · MOVEMENT</span><span class="tactic-step">TEAM STRUCTURE</span></footer>
</article>`,
    css: `${broadcastCss}
.tactics{--accent:#d5fc6c;background:#081b23;background-image:radial-gradient(ellipse at 80% 50%,#17444840,transparent 60%)}.tactics-texture{position:absolute;inset:0;background:repeating-linear-gradient(115deg,transparent 0 139px,#b9e5d603 140px 141px);z-index:-1}.tactics .brand-mark{color:var(--accent)}.tactics .brand span{font-size:16px;letter-spacing:.19em;color:#9fbbb9;margin-left:12px}.tactics .air-tag{color:#b2c7c7}
.tactics-copy{position:absolute;left:88px;top:180px;width:610px}.tactics-copy>.kicker{color:var(--accent);display:flex;align-items:center;gap:36px;font-size:15px}.tactics-copy>.kicker span{color:#668d95;letter-spacing:.1em}.team-name{font-size:27px;letter-spacing:.12em;margin-top:22px;color:#b7cbce}.tactics-copy h1{font-size:100px;line-height:1;letter-spacing:-.065em;font-weight:900;margin-top:19px}.tactics-copy h1 span{color:var(--accent);font-size:81px}.formation-title{display:flex;align-items:center;gap:24px;margin-top:25px}.formation-title strong{font-size:91px;font-weight:300;letter-spacing:-.06em;line-height:1}.formation-title>span{font-size:14px;color:#7faaa8;line-height:1.7;letter-spacing:.17em;border-left:1px solid #71948d55;padding-left:22px}.tactics-scene{margin-top:34px;min-height:140px}.tactics-scene h2{font-size:29px;letter-spacing:-.03em;font-weight:600}.tactics-scene p{white-space:pre-line;color:#9eb8bd;font-size:23px;line-height:1.65;margin-top:13px}.analysis-key{display:flex;gap:25px;margin-top:12px;color:#91aeb2;font-size:12px;letter-spacing:.12em}.analysis-key span{display:flex;align-items:center;gap:9px}.analysis-key i{width:8px;height:8px;background:var(--accent);border-radius:50%}.analysis-key span:last-child i{background:#619b8960;border-radius:0}
.pitch-stage{position:absolute;left:733px;top:177px;width:1110px;perspective:1800px}.pitch-caption{display:flex;justify-content:space-between;padding:0 42px;color:#88aaad;font-size:13px;letter-spacing:.12em}.pitch-caption b{color:var(--accent);font-weight:500}.pitch{width:1080px;height:665px;transform:rotateX(13deg) rotateZ(-3deg);transform-origin:50% 40%;overflow:visible}.pitch-shadow{fill:#020c135c;filter:blur(12px)}.field-lines{stroke:#9ac2b54d;stroke-width:1.5;color:#9ac2b54d}.zones path{fill:var(--accent);opacity:.07;stroke:var(--accent);stroke-width:1;stroke-dasharray:6 9}.zones .zone-wide{fill:#66d6c0}.tactics:not(.has-zones) .zones,.tactics:not(.has-routes) .routes{display:none}.routes{opacity:.8}.routes path{animation:pass-flow 1.8s linear infinite}@keyframes pass-flow{to{stroke-dashoffset:-72}}.player-disc{fill:var(--accent);stroke:#efffb3;stroke-width:2}.player-number{font-size:23px;font-weight:800;fill:#102724}.player-name{font-size:16px;fill:#e7f1e6;letter-spacing:.025em}.nameplate{fill:#081a24d9}.focus-halo{fill:none;stroke:var(--accent);stroke-width:1;opacity:0}.player-node.is-focus .focus-halo{opacity:.8}.player-node.is-focus .player-disc{fill:#ffffff}.player-node.is-focus .nameplate{fill:var(--accent)}.player-node.is-focus .player-name{fill:#102724;font-weight:700}.match-ball{filter:drop-shadow(0 2px 6px #0008)}.pitch-meta{display:flex;justify-content:space-between;margin:-7px 56px 0 46px;color:#88aaa9;font-size:12px;letter-spacing:.15em}.pitch-meta b{font-size:24px;color:var(--accent);margin-right:10px}.formation-small{font-size:24px;color:#ccdfdc;font-weight:300;letter-spacing:.1em}
.tactics-insight{position:absolute;left:88px;right:88px;bottom:105px;display:flex;gap:28px;align-items:center;border-top:1px solid #9cbbb53b;padding-top:27px}.insight-index{font-size:45px;color:var(--accent);font-weight:300}.tactics-insight .label{font-size:12px;color:#799e9f}.tactics-insight p{font-size:24px;line-height:1.5;margin-top:6px}.insight-coach{margin-left:auto;text-align:right}.insight-coach span{display:block;font-size:12px;letter-spacing:.12em;color:#799e9f}.insight-coach b{display:block;font-size:23px;letter-spacing:.05em;margin-top:9px;font-weight:500}.tactics .bottomline{color:#6f989c;font-size:13px}.tactic-step{color:var(--accent)}
`,
    js: `export default (graphic) => {
${motionJs}
  const formations = {
    '4-3-3': [[500,655],[175,520],[390,555],[610,555],[825,520],[500,435],[315,345],[685,345],[180,190],[500,155],[820,190]],
    '4-2-3-1': [[500,655],[175,520],[390,555],[610,555],[825,520],[360,425],[640,425],[500,295],[190,280],[500,150],[810,280]],
    '3-4-3': [[500,655],[260,540],[500,555],[740,540],[135,355],[380,385],[620,385],[865,355],[220,185],[500,155],[780,185]]
  };
  const copy = {
    '빌드업': ['BUILD FROM THE BACK', '후방의 수적 우위로 압박을 풀고,\\n중앙과 측면을 연결합니다.'],
    '전방 압박': ['WIN IT HIGH.', '전방에서 패스 길을 잠그고,\\n높은 위치에서 공을 되찾습니다.'],
    '역습': ['BREAK THE LINES.', '탈취 직후, 가장 빠른 전진.\\n열린 공간으로 공격을 가속합니다.']
  };
  const sync = ({data, step}, instant = false) => {
    const base = formations[data.formation] || formations['4-3-3'];
    const phase = data.phase in copy ? data.phase : '빌드업';
    const names = String(data.lineup || '').split('\\n');
    const positions = base.map(([x,y], index) => [x, index === 0 ? y : Math.max(105, y + (phase === '전방 압박' ? -65 : phase === '역습' && index > 6 ? -35 : 0))]);
    for (const node of all('.tactics')) { node.style.setProperty('--accent', safeColor(data.accent, '#d5fc6c')); node.classList.toggle('has-zones', data.zones === true); node.classList.toggle('has-routes', data.routes === true && step !== 'shape'); }
    for (const node of all('.player-node')) {
      const index = Number(node.dataset.player), [x,y] = positions[index];
      const before = node.style.transform, after = 'translate(' + x + 'px,' + y + 'px)';
      node.style.transform = after;
      node.querySelector('.player-name').textContent = (names[index] || 'PLAYER ' + (index + 1)).slice(0, 14);
      node.classList.toggle('is-focus', Number(node.querySelector('.player-number').textContent) === Number(data.focusNumber));
      if (!instant && !reduced() && before && before !== after) { const animation = node.animate([{transform: before},{transform:after}], {duration:800,easing:'cubic-bezier(.22,1,.36,1)'}); motion.add(animation); animation.finished.catch(() => {}).finally(() => motion.delete(animation)); }
    }
    const point = index => positions[index].join(' ');
    for (const root of roots) {
      for (const [selector, a, b] of [['.route-a',5,7],['.route-b',7,8],['.route-c',8,9]]) root.querySelector(selector).setAttribute('d','M'+point(a)+' Q'+(positions[b][0]+60)+' '+(positions[a][1]-60)+' '+point(b));
      root.querySelector('.match-ball').style.transform = 'translate('+(positions[5][0]+36)+'px,'+(positions[5][1]-12)+'px)';
    }
    text('.phase-label', phase); text('.phase-title', copy[phase][0]); text('.phase-description', copy[phase][1]);
    const focused = all('.player-node.is-focus')[0];
    text('.focus-name', focused ? '#' + data.focusNumber + ' / ' + focused.querySelector('.player-name').textContent : '선수를 선택하세요');
    text('.tactic-step', {shape:'TEAM STRUCTURE',movement:'PATTERNS OF PLAY',focus:'PLAYER FOCUS'}[step] || 'TACTICAL LAB');
  };
  return {
    prepare(context) { sync(context, true); },
    settle(context) { stopMotion(); sync(context, true); },
    show(context) { stopMotion(); sync(context, true); return enter(context.signal); },
    update(context) { sync(context); },
    goto(context) { stopMotion(); sync(context); return animate('.tactics-scene [data-reveal]', [{opacity:0,transform:'translateX(-22px)'},{opacity:1,transform:'translateX(0)'}], 480, 50, context.signal); },
    out({signal}) { stopMotion(); return leave(signal); },
    dispose() { stopMotion(); }
  };
};`,
    fields: [
      field("team", "팀 이름"),
      field("match", "경기"),
      field("coach", "감독"),
      field("formation", "포메이션", "select", ["4-3-3", "4-2-3-1", "3-4-3"]),
      field("phase", "전술 패턴", "select", ["빌드업", "전방 압박", "역습"]),
      field("zones", "공간 분석", "boolean"),
      field("routes", "패스 동선", "boolean"),
      field("focusNumber", "주목 선수 등번호", "number"),
      field("note", "분석 코멘트", "multiline"),
      field("lineup", "선발 명단 (위치 순서로 11줄)", "multiline"),
      field("accent", "팀 강조색", "color"),
    ],
    values: {
      team: "SEOUL APEX FC",
      match: "APEX v UNITED",
      coach: "ALEX MORGAN",
      formation: "4-3-3",
      phase: "빌드업",
      zones: true,
      routes: true,
      focusNumber: 9,
      note: "폭을 넓히고, 하프 스페이스를 공략한다.",
      lineup:
        "J. HAN\nS. KIM\nM. PARK\nJ. CHOI\nT. KANG\nH. JUNG\nS. YOON\nJ. LEE\nH. SEO\nD. LEE\nW. OH",
      accent: "#d5fc6c",
    },
    controls: [
      choice("formation", "포메이션 선택"),
      choice("phase", "전술 패턴 선택"),
      toggle("zones", "공간 분석"),
      toggle("routes", "패스 동선"),
    ],
    steps: [
      { id: "shape", label: "선발 포메이션" },
      { id: "movement", label: "전술과 동선" },
      { id: "focus", label: "키 플레이어" },
    ],
  });
}
