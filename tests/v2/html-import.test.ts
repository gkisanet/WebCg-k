import { describe, expect, it } from "vitest";
import { createGrid } from "../../apps/studio/src/features/grid/grid-model";
import { htmlExternalAiPrompt } from "../../apps/studio/src/features/html-editor/html-external-prompt";
import {
  createHtmlDocument,
  htmlLayout,
  validHtmlDocument,
} from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { parseHtmlImport } from "../../apps/studio/src/features/html-editor/html-import";
import {
  brokenPeopleImport,
  peopleImport,
} from "./fixtures/html-import-repair";

const base = () =>
  createHtmlDocument(htmlLayout(createGrid("lower"), ["caption"]));
describe("external chat graphic import", () => {
  it("repairs the reported three-person response without changing code, fields or defaults", () => {
    const original = base();
    const snapshot = JSON.stringify(original);
    expect(() => JSON.parse(brokenPeopleImport)).toThrow();
    const [result] = parseHtmlImport(brokenPeopleImport, original);
    expect(result?.document.js).toBe(peopleImport.js);
    expect(result?.document.css).toBe(peopleImport.css);
    expect(result?.document.fields).toEqual(peopleImport.fields);
    expect(result?.document.values).toEqual(peopleImport.defaults);
    expect(result?.document.steps).toEqual(peopleImport.steps);
    expect(result?.document.layout).toEqual(original.layout);
    expect(result?.document.html).toContain(
      '</div></div><div class="content-layer">',
    );
    expect(result?.document.html.match(/<\/article>/g)).toHaveLength(3);
    expect(result?.document.html.match(/data-field=/g)).toHaveLength(9);
    expect(result?.warnings).toEqual([
      expect.stringContaining("JSON 코드 문자열"),
      expect.stringContaining("HTML 닫는 태그"),
    ]);
    expect(JSON.stringify(original)).toBe(snapshot);
  });
  it("repairs separate HTML code blocks and a missing final end tag", () => {
    const [blocks] = parseHtmlImport(
      `\`\`\`html\n${peopleImport.html}\n\`\`\``,
      base(),
    );
    expect(blocks?.document.fields).toHaveLength(9);
    expect(blocks?.document.html.match(/<\/article>/g)).toHaveLength(3);
    const [trailing] = parseHtmlImport("<section><h1>제목</h1>", base());
    expect(trailing?.document.html).toBe("<section><h1>제목</h1></section>");
    expect(trailing?.warnings).toContainEqual(expect.stringContaining("1개"));
  });
  it("retains explicit nesting, void elements, inline SVG and script/style contents", () => {
    const html = `<section>
<div><h1 data-field="title"></h1><br><img src="data:image/png;base64,AA=="></div>
<svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>
<pre>  <span>문구</span>\n들여쓰기 유지</pre>
<style>.sample::after{content:'</div>'}</style>
<script>const sample = '<div>\\n<span></span></div>'; window.sample = sample;</script>
</section>`;
    const [result] = parseHtmlImport(html, base());
    expect(result?.warnings.some((warning) => warning.includes("복구"))).toBe(
      false,
    );
    expect(result?.document.html).toContain('<svg viewBox="0 0 10 10">');
    expect(result?.document.html).toContain(
      "<pre>  <span>문구</span>\n들여쓰기 유지</pre>",
    );
    expect(result?.document.css).toContain("content:'</div>'");
    expect(result?.document.js).toContain(
      "const sample = '<div>\\n<span></span></div>'",
    );
  });
  it("keeps valid escaped strings intact when repairing another code part", () => {
    const value = {
      html: '<h1 class="heading"></h1>',
      css: '.heading::after {content: "quoted"}',
      js: 'export default () => ({ update(){ const x = "a\\\\b"; } });',
    };
    const raw = JSON.stringify(value).replace(
      'class=\\"heading\\"',
      'class="heading"',
    );
    const [result] = parseHtmlImport(raw, base());
    expect(result?.document.js).toBe(value.js);
    expect(result?.document.css).toBe(value.css);
    expect(result?.warnings).toHaveLength(1);
  });
  it("repairs literal line breaks in a code string", () => {
    const [result] = parseHtmlImport('{"html":"<h1>\n제목\n</h1>"}', base());
    expect(result?.document.html).toBe("<h1>\n제목\n</h1>");
    expect(result?.warnings).toHaveLength(1);
  });
  it("does not absorb following extension properties into a repaired code string", () => {
    const [result] = parseHtmlImport(
      '{"html":"<h1 class="heading"></h1>","extension":"value"}',
      base(),
    );
    expect(result?.document.html).toBe('<h1 class="heading"></h1>');
  });
  it("closes a missing child before an explicit parent end without changing image bindings", () => {
    const [result] = parseHtmlImport(
      '<section>\n  <header>\n    <h2 data-field="title">\n  </header>\n  <img data-field="photo">\n</section>',
      base(),
    );
    expect(result?.document.html).toContain("</h2></header>");
    expect(
      result?.document.fields.map((field) => [field.key, field.type]),
    ).toEqual([
      ["title", "text"],
      ["photo", "image"],
    ]);
    expect(result?.warnings).toContainEqual(expect.stringContaining("1개"));
  });
  it("repairs code strings in bundles and supported legacy wrappers", () => {
    for (const value of [
      [{ html: '<div class="box"></div>' }],
      { plugins: [{ source_code: { html: '<div class="box"></div>' } }] },
      { proposal: { patch: { html: '<div class="box"></div>' } } },
    ]) {
      const [result] = parseHtmlImport(
        JSON.stringify(value).replaceAll('\\"', '"'),
        base(),
      );
      expect(result?.document.html).toBe('<div class="box"></div>');
      expect(result?.warnings).toHaveLength(1);
    }
  });
  it.each([
    '<section><h2 data-field="name"><p data-field="role">',
    '<section>\n  <h2 data-field="name">\n    <p data-field="role">',
    '{"html":"<h1 class="box"></h1>","defaults":{"title":"a "quote""}}',
    '{"html":"<p>text</p>","fields":[}',
    '{"html":"<p class="x"></p>","js":"broken\\q"}',
    '{"html":"<h1 class="x"></h1>, "css": "body{color:red}", "js": ""}',
    '<section>\n  <script>const broken = "<div>";',
  ])(
    "rejects ambiguous or unrelated syntax errors without changing the original: %s",
    (raw) => {
      const original = base();
      const snapshot = JSON.stringify(original);
      expect(() => parseHtmlImport(raw, original)).toThrow();
      expect(JSON.stringify(original)).toBe(snapshot);
    },
  );
  it("splits full HTML without evaluating it and retains the current grid", () => {
    const original = base();
    const [result] = parseHtmlImport(
      '<!DOCTYPE html><html><head><style>body{color:red}</style></head><body class="external"><h1 data-field="title">외부 그래픽</h1><script>globalThis.importExecuted = true; document.getElementById("title");</script></body></html>',
      original,
    );
    expect(result?.document.html).not.toContain("<script");
    expect(result?.document.css).toContain("color:red");
    expect(result?.document.values.title).toBe("외부 그래픽");
    expect(result?.document.layout).toEqual(original.layout);
    expect(result?.classic).toBe(true);
    expect(Object.hasOwn(globalThis, "importExecuted")).toBe(false);
    expect(validHtmlDocument(result?.document)).toBe(true);
  });
  it("accepts v1 file wrappers, typed defaults and data-cg bindings", () => {
    const [result] = parseHtmlImport(
      JSON.stringify({
        name: "v1 타이머",
        source_code: {
          html: '<h1 data-cg-bind="title"></h1>',
          css: "body{color:white}",
          js: "webcgk.onData(data => {});",
        },
        dashboard_schema: {
          properties: {
            title: { type: "string", title: "제목", default: "기본 제목" },
            running: { type: "boolean", title: "진행" },
            side: { type: "string", enum: ["찬성", "반대"] },
          },
        },
        replicant_defaults: { running: false, side: "찬성" },
      }),
      base(),
    );
    expect(result?.document.html).toContain('data-field="title"');
    expect(result?.document.fields.map((field) => field.type)).toEqual([
      "text",
      "boolean",
      "select",
    ]);
    expect(result?.document.values).toEqual({
      title: "기본 제목",
      running: false,
      side: "찬성",
    });
    expect(result?.document.js).toContain("webcgk.onData(data => {});");
  });
  it("preserves modern hook modules and controls from fenced JSON", () => {
    const value = {
      html: '<h1 data-field="score"></h1>',
      css: "h1{color:red}",
      js: "export default graphic => ({ show(){} });",
      fields: [{ id: "score", key: "score", label: "점수", type: "number" }],
      defaults: { score: 1 },
      controls: [
        {
          id: "up",
          label: "+1",
          kind: "action",
          effects: [
            { op: "increment", fieldId: "score", amount: 1, min: 0, max: 99 },
          ],
        },
      ],
    };
    const [result] = parseHtmlImport(
      `설명\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``,
      base(),
    );
    expect(result?.classic).toBe(false);
    expect(result?.document.js).toBe(value.js);
    expect(result?.document.controls).toEqual(value.controls);
  });
  it("accepts separate language fences and retains a selectable bundle", () => {
    const [result] = parseHtmlImport(
      '```html\n<h1>외부</h1>\n```\n```css\nh1{color:red}\n```\n```js\ndocument.querySelector("h1").textContent="완료";\n```',
      base(),
    );
    expect(result?.document.css).toContain("color:red");
    expect(result?.document.js).toContain('textContent="완료";');
    const entries = parseHtmlImport(
      JSON.stringify({
        plugins: [
          { name: "하나", html: "<p>1</p>" },
          { name: "둘", html: "<p>2</p>" },
        ],
      }),
      base(),
    );
    expect(entries.map((entry) => entry.title)).toEqual(["하나", "둘"]);
  });
  it.each([
    '<script src="https://cdn.invalid/app.js"></script><h1>외부</h1>',
    '<link rel="stylesheet" href="external.css"><h1>외부</h1>',
    '<iframe src="https://invalid.example/"></iframe>',
    JSON.stringify({
      html: "<p>입력</p>",
      fields: [{ id: "x", key: "x", label: "값", type: "number" }],
      defaults: { x: "잘못된 타입" },
    }),
    JSON.stringify({
      html: "<p>입력</p>",
      dashboard_schema: { properties: { items: { type: "array" } } },
    }),
    "일반 채팅 답변입니다.",
  ])(
    "rejects incompatible source without changing the current document",
    (source) => {
      const original = base(),
        snapshot = JSON.stringify(original);
      expect(() => parseHtmlImport(source, original)).toThrow();
      expect(JSON.stringify(original)).toBe(snapshot);
    },
  );
  it("converts v1 attribute binding and infers conditional/class inputs without inline code", () => {
    const [result] = parseHtmlImport(
      '<img data-cg-bind="src:logo" src="data:image/png;base64,AA=="><p data-cg-class="active:running" data-cg-if="running">상태</p>',
      base(),
    );
    expect(result?.document.html).toContain('data-field="logo"');
    expect(
      result?.document.fields.find((field) => field.key === "logo")?.type,
    ).toBe("image");
    expect(
      result?.document.fields.find((field) => field.key === "running")?.type,
    ).toBe("boolean");
    expect(result?.classic).toBe(true);
  });
  it("copies a bounded current-version contract with selected pixel geometry", () => {
    const prompt = htmlExternalAiPrompt(base());
    expect(prompt).toContain('"height":238');
    expect(prompt).toContain('kind:"toggle"');
    expect(prompt).toContain("CDN");
  });
});
