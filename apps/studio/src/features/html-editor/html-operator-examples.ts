import {
  createHtmlDocument,
  type HtmlDocument,
  type HtmlLayout,
  htmlLayout,
} from "./html-graphic-document";

export function htmlPhotoExample(
  layout: HtmlLayout = htmlLayout(),
): HtmlDocument {
  return {
    ...createHtmlDocument(layout),
    fields: [
      { id: "picture", key: "picture", label: "방송 사진", type: "image" },
      { id: "title", key: "title", label: "제목", type: "text" },
      { id: "caption", key: "caption", label: "설명", type: "text" },
      { id: "credit", key: "credit", label: "사진 출처", type: "text" },
      {
        id: "fit",
        key: "fit",
        label: "사진 맞춤",
        type: "select",
        options: ["원본 전체", "화면 채우기"],
      },
      {
        id: "focusX",
        key: "focusX",
        label: "가로 중심(%)",
        type: "number",
        limits: { min: 0, max: 100 },
      },
      {
        id: "focusY",
        key: "focusY",
        label: "세로 중심(%)",
        type: "number",
        limits: { min: 0, max: 100 },
      },
      {
        id: "showCaption",
        key: "showCaption",
        label: "설명 표시",
        type: "boolean",
      },
    ],
    values: {
      picture: "",
      title: "사진과 함께 전하는 뉴스",
      caption: "자산함의 사진을 선택하고 설명을 입력하세요.",
      credit: "",
      fit: "원본 전체",
      focusX: 50,
      focusY: 50,
      showCaption: true,
    },
    controls: [
      { id: "fit-choice", label: "사진 맞춤", kind: "choice", fieldId: "fit" },
      {
        id: "caption-toggle",
        label: "설명 표시",
        kind: "toggle",
        fieldId: "showCaption",
      },
    ],
    steps: [{ id: "photo", label: "사진·설명" }],
    playoutMotion: { in: true, out: true },
    html: '<article class="photo-story"><div class="image-box"><img data-field="picture" alt=""><p class="placeholder">사진을 선택하세요</p></div><section class="caption"><h1 data-field="title"></h1><p data-field="caption"></p><small data-field="credit"></small></section></article>',
    css: `*{box-sizing:border-box}.photo-story{position:absolute;inset:4%;background:#14243b;color:white;font-family:"WebCG Preview",sans-serif;display:flex;flex-direction:column;overflow:hidden}.image-box{position:relative;flex:1;min-height:0;background:#0b1220;display:grid;place-items:center}.image-box img{position:absolute;width:100%;height:100%;object-fit:contain}.placeholder{font-size:4cqh;color:#c3ccda}.caption{padding:2.5cqh 3cqw;flex-shrink:0}.caption h1{font-size:4.5cqh;line-height:1.2;margin:0;overflow-wrap:anywhere}.caption p{font-size:2.8cqh;margin:1cqh 0;overflow-wrap:anywhere}.caption small{font-size:2cqh;color:#c3ccda}@media(prefers-reduced-motion:reduce){*{animation:none;transition:none}}`,
    js: `export default (graphic) => {
      const render=({data})=>{for(const {root} of graphic.targets){
        const image=root.querySelector('img');image.hidden=!data.picture;image.style.objectFit=data.fit==='원본 전체'?'contain':'cover';image.style.objectPosition=data.focusX+'% '+data.focusY+'%';
        root.querySelector('.placeholder').hidden=!!data.picture;root.querySelector('.caption').hidden=!data.showCaption;
      }};
      return {prepare:render,settle:render,show:render,update:render,goto:render,out(){}};
    };`,
  };
}

export function htmlTickerExample(
  layout: HtmlLayout = htmlLayout(),
): HtmlDocument {
  return {
    ...createHtmlDocument(layout),
    fields: [
      {
        id: "messages",
        key: "messages",
        label: "자막 문구 목록",
        type: "multiline",
        table: {
          minRows: 1,
          maxRows: 20,
          columns: [
            { key: "text", label: "문구", type: "text", required: true },
          ],
        },
      },
      {
        id: "speed",
        key: "speed",
        label: "이동 속도(px/초)",
        type: "number",
        limits: { min: 10, max: 500 },
      },
      {
        id: "gap",
        key: "gap",
        label: "문구 간격(px)",
        type: "number",
        limits: { min: 20, max: 600, integer: true },
      },
      {
        id: "direction",
        key: "direction",
        label: "이동 방향",
        type: "select",
        options: ["왼쪽", "오른쪽"],
      },
      {
        id: "replacement",
        key: "replacement",
        label: "문구 교체 시점",
        type: "select",
        options: ["다음 반복", "즉시"],
      },
      { id: "running", key: "running", label: "스크롤 진행", type: "boolean" },
      {
        id: "elapsedMs",
        key: "elapsedMs",
        label: "누적 시간(ms)",
        type: "number",
        limits: { min: 0 },
      },
      {
        id: "startedAtMs",
        key: "startedAtMs",
        label: "시작 시각(ms)",
        type: "number",
        limits: { min: 0 },
      },
      { id: "badge", key: "badge", label: "고정 머리말", type: "text" },
      {
        id: "fontSize",
        key: "fontSize",
        label: "글자 크기(px)",
        type: "number",
        limits: { min: 20, max: 60, integer: true },
      },
      { id: "foreground", key: "foreground", label: "글자색", type: "color" },
      {
        id: "background",
        key: "background",
        label: "띠 배경색",
        type: "color",
      },
    ],
    values: {
      messages: JSON.stringify([
        { text: "선거방송 자막 운용 예시 · 실제 집계와 구분하세요" },
        {
          text: "문구를 수정한 뒤 표 입력 적용 · 송출 화면에서는 PVW 확인 후 PGM 갱신",
        },
      ]),
      speed: 100,
      gap: 96,
      direction: "왼쪽",
      replacement: "다음 반복",
      running: false,
      elapsedMs: 0,
      startedAtMs: 0,
      badge: "NEWS",
      fontSize: 36,
      foreground: "#ffffff",
      background: "#172b49",
    },
    controls: [
      ...(
        [
          ["start", "스크롤 시작·이어가기"],
          ["pause", "스크롤 일시정지"],
          ["reset", "처음으로 · 정지"],
        ] as const
      ).map(([operation, label]) => ({
        id: operation,
        label,
        kind: "timer" as const,
        operation,
        runningFieldId: "running",
        elapsedFieldId: "elapsedMs",
        startedAtFieldId: "startedAtMs",
      })),
      {
        id: "direction-choice",
        label: "이동 방향",
        kind: "choice",
        fieldId: "direction",
      },
      {
        id: "replacement-choice",
        label: "문구 교체 시점",
        kind: "choice",
        fieldId: "replacement",
      },
    ],
    steps: [{ id: "ticker", label: "하단 스크롤 자막" }],
    playoutMotion: { in: true, out: true },
    html: '<article class="ticker"><strong class="badge" data-field="badge"></strong><div class="window"><div class="track"><div class="copy"></div><div class="copy" aria-hidden="true"></div></div></div></article>',
    css: `*{box-sizing:border-box}.ticker{position:absolute;left:4%;right:4%;bottom:5%;height:9%;display:flex;align-items:stretch;background:#172b49;color:white;font-family:"WebCG Preview",sans-serif;overflow:hidden}.badge{display:flex;align-items:center;justify-content:center;max-width:25%;padding:0 28px;background:#b51c32;white-space:nowrap;overflow:hidden;font-size:32px}.window{flex:1;min-width:0;overflow:hidden;display:flex;align-items:center}.track,.copy{display:flex;align-items:center;flex-shrink:0;width:max-content}.track{will-change:transform}.copy{min-width:100cqw}.copy span{white-space:pre;display:inline-block;flex-shrink:0}@media(prefers-reduced-motion:reduce){.track{will-change:auto}}`,
    js: `export default (graphic) => {
      let data = null, frame = null, active = '', pending = null, distance = 0, lastElapsed = 0, live = false;
      const targets = graphic.targets.map(({root}) => ({root, cycle: 1}));
      const elapsed = d => d.elapsedMs + (d.running ? Math.max(0, graphic.now() - d.startedAtMs) : 0);
      const build = text => {
        const messages = JSON.parse(text);
        for (const t of targets) {
          for (const copy of t.root.querySelectorAll('.copy')) {
            copy.replaceChildren();
            for (const message of messages) { const span = document.createElement('span'); span.textContent = message.text; span.style.paddingRight = data.gap+'px'; copy.append(span); }
            copy.style.minWidth = t.root.querySelector('.window').clientWidth+'px';
          }
          t.cycle = Math.max(1, t.root.querySelector('.copy').offsetWidth);
        }
        active = text;
      };
      const draw = () => {
        for (const t of targets) {
          const phase = ((distance % t.cycle) + t.cycle) % t.cycle;
          // The operator explicitly starts this essential broadcast scroll.
          // Reduced motion suppresses decorative effects, not this control.
          const x = data.direction === '왼쪽' ? -phase : phase - t.cycle;
          t.root.querySelector('.track').style.transform = 'translateX('+x+'px)';
          t.root.querySelector('.ticker').dataset.pending = pending ? 'true' : 'false';
        }
      };
      const advance = () => {
        if (!data) return;
        const current = elapsed(data), previous = distance;
        distance += Math.max(0, current - lastElapsed) * data.speed / 1000; lastElapsed = current;
        const cycle = targets[0].cycle;
        if (pending && Math.floor(distance/cycle) > Math.floor(previous/cycle)) { const text = pending; pending = null; distance %= cycle; build(text); }
        draw();
      };
      const stop = () => { if (frame !== null) cancelAnimationFrame(frame); frame = null; };
      const sync = () => {
        if (live && data && data.running) { if (frame === null) frame = requestAnimationFrame(loop); }
        else stop();
      };
      const loop = () => { frame = null; advance(); sync(); };
      const render = ({data: next}) => {
        if (data && live) advance();
        const reset = data && next.elapsedMs === 0 && next.startedAtMs === 0 && !next.running && (data.elapsedMs !== 0 || data.running);
        const sizing = !data || next.fontSize !== data.fontSize || next.gap !== data.gap || next.badge !== data.badge;
        data = next; lastElapsed = elapsed(next);
        if (reset) distance = 0;
        for (const t of targets) { const el=t.root.querySelector('.ticker'); el.style.background=data.background; el.style.color=data.foreground; el.style.fontSize=data.fontSize+'px'; }
        if (!active || reset || data.replacement === '즉시') { pending = null; build(data.messages); }
        else if (data.messages !== active) pending = data.messages;
        else pending = null;
        if (sizing && active) build(active);
        draw();
        sync();
      };
      return {
        prepare(ctx) { stop(); live=false; render(ctx); },
        settle(ctx) { stop(); render(ctx); live=true; sync(); },
        show(ctx) { stop(); render(ctx); live=true; sync(); },
        update: render, goto: render,
        out() { advance(); live=false; stop(); }, dispose() { live=false; stop(); },
      };
    };`,
  };
}

export function htmlElectionExample(
  layout: HtmlLayout = htmlLayout(),
): HtmlDocument {
  return {
    ...createHtmlDocument(layout),
    fields: [
      { id: "title", key: "title", label: "제목", type: "text" },
      {
        id: "region",
        key: "region",
        label: "표시 지역",
        type: "text",
        optionsFrom: { fieldId: "candidates", column: "region" },
      },
      {
        id: "candidates",
        key: "candidates",
        label: "지역별 후보",
        type: "multiline",
        table: {
          minRows: 1,
          maxRows: 100,
          filterColumn: "region",
          maxRowsPerGroup: { column: "region", max: 6 },
          columns: [
            { key: "region", label: "지역", type: "text", required: true },
            { key: "name", label: "후보", type: "text", required: true },
            { key: "party", label: "정당", type: "text", required: true },
            {
              key: "votes",
              label: "득표수",
              type: "number",
              limits: { min: 0, max: Number.MAX_SAFE_INTEGER, integer: true },
            },
            {
              key: "percent",
              label: "득표율(%)",
              type: "number",
              limits: { min: 0, max: 100 },
            },
            { key: "color", label: "색상", type: "color" },
            {
              key: "status",
              label: "상태",
              type: "select",
              options: ["집계 중", "당선 예상", "확정"],
            },
          ],
          sums: [{ column: "percent", groupBy: "region", max: 100 }],
        },
      },
      {
        id: "counted",
        key: "counted",
        label: "집계율(%)",
        type: "number",
        limits: { min: 0, max: 100 },
      },
      { id: "source", key: "source", label: "출처·기준 시각", type: "text" },
    ],
    values: {
      title: "지역별 개표 현황",
      region: "예시 지역",
      candidates: JSON.stringify([
        {
          region: "예시 지역",
          name: "후보 A",
          party: "정당 A",
          votes: 55000,
          percent: 55,
          color: "#2867df",
          status: "집계 중",
        },
        {
          region: "예시 지역",
          name: "후보 B",
          party: "정당 B",
          votes: 43000,
          percent: 43,
          color: "#d72e44",
          status: "집계 중",
        },
      ]),
      counted: 82,
      source: "운용 예시 데이터 · 실제 선거 결과 아님",
    },
    controls: [],
    steps: [{ id: "results", label: "후보별 결과" }],
    playoutMotion: { in: true, out: true },
    html: '<article class="election"><header><small data-field="title"></small><h1 data-field="region"></h1></header><section class="candidates"></section><footer><span class="counted"></span><small data-field="source"></small></footer></article>',
    css: `*{box-sizing:border-box}.election{position:absolute;inset:4%;background:#152541;color:white;padding:3cqh 3cqw;font-family:"WebCG Preview",sans-serif;display:flex;flex-direction:column;gap:2cqh}.election header small{font-size:3cqh}.election h1{font-size:6cqh;margin:1cqh 0}.candidates{display:flex;flex:1;min-height:0;flex-direction:column;justify-content:center;gap:2cqh}.candidate{display:grid;grid-template-columns:38% 1fr;gap:2cqw;align-items:center}.candidate h2{margin:0;font-size:3.5cqh;overflow-wrap:anywhere}.candidate small{font-size:2cqh;display:block}.candidate strong{font-size:4cqh;display:block}.bar{height:1.5cqh;margin-top:1cqh;background:#536379}.fill{height:100%;background:var(--party)}footer{display:flex;flex-direction:column;gap:1cqh;font-size:2.5cqh}footer small{font-size:1.8cqh}.empty{font-size:3cqh}@media(prefers-reduced-motion:reduce){*{animation:none;transition:none}}`,
    js: `export default (graphic) => {
      const render = ({data}) => {
        const rows = JSON.parse(data.candidates).filter(r => r.region === data.region);
        if (rows.length > 6) throw new Error('한 화면에는 후보 6명까지 표시합니다. 지역을 나누세요.');
        for (const {root} of graphic.targets) {
          const list = root.querySelector('.candidates'); list.replaceChildren();
          if (!rows.length) { const p=document.createElement('p');p.className='empty';p.textContent='표시 지역에 해당하는 후보가 없습니다.';list.append(p); }
          for (const r of rows) {
            const el=document.createElement('div');el.className='candidate';el.style.setProperty('--party',r.color);
            el.innerHTML='<div><h2></h2><small class="party"></small><small class="status"></small></div><div><strong></strong><small class="votes"></small><div class="bar"><div class="fill"></div></div></div>';
            el.querySelector('h2').textContent=r.name;el.querySelector('.party').textContent=r.party;el.querySelector('.status').textContent=r.status;
            el.querySelector('strong').textContent=r.percent+'%';el.querySelector('.votes').textContent=Number(r.votes).toLocaleString('en-US')+' votes';el.querySelector('.fill').style.width=r.percent+'%';list.append(el);
          }
          root.querySelector('.counted').textContent=data.counted+'% votes counted';
        }
      };
      return {prepare:render,settle:render,show:render,update:render,goto:render,out(){}};
    };`,
  };
}
