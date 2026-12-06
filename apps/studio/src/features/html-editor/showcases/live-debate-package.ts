import { choice, field, showcaseDocument, toggle } from "./shared";

/**
 * BBC/CNN-inspired 4-step live debate broadcast graphics package.
 * Pure transparent 1920x1080 canvas with sharp 0px matte Rec. 709 plates,
 * tabular-nums metrics, 90% Title-Safe framing, and clip-path WAAPI transitions.
 */
export function liveDebatePackageShowcase() {
  return showcaseDocument({
    html: `<main class="stage" aria-label="라이브 대담 방송 자막 패키지">
  <header class="bug-tl" data-bug="live">
    <span class="bug-live" data-field="liveTag"></span>
    <span class="bug-loc" data-field="location"></span>
  </header>
  <aside class="bug-tr" data-bug="network">
    <span data-field="networkBug"></span>
  </aside>

  <!-- Step 1: Speaker Name Strap (Aston) + Topic Bar -->
  <section class="step-layer" data-step="aston">
    <div class="lower-third">
      <div class="aston">
        <h1 class="aston-name" data-field="speakerName"></h1>
        <p class="aston-role" data-field="speakerRole"></p>
      </div>
      <div class="topic-bar">
        <span class="topic-kicker" data-field="topicKicker"></span>
        <span class="topic-headline" data-field="topicHeadline"></span>
        <span class="topic-time" data-field="clockText"></span>
      </div>
    </div>
  </section>

  <!-- Step 2: Over-The-Shoulder (OTS) Context & Data Comparison -->
  <section class="step-layer" data-step="ots">
    <aside class="ots-card" aria-label="배경 데이터 카드">
      <div class="ots-head">
        <span class="ots-kicker" data-field="otsKicker"></span>
        <span class="ots-tag" data-field="otsTag"></span>
      </div>
      <h2 class="ots-title" data-field="otsTitle"></h2>
      <div class="ots-bars">
        <div class="ots-row">
          <div class="ots-row-meta">
            <span data-field="metricALabel"></span>
            <strong data-field="metricAValue"></strong>
          </div>
          <div class="ots-track"><span class="ots-fill ots-fill-a"></span></div>
        </div>
        <div class="ots-row">
          <div class="ots-row-meta">
            <span data-field="metricBLabel"></span>
            <strong class="ots-em" data-field="metricBValue"></strong>
          </div>
          <div class="ots-track"><span class="ots-fill ots-fill-b"></span></div>
        </div>
      </div>
      <p class="ots-notes" data-field="otsNotes"></p>
      <p class="ots-source" data-field="otsSource"></p>
    </aside>
    <div class="lower-third">
      <div class="topic-bar">
        <span class="topic-kicker" data-field="otsBarKicker"></span>
        <span class="topic-headline" data-field="otsBarHeadline"></span>
        <span class="topic-time" data-field="clockText"></span>
      </div>
    </div>
  </section>

  <!-- Step 3: Two-Shot Pull-Quote Graphic -->
  <section class="step-layer" data-step="quote">
    <div class="two-locators">
      <span class="mini-id" data-field="locatorLeft"></span>
      <span class="mini-id" data-field="locatorRight"></span>
    </div>
    <div class="lower-third">
      <blockquote class="quote-plate">
        <p class="quote-text" data-field="quoteText"></p>
        <footer class="quote-attr" data-field="quoteAttr"></footer>
      </blockquote>
    </div>
  </section>

  <!-- Step 4: Live Viewer Q&A Strap -->
  <section class="step-layer" data-step="qa">
    <div class="two-locators">
      <span class="mini-id" data-field="locatorLeft"></span>
      <span class="mini-id" data-field="locatorRight"></span>
    </div>
    <div class="lower-third">
      <div class="qa-plate">
        <span class="qa-badge" data-field="qaBadge"></span>
        <div class="qa-body">
          <p class="qa-question" data-field="qaQuestion"></p>
          <span class="qa-from" data-field="qaFrom"></span>
        </div>
      </div>
    </div>
  </section>
</main>`,
    css: `:host {
  --crimson: #b80000;
  --obsidian: rgba(11, 14, 20, 0.96);
  --charcoal: rgba(18, 22, 30, 0.94);
  --paper: #f4f3ee;
  --ink: #111316;
  --gold: #d4a73d;
  --rule: rgba(255, 255, 255, 0.14);
  font-family: 'WebCG Preview', sans-serif;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 100%; height: 100%; background: transparent; overflow: hidden; }
.stage {
  position: relative;
  width: 100%;
  height: 100%;
  font-variant-numeric: tabular-nums;
}
.stage[data-palette="cobalt"] { --crimson: #1d4ed8; }
.stage[data-palette="amber"] { --crimson: #b45309; }

.bug-tl {
  position: absolute;
  top: 5.2%;
  left: 4.8%;
  display: inline-flex;
  align-items: stretch;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.36);
}
.bug-tl[hidden], .bug-tr[hidden] { display: none !important; }
.bug-live {
  background: var(--crimson);
  color: #ffffff;
  font-size: 20px;
  font-weight: 800;
  letter-spacing: 0.1em;
  padding: 9px 18px;
}
.bug-loc {
  background: var(--paper);
  color: var(--ink);
  font-size: 19px;
  font-weight: 800;
  letter-spacing: 0.06em;
  padding: 9px 20px;
}
.bug-tr {
  position: absolute;
  top: 5.2%;
  right: 4.8%;
  background: var(--obsidian);
  border-top: 3px solid var(--crimson);
  color: #f8fafc;
  font-size: 18px;
  font-weight: 800;
  letter-spacing: 0.12em;
  padding: 9px 20px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.36);
}

.step-layer { position: absolute; inset: 0; pointer-events: none; }
.step-layer[hidden] { display: none !important; }

.lower-third {
  position: absolute;
  left: 4.8%;
  right: 4.8%;
  bottom: 5.8%;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}
.aston {
  background: var(--obsidian);
  border-left: 8px solid var(--crimson);
  padding: 16px 34px 18px 26px;
  min-width: 640px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
}
.aston-name {
  color: #ffffff;
  font-size: 46px;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.12;
}
.aston-role {
  margin-top: 6px;
  color: #e2e8f0;
  font-size: 24px;
  font-weight: 500;
  line-height: 1.25;
}
.topic-bar {
  width: 100%;
  display: flex;
  align-items: stretch;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
}
.topic-kicker {
  background: var(--crimson);
  color: #ffffff;
  font-size: 21px;
  font-weight: 800;
  letter-spacing: 0.08em;
  padding: 14px 24px;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
}
.topic-headline {
  flex: 1;
  background: var(--paper);
  color: var(--ink);
  font-size: 25px;
  font-weight: 700;
  padding: 14px 26px;
  display: inline-flex;
  align-items: center;
}
.topic-time {
  background: var(--obsidian);
  color: #f8fafc;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 0.05em;
  padding: 14px 22px;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  border-left: 1px solid var(--rule);
}

.ots-card {
  position: absolute;
  top: 14.5%;
  right: 4.8%;
  width: 37%;
  background: var(--obsidian);
  border-top: 6px solid var(--crimson);
  color: #f8fafc;
  padding: 26px 28px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.48);
}
.ots-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--rule);
}
.ots-kicker {
  font-size: 17px;
  font-weight: 800;
  letter-spacing: 0.1em;
  color: #cbd5e1;
}
.ots-tag {
  background: var(--crimson);
  color: #ffffff;
  font-size: 16px;
  font-weight: 800;
  letter-spacing: 0.08em;
  padding: 5px 12px;
}
.ots-title {
  font-size: 32px;
  font-weight: 800;
  line-height: 1.2;
  color: #ffffff;
}
.ots-bars {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.ots-row { display: flex; flex-direction: column; gap: 7px; }
.ots-row-meta {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 20px;
  color: #e2e8f0;
}
.ots-row-meta strong { font-size: 22px; font-weight: 800; color: #ffffff; }
.ots-row-meta strong.ots-em { color: #fca5a5; }
.ots-track {
  width: 100%;
  height: 14px;
  background: rgba(255, 255, 255, 0.12);
  overflow: hidden;
}
.ots-fill { display: block; height: 100%; transform-origin: left center; }
.ots-fill-a { width: 44%; background: #64748b; }
.ots-fill-b { width: 100%; background: var(--crimson); }
.ots-notes {
  font-size: 19px;
  line-height: 1.48;
  color: #e2e8f0;
  white-space: pre-line;
  padding-top: 10px;
  border-top: 1px solid var(--rule);
}
.ots-source {
  font-size: 16px;
  color: #94a3b8;
  letter-spacing: 0.02em;
}

.two-locators {
  position: absolute;
  left: 4.8%;
  right: 4.8%;
  bottom: 24.5%;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.mini-id {
  background: var(--obsidian);
  border-left: 5px solid var(--crimson);
  color: #f8fafc;
  font-size: 19px;
  font-weight: 800;
  letter-spacing: 0.06em;
  padding: 8px 18px;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.36);
}
.quote-plate {
  width: 100%;
  background: var(--paper);
  border-left: 10px solid var(--crimson);
  color: var(--ink);
  padding: 22px 34px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
}
.quote-text {
  font-size: 36px;
  font-weight: 800;
  line-height: 1.24;
  letter-spacing: -0.015em;
}
.quote-attr {
  margin-top: 10px;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: #475569;
}

.qa-plate {
  width: 100%;
  display: flex;
  align-items: stretch;
  background: var(--obsidian);
  border-top: 4px solid var(--gold);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.44);
}
.qa-badge {
  background: var(--crimson);
  color: #ffffff;
  font-size: 22px;
  font-weight: 800;
  letter-spacing: 0.09em;
  padding: 22px 30px;
  display: inline-flex;
  align-items: center;
  white-space: nowrap;
}
.qa-body {
  flex: 1;
  padding: 18px 30px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8px;
}
.qa-question {
  color: #ffffff;
  font-size: 31px;
  font-weight: 700;
  line-height: 1.26;
}
.qa-from {
  color: var(--gold);
  font-size: 19px;
  font-weight: 700;
  letter-spacing: 0.06em;
}
@media (prefers-reduced-motion: reduce) {
  * { animation: none !important; transition: none !important; }
}`,
    js: `export default (graphic) => {
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const applyState = ({ data }) => {
    for (const { root } of graphic.targets) {
      const stage = root.querySelector('.stage');
      if (stage) stage.dataset.palette = String(data.palette || 'crimson');
      const liveBug = root.querySelector('[data-bug="live"]');
      if (liveBug) liveBug.hidden = data.showLiveBug === false;
      const netBug = root.querySelector('[data-bug="network"]');
      if (netBug) netBug.hidden = data.showNetworkBug === false;
      const pctA = Math.max(5, Math.min(100, Number(data.metricAPercent) || 44));
      const pctB = Math.max(5, Math.min(100, Number(data.metricBPercent) || 100));
      const fillA = root.querySelector('.ots-fill-a');
      const fillB = root.querySelector('.ots-fill-b');
      if (fillA) fillA.style.width = pctA + '%';
      if (fillB) fillB.style.width = pctB + '%';
    }
  };
  const wipe = async ({ data, step, signal }, leaving = false) => {
    applyState({ data });
    if (reduced()) return;
    const jobs = [];
    for (const { root } of graphic.targets) {
      const active = root.querySelector('[data-step="' + step + '"]') || root.querySelector('.stage');
      if (!active) continue;
      const targets = active.querySelectorAll('.aston, .topic-bar, .ots-card, .quote-plate, .qa-plate');
      for (const el of targets) {
        const anim = el.animate(
          leaving
            ? [{ opacity: 1, clipPath: 'inset(0 0% 0 0)' }, { opacity: 0, clipPath: 'inset(0 0 0 100%)' }]
            : [{ opacity: 0, clipPath: 'inset(0 100% 0 0)' }, { opacity: 1, clipPath: 'inset(0 0% 0 0)' }],
          { duration: leaving ? 220 : 340, easing: leaving ? 'cubic-bezier(0.4, 0, 1, 1)' : 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
        );
        const onAbort = () => anim.cancel();
        signal?.addEventListener('abort', onAbort, { once: true });
        jobs.push(anim.finished.catch(() => {}).finally(() => signal?.removeEventListener('abort', onAbort)));
      }
    }
    await Promise.all(jobs);
  };
  const cancelAll = () => {
    for (const { root } of graphic.targets) {
      for (const el of root.querySelectorAll('.aston, .topic-bar, .ots-card, .quote-plate, .qa-plate')) {
        for (const a of el.getAnimations()) a.cancel();
      }
    }
  };
  return {
    prepare: applyState,
    settle(ctx) { cancelAll(); applyState(ctx); },
    show: (ctx) => wipe(ctx, false),
    goto: (ctx) => wipe(ctx, false),
    update: applyState,
    out: (ctx) => wipe(ctx, true),
    dispose: cancelAll,
  };
};`,
    fields: [
      field("liveTag", "라이브 배지"),
      field("location", "현장 위치"),
      field("networkBug", "채널 버그"),
      field("speakerName", "출연자 이름"),
      field("speakerRole", "출연자 직함"),
      field("topicKicker", "주제 키커"),
      field("topicHeadline", "주제 헤드라인"),
      field("clockText", "방송 시각"),
      field("otsKicker", "OTS 상단 라벨"),
      field("otsTag", "OTS 태그"),
      field("otsTitle", "OTS 제목"),
      field("metricALabel", "지표 A 라벨"),
      field("metricAValue", "지표 A 값"),
      field("metricAPercent", "지표 A 막대(%)", "number"),
      field("metricBLabel", "지표 B 라벨"),
      field("metricBValue", "지표 B 값"),
      field("metricBPercent", "지표 B 막대(%)", "number"),
      field("otsNotes", "OTS 요약", "multiline"),
      field("otsSource", "OTS 출처"),
      field("otsBarKicker", "OTS 하단 키커"),
      field("otsBarHeadline", "OTS 하단 헤드라인"),
      field("locatorLeft", "좌측 출연자 표기"),
      field("locatorRight", "우측 출연자 표기"),
      field("quoteText", "핵심 인용구"),
      field("quoteAttr", "인용 출처"),
      field("qaBadge", "Q&A 배지"),
      field("qaQuestion", "시청자 질문"),
      field("qaFrom", "질문자 소속"),
      field("palette", "시그널 컬러", "select", ["crimson", "cobalt", "amber"]),
      field("showLiveBug", "좌상단 LIVE 버그", "boolean"),
      field("showNetworkBug", "우상단 채널 버그", "boolean"),
    ],
    values: {
      liveTag: "LIVE",
      location: "LONDON · STUDIO A",
      networkBug: "GLOBAL FORUM",
      speakerName: "Dr. Elena Vance",
      speakerRole: "Chief Energy Economist, Oxford Institute",
      topicKicker: "SPECIAL DEBATE",
      topicHeadline:
        "Can National Power Grids Keep Up With 2030 AI Data Centers?",
      clockText: "19:04 GMT",
      otsKicker: "BACKGROUND · CONTEXT",
      otsTag: "IEA FORECAST",
      otsTitle: "Global Data Center Power Demand",
      metricALabel: "2024 Actual",
      metricAValue: "415 TWh",
      metricAPercent: 44,
      metricBLabel: "2030 Projected",
      metricBValue: "945 TWh (+128%)",
      metricBPercent: 100,
      otsNotes:
        "• Roughly equivalent to Japan's annual electricity consumption\n• Grid interconnection queues average 4–6 years in EU/US",
      otsSource: "Source: International Energy Agency (IEA)",
      otsBarKicker: "AI & POWER GRIDS",
      otsBarHeadline:
        "Power infrastructure investment lags behind hyperscale AI cluster buildouts",
      locatorLeft: "DR. ELENA VANCE · OXFORD",
      locatorRight: "MARCUS CHEN · NORTHGRID",
      quoteText:
        "“Grid transmission—not power generation—is the real 2027 bottleneck.”",
      quoteAttr: "DR. ELENA VANCE · CHIEF ENERGY ECONOMIST, OXFORD INSTITUTE",
      qaBadge: "VIEWER Q&A",
      qaQuestion:
        "“Will household tariffs end up subsidizing hyperscale AI campuses?”",
      qaFrom: "ASKED BY M. ALVAREZ · BERLIN, GERMANY",
      palette: "crimson",
      showLiveBug: true,
      showNetworkBug: true,
    },
    controls: [
      choice("palette", "시그널 색"),
      toggle("showLiveBug", "LIVE 버그"),
      toggle("showNetworkBug", "채널 버그"),
    ],
    steps: [
      { id: "aston", label: "01 출연자 애스턴" },
      { id: "ots", label: "02 OTS 데이터" },
      { id: "quote", label: "03 핵심 인용" },
      { id: "qa", label: "04 시청자 Q&A" },
    ],
  });
}
