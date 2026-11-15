import type { HtmlControl } from "../../../../../../packages/contracts/src/html-controls";
import {
  broadcastCss,
  choice,
  field,
  motionJs,
  showcaseDocument,
} from "./shared";

export function debateShowcase() {
  const clock = (
    id: string,
    label: string,
    operation: "select" | "toggle" | "reset" | "adjust",
    adjustment: Extract<
      HtmlControl,
      { kind: "timer-group" }
    >["adjustment"] = null,
  ): HtmlControl => ({
    id,
    label,
    kind: "timer-group",
    operation,
    selectionFieldId: "speaker",
    runningFieldId: "running",
    startedAtFieldId: "startedAtMs",
    channels: [
      { value: "A", elapsedFieldId: "elapsedA", durationFieldId: "durationA" },
      { value: "B", elapsedFieldId: "elapsedB", durationFieldId: "durationB" },
    ],
    adjustment,
  });
  return showcaseDocument({
    html: `<article class="broadcast debate" data-state="paused" data-speaker="A" data-view="opening">
  <section class="debate-lower-third" data-reveal>
    <header class="topic-bar"><span class="debate-scene" data-step="opening">모두 발언</span><span class="debate-scene" data-step="discussion">주제 토론</span><span class="debate-scene" data-step="summary">사용 시간</span><h2 data-field="topic"></h2><span class="clock-state">일시정지</span></header>
    <section class="candidate candidate-a" data-side="A"><div class="candidate-copy"><h1 data-field="nameA"></h1><p data-field="affiliationA"></p></div><div class="candidate-clock"><span class="label remaining-label">남은 시간</span><span class="label used-label">사용 시간</span><strong class="clock-a">02:00</strong><strong class="used-a">00:00</strong></div><div class="candidate-meter"><i></i></div></section>
    <section class="candidate candidate-b" data-side="B"><div class="candidate-copy"><h1 data-field="nameB"></h1><p data-field="affiliationB"></p></div><div class="candidate-clock"><span class="label remaining-label">남은 시간</span><span class="label used-label">사용 시간</span><strong class="clock-b">02:00</strong><strong class="used-b">00:00</strong></div><div class="candidate-meter"><i></i></div></section>
  </section>
</article>`,
    css: `${broadcastCss}
:host{background:transparent}.debate{--a:#76baff;--b:#ff9c8f;--active:var(--a);background:transparent;color:#fff}
.debate-lower-third{position:absolute;left:144px;right:144px;bottom:64px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));background:#0c182bf5;overflow:hidden;border-radius:4px}
.topic-bar{grid-column:1/-1;display:flex;align-items:center;gap:20px;padding:8px 24px;background:#060f20;min-height:44px}.debate-scene{flex:none;font-size:20px;color:#c0ccde}.topic-bar h2{flex:1;min-width:0;font-size:26px;font-weight:600;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.clock-state{display:flex;align-items:center;gap:10px;flex:none;font-size:20px;font-weight:600;color:var(--active)}.clock-state::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
.candidate{--side:var(--a);position:relative;display:flex;align-items:center;justify-content:space-between;gap:24px;min-width:0;height:104px;padding:4px 24px 8px;border-top:3px solid #667b992e;color:#c0ccde}.candidate-b{--side:var(--b);border-left:1px solid #667b9940}.candidate-copy{min-width:0}.candidate h1{font-size:40px;font-weight:700;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.candidate-copy p{margin-top:6px;font-size:20px;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#c0ccde}.candidate-clock{flex:none;text-align:right}.candidate-clock .label{display:block;font-size:18px;line-height:1;letter-spacing:0;color:#c0ccde}.candidate-clock strong{display:block;font-size:76px;font-weight:650;font-variant-numeric:tabular-nums;letter-spacing:-.035em;line-height:.95}.candidate-meter{position:absolute;bottom:0;left:24px;right:24px;height:4px;background:#8399bf2a}.candidate-meter i{display:block;background:var(--side);height:100%;width:100%;opacity:.45}.candidate.is-active{border-top-color:var(--side);background:#c6d9ff0b;color:#fff}.candidate.is-active h1{color:var(--side)}.candidate.is-active .candidate-meter i{opacity:1}
.candidate-clock .used-a,.candidate-clock .used-b,.candidate-clock .used-label{display:none}.debate[data-view="summary"] .candidate-clock .clock-a,.debate[data-view="summary"] .candidate-clock .clock-b,.debate[data-view="summary"] .remaining-label{display:none}.debate[data-view="summary"] .candidate-clock .used-a,.debate[data-view="summary"] .candidate-clock .used-b,.debate[data-view="summary"] .used-label{display:block}
.debate[data-state="warning"]{--active:#ffd074!important}.debate[data-state="expired"]{--active:#ff8f8f!important}.debate[data-state="warning"] .candidate.is-active .candidate-clock strong{color:#ffd074}.debate[data-state="expired"] .candidate.is-active .candidate-clock strong{color:#ff8f8f}
.debate.is-compact .debate-lower-third{right:auto;width:760px;grid-template-columns:minmax(0,1fr)}.debate.is-compact[data-speaker="B"] .debate-lower-third{left:auto;right:144px}.debate.is-compact .candidate:not(.is-active){display:none}.debate.is-compact .candidate{border-left:0}.debate.is-compact .debate-scene{display:none}.debate.is-compact .topic-bar h2{font-size:24px}
`,
    js: `// All elapsed state is explicit data. Every renderer uses the calibrated
// host clock; OUT stops repainting, while an unpaused clock keeps its time.
export default (graphic) => {
${motionJs}
  let data = {}, active = 'A', timer = null, visible = false, currentStep = 'opening';
  const budget = side => Math.max(0, Number(data['duration'+side]) || 0) * 1000;
  const used = side => Math.min(budget(side), Number(data['elapsed'+side]) + (data.running && active === side ? Math.max(0, graphic.now()-Number(data.startedAtMs)) : 0));
  const format = ms => { const seconds = Math.ceil(Math.max(0, ms) / 1000); return String(Math.floor(seconds/60)).padStart(2,'0') + ':' + String(seconds%60).padStart(2,'0'); };
  const stop = () => { clearInterval(timer); timer = null; };
  const paint = () => {
    const remaining = { A: Math.max(0,budget('A')-used('A')), B:Math.max(0,budget('B')-used('B')) };
    const current = remaining[active], warning = Math.max(0, Number(data.warning) || 0) * 1000;
    const state = current <= 0 ? 'expired' : !data.running ? 'paused' : current <= warning ? 'warning' : 'running';
    for (const node of all('.debate')) { node.dataset.state = state; node.dataset.speaker = active; node.dataset.view = currentStep; node.classList.toggle('is-compact',data.displayMode === '발언자만'); node.style.setProperty('--a',safeColor(data.colorA,'#76baff')); node.style.setProperty('--b',safeColor(data.colorB,'#ff8c82')); node.style.setProperty('--active',active === 'A' ? 'var(--a)' : 'var(--b)'); }
    text('.used-a', format(used('A'))); text('.used-b', format(used('B'))); text('.clock-a', format(remaining.A)); text('.clock-b', format(remaining.B));
    text('.clock-state', {expired:'시간 종료',paused:'일시정지',warning:'마감 임박',running:'발언 중'}[state]);
    for (const side of ['A','B']) for (const node of all('.candidate[data-side="'+side+'"]')) { node.classList.toggle('is-active',side === active); node.querySelector('.candidate-meter i').style.width = (budget(side) ? remaining[side]/budget(side)*100 : 0) + '%'; }
    if (current <= 0) stop();
  };
  const sync = next => {
    stop();
    data = {...next}; active = data.speaker === 'B' ? 'B' : 'A';
    if (visible && data.running === true && used(active) < budget(active)) { timer = setInterval(paint, 80); }
    paint();
  };
  return {
    prepare(context) { currentStep = context.step; sync(context.data); },
    settle(context) { stopMotion(); currentStep = context.step; visible = true; sync(context.data); },
    show(context) { stopMotion(); currentStep = context.step; visible = true; sync(context.data); return enter(context.signal); },
    update(context) { sync(context.data); },
    goto(context) { stopMotion(); currentStep = context.step; visible = true; sync(context.data); return animate('.debate-scene', [{opacity:0},{opacity:1}], 280, 0, context.signal); },
    async out({signal}) { visible = false; stop(); stopMotion(); await leave(signal); },
    dispose() { visible = false; stop(); stopMotion(); }
  };
};`,
    fields: [
      field("speaker", "발언권", "select", ["A", "B"]),
      field("displayMode", "타이머 배치", "select", ["두 사람", "발언자만"]),
      field("running", "타이머 진행", "boolean"),
      field("nameA", "발언자 A"),
      field("nameB", "발언자 B"),
      field("affiliationA", "A 소속"),
      field("affiliationB", "B 소속"),
      field("durationA", "A 배정 시간 (초)", "number"),
      field("durationB", "B 배정 시간 (초)", "number"),
      field("warning", "마감 경고 기준 (초)", "number"),
      field("elapsedA", "A 누적 시간(ms)", "number"),
      field("elapsedB", "B 누적 시간(ms)", "number"),
      field("startedAtMs", "시작 시각(ms)", "number"),
      field("topic", "토론 주제"),
      field("colorA", "A 강조색", "color"),
      field("colorB", "B 강조색", "color"),
    ],
    values: {
      speaker: "A",
      displayMode: "두 사람",
      running: false,
      nameA: "김서현",
      nameB: "박지우",
      affiliationA: "미래정책연구원",
      affiliationB: "시민경제포럼",
      durationA: 120,
      durationB: 120,
      warning: 20,
      elapsedA: 0,
      elapsedB: 0,
      startedAtMs: 0,
      topic: "다음 세대를 위한 성장, 무엇을 선택할 것인가",
      colorA: "#76baff",
      colorB: "#ff8c82",
    },
    controls: [
      clock("speaker-choice", "발언권 선택", "select"),
      choice("displayMode", "타이머 배치 선택"),
      clock("running-toggle", "타이머 진행", "toggle"),
      clock("durationA-30", "A 30초 추가", "adjust", {
        fieldId: "durationA",
        amount: 30,
        min: 0,
        max: 86400,
      }),
      clock("durationA--30", "A 30초 차감", "adjust", {
        fieldId: "durationA",
        amount: -30,
        min: 0,
        max: 86400,
      }),
      clock("durationB-30", "B 30초 추가", "adjust", {
        fieldId: "durationB",
        amount: 30,
        min: 0,
        max: 86400,
      }),
      clock("durationB--30", "B 30초 차감", "adjust", {
        fieldId: "durationB",
        amount: -30,
        min: 0,
        max: 86400,
      }),
      clock("reset-clocks", "두 사람 시간 초기화", "reset"),
    ],
    steps: [
      { id: "opening", label: "모두 발언" },
      { id: "discussion", label: "주제 토론" },
      { id: "summary", label: "사용 시간" },
    ],
  });
}
