// Keep the portable portrait compact: AI chat and code editing include complete
// defaults and preview data. The context-budget regression covers both paths.
import portrait from "./assets/football-player.webp?inline";
import {
  broadcastCss,
  choice,
  field,
  increment,
  motionJs,
  showcaseDocument,
  toggle,
} from "./shared";

export function footballPlayerShowcase() {
  return showcaseDocument({
    html: `<article class="broadcast player" data-scene="intro">
  <div class="player-grid"></div><div class="orb"></div><div class="speed-lines"></div>
  <header class="topline"><div class="brand"><i class="brand-mark"></i>APEX<span>FOOTBALL</span></div><div class="air-tag">PLAYER SPOTLIGHT / <span data-field="season"></span></div></header>
  <div class="ghost-number" data-field="number"></div>
  <div class="portrait-wrap" data-hero><img class="portrait" data-field="portrait" alt="가상 축구 선수 이도윤의 소개 사진"><div class="portrait-fade"></div></div>
  <div class="side-caption">THE GAME. REDEFINED.</div>
  <section class="player-copy">
    <div class="player-eyebrow" data-reveal><span class="country-tag" data-field="country"></span><span class="kicker" data-field="position"></span><span class="captain">CAPTAIN</span></div>
    <p class="given-name" data-field="givenName" data-reveal></p><h1 class="surname" data-field="surname" data-reveal></h1>
    <div class="identity" data-reveal><span class="jersey">#<b data-field="number"></b></span><div><h2 data-field="name"></h2><p data-field="club"></p></div><span class="identity-rule"></span></div>
    <section class="player-scene intro-scene" data-step="intro"><div class="spotlight-line" data-reveal><span>THE NEXT CHAPTER</span><span>01 / 03</span></div><p class="statement" data-field="headline" data-reveal></p><div class="position-line" data-reveal><i></i><span>PACE. PRECISION. PRESENCE.</span></div></section>
    <section class="player-scene profile-scene" data-step="profile"><div class="spotlight-line" data-reveal><span>PLAYER PROFILE</span><span>02 / 03</span></div><div class="profile-grid" data-reveal><div><span>HEIGHT</span><strong><b data-field="height"></b><small>CM</small></strong></div><div><span>AGE</span><strong><b data-field="age"></b><small>YRS</small></strong></div><div><span>PREFERRED FOOT</span><strong class="foot" data-field="foot"></strong></div></div><p class="profile-note" data-field="headline" data-reveal></p></section>
    <section class="player-scene season-scene" data-step="season"><div class="spotlight-line" data-reveal><span>SEASON IN NUMBERS</span><span>03 / 03</span></div><div class="stats" data-reveal><div><strong data-field="goals"></strong><span>GOALS / 득점</span></div><div><strong data-field="assists"></strong><span>ASSISTS / 도움</span></div><div><strong><b data-field="speed"></b><small>KM/H</small></strong><span>TOP SPEED / 최고 속도</span></div></div><div class="speed-meter" data-reveal><i></i></div></section>
  </section>
  <div class="player-stamp"><span data-field="number"></span><small>ONE TO WATCH</small></div>
  <footer class="bottomline"><span>APEX SPORT / ORIGINAL SERIES</span><span class="scene-name">PLAYER INTRODUCTION</span><span>SEOUL · KOREA REPUBLIC</span></footer>
</article>`,
    css: `${broadcastCss}
.player{--accent:#c6ff39;background:#080f17;background-image:radial-gradient(ellipse at 24% 65%,#173c3e 0,transparent 52%),linear-gradient(115deg,transparent 40%,#13222180 40%,#0b151f 74%)}
.player-grid{position:absolute;inset:0;background-image:linear-gradient(#b8e9ca0a 1px,transparent 1px),linear-gradient(90deg,#b8e9ca0a 1px,transparent 1px);background-size:86px 86px;mask-image:linear-gradient(90deg,#000,transparent 72%)}
.orb{position:absolute;left:-170px;top:160px;width:1080px;height:1080px;border:1px solid #c6ff3933;border-radius:50%;box-shadow:0 0 0 85px #c6ff3905,0 0 0 170px #c6ff3904;transform:scaleY(.84)}
.brand span{color:#90a1a8;font-size:17px;font-weight:400;margin-left:7px}.brand-mark,.player .air-tag{color:var(--accent)}
.ghost-number{position:absolute;left:38px;top:35px;font-size:890px;line-height:1.2;font-weight:900;letter-spacing:-.13em;color:transparent;-webkit-text-stroke:2px #ddf6e323;transform:skew(-8deg);z-index:-1}
.speed-lines{position:absolute;left:580px;top:130px;width:170px;height:950px;transform:skew(-18deg);background:linear-gradient(90deg,var(--accent) 0 5px,transparent 5px 18px,#c6ff3922 18px 50px,transparent 50px 65px,#c6ff390c 65px 100%);opacity:.45}
.portrait-wrap{position:absolute;left:10px;bottom:0;width:900px;height:1000px}.portrait{position:absolute;height:1080px;width:720px;object-fit:contain;left:95px;bottom:-130px;filter:contrast(1.08) saturate(.8)}.portrait-fade{position:absolute;inset:0;background:linear-gradient(0deg,#080f17 0,transparent 28%)}
.side-caption{position:absolute;left:60px;top:480px;writing-mode:vertical-rl;transform:rotate(180deg);font-size:16px;letter-spacing:.3em;color:#93aaac}
.player-copy{position:absolute;left:920px;right:100px;top:210px}.player-eyebrow{display:flex;align-items:center;gap:23px;color:var(--accent);height:40px}.country-tag{background:var(--accent);color:#101915;padding:8px 12px;font-size:18px;font-weight:900;letter-spacing:.14em}.captain{border:1px solid #d6f9a750;padding:6px 10px;font-size:14px;letter-spacing:.12em}.player:not(.is-captain) .captain{display:none}
.given-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:75px;font-weight:300;letter-spacing:-.055em;line-height:1.18;margin-top:28px}.surname{font-size:170px;font-weight:900;letter-spacing:-.065em;line-height:.99;color:var(--accent);max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.identity{display:flex;align-items:center;gap:25px;margin-top:30px}.jersey{font-size:39px;color:var(--accent)}.jersey b{font-size:53px}.identity h2{font-size:33px;line-height:1.3;letter-spacing:.12em}.identity p{font-size:19px;letter-spacing:.14em;color:#a2b4ba;margin-top:7px}.identity-rule{height:64px;width:1px;background:#dce9e93b;margin-left:auto}
.player-scene{margin-top:44px}.spotlight-line{display:flex;align-items:center;justify-content:space-between;border-top:1px solid #d7efde45;padding-top:20px;color:#a2b4ba;font-size:15px;letter-spacing:.17em}.spotlight-line span:last-child{color:var(--accent)}.statement{font-size:34px;font-weight:600;letter-spacing:-.03em;line-height:1.55;margin-top:24px;max-width:760px;white-space:pre-line}.position-line{display:flex;gap:13px;align-items:center;margin-top:27px;font-size:15px;letter-spacing:.14em;color:#94aeb4}.position-line i{display:block;width:27px;height:2px;background:var(--accent)}
.profile-grid{display:grid;grid-template-columns:1fr 1fr 1.2fr;margin-top:28px;gap:20px}.profile-grid>div>span{font-size:15px;letter-spacing:.16em;color:#a2b4ba}.profile-grid strong{display:block;font-size:60px;font-weight:500;margin-top:8px}.profile-grid small,.stats small{font-size:18px;margin-left:8px;color:var(--accent)}.profile-grid .foot{font-size:36px;padding-top:20px}.profile-note{font-size:24px;margin-top:20px;color:#a2b4ba;line-height:1.5}
.stats{display:grid;grid-template-columns:1fr 1fr 1.4fr;gap:25px;margin-top:18px}.stats strong{display:block;font-size:84px;letter-spacing:-.07em;line-height:1.35}.stats span{display:block;font-size:14px;letter-spacing:.08em;color:#a2b4ba}.stats b{font-weight:700}.stats small{font-size:15px;letter-spacing:0}.speed-meter{height:4px;background:#ffffff18;margin-top:30px}.speed-meter i{display:block;height:100%;width:var(--speed,85%);background:var(--accent)}
.player-stamp{position:absolute;left:690px;bottom:170px;width:150px;height:150px;border:1px solid #e5ffb357;background:#142a27ac;transform:rotate(-8deg);display:grid;align-content:center;justify-items:center}.player-stamp>span{font-size:70px;color:var(--accent);font-weight:900;line-height:1.1}.player-stamp small{font-size:11px;letter-spacing:.12em}.player .bottomline{color:#809a9f}.scene-name{color:var(--accent)}
`,
    js: `// A self-contained broadcast example. Inputs are the only control surface.
export default (graphic) => {
${motionJs}
  const sync = ({data, step}) => {
    for (const node of all('.player')) {
      node.style.setProperty('--accent', safeColor(data.accent, '#c6ff39'));
      node.style.setProperty('--speed', Math.max(0, Math.min(100, Number(data.speed) / 42 * 100)) + '%');
      node.classList.toggle('is-captain', data.captain === true);
      node.dataset.scene = step;
    }
    for (const portrait of all('.portrait')) portrait.alt = String(data.name || '선수') + ' 소개 사진';
    text('.scene-name', {intro:'PLAYER INTRODUCTION',profile:'PLAYER PROFILE',season:'SEASON IN NUMBERS'}[step] || 'PLAYER SPOTLIGHT');
  };
  return {
    prepare: sync,
    settle(context) { stopMotion(); sync(context); },
    show(context) { stopMotion(); sync(context); return enter(context.signal); },
    update(context) { sync(context); },
    goto(context) { stopMotion(); sync(context); return animate('.player-scene [data-reveal]', [{opacity:0,transform:'translateY(25px)'},{opacity:1,transform:'translateY(0)'}], 520, 60, context.signal); },
    out({signal}) { stopMotion(); return leave(signal); },
    dispose() { stopMotion(); }
  };
};`,
    fields: [
      field("name", "선수 이름"),
      field("givenName", "영문 이름"),
      field("surname", "영문 성"),
      field("club", "소속 팀"),
      field("country", "국가 코드"),
      field("number", "등번호", "number"),
      field("position", "포지션", "select", [
        "FORWARD",
        "MIDFIELDER",
        "DEFENDER",
        "GOALKEEPER",
      ]),
      field("captain", "주장 표시", "boolean"),
      field("headline", "선수 소개", "multiline"),
      field("season", "시즌"),
      field("height", "신장 (cm)", "number"),
      field("age", "나이", "number"),
      field("foot", "주발", "select", ["RIGHT", "LEFT", "BOTH"]),
      field("goals", "시즌 득점", "number"),
      field("assists", "시즌 도움", "number"),
      field("speed", "최고 속도 (km/h)", "number"),
      field("accent", "강조색", "color"),
      field("portrait", "선수 사진", "image"),
    ],
    values: {
      name: "이도윤",
      givenName: "DOYUN",
      surname: "LEE",
      club: "SEOUL APEX FC",
      country: "KOR",
      number: 9,
      position: "FORWARD",
      captain: true,
      headline: "순간을 지배하는 속도.\n경기의 흐름을 바꾸는 한 선수.",
      season: "2026 / 27",
      height: 187,
      age: 25,
      foot: "RIGHT",
      goals: 24,
      assists: 11,
      speed: 35.8,
      accent: "#c6ff39",
      portrait,
    },
    controls: [
      choice("position", "포지션 선택"),
      toggle("captain", "주장 표시"),
      choice("foot", "주발 선택"),
      increment("goals", "득점 +1", 1),
      increment("goals", "득점 −1", -1),
      increment("assists", "도움 +1", 1),
      increment("assists", "도움 −1", -1),
    ],
    steps: [
      { id: "intro", label: "히어로 소개" },
      { id: "profile", label: "선수 프로필" },
      { id: "season", label: "시즌 기록" },
    ],
  });
}
