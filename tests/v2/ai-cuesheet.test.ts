import { describe, expect, it } from "vitest";
import { createAiSettingsStore } from "../../apps/studio/server/ai-settings";
import {
  type CueDraftRequest,
  type CueDraftResult,
  cueDraftMessages,
  validateCueDraftRequest,
  validateCueDraftResult,
} from "../../apps/studio/src/features/ai/ai-cuesheet";
import {
  createCueFromDraft,
  draftBase,
  draftTemplates,
  materializeCueDraft,
} from "../../apps/studio/src/features/cuesheet/cue-draft";
import {
  bundleFromSection,
  instantiateCueBundle,
} from "../../apps/studio/src/features/cuesheet/cue-library";
import {
  cueBranch,
  indentCueBranch,
  placeCueBranch,
  validateCueTree,
} from "../../apps/studio/src/features/cuesheet/cue-tree";
import { changeCue } from "../../apps/studio/src/features/cuesheet/cue-work";
import { createGraphicDocument } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { duplicateItem } from "../../apps/studio/src/features/library/collection-management";
import type {
  Cue,
  ProgramData,
} from "../../apps/studio/src/features/program/program-data";
import { people } from "../../apps/studio/src/model";

const producer = required(people.find((p) => p.id === "producer"));
function fixture() {
  const common = {
    title: "뉴스",
    program: "뉴스",
    owner: "제작",
    status: "게시됨",
    date: "오늘",
    detail: "",
    variant: 0,
  };
  const doc = createGraphicDocument("person", 0);
  const html = {
    ...createHtmlDocument(),
    html: '<h1 data-field="caption"></h1>',
    fields: [
      {
        id: "caption-id",
        key: "caption",
        label: "제목",
        type: "text" as const,
      },
      { id: "number-id", key: "count", label: "수치", type: "number" as const },
    ],
    values: { caption: "기본 예시", count: 3 },
  };
  const data: ProgramData = {
    programs: [{ ...common, id: "p", defaultTheme: null, slots: [] }],
    themes: [],
    cues: [],
    projects: [],
    grids: [],
    graphics: [
      {
        ...common,
        id: "g",
        programId: "p",
        document: doc,
        publications: [
          {
            revision: 1,
            variant: 0,
            fields: ["headline", "image"],
            document: doc,
          },
        ],
      },
    ],
    htmlGraphics: [
      {
        ...common,
        id: "h",
        programId: "p",
        version: 1,
        document: html,
        publications: [
          { revision: 1, sourceVersion: 1, document: html, createdAt: "today" },
        ],
      },
    ],
  };
  const base = draftBase(data, "p", producer.name);
  const catalog = draftTemplates(data, base);
  const input: CueDraftRequest = {
    requestId: "request",
    modelId: "glm-openrouter",
    source: "김민서는 환경 연구원입니다. 오늘 3개 지역을 방문했습니다.",
    brief: "인물별로 구성",
    templates: catalog.map(({ library: _library, ...t }) => t),
  };
  const make = (id: string, parentId: string | null, template = 0) => ({
    id,
    parentId,
    templateId: required(catalog[template]).id,
    inputs: [
      {
        fieldId: required(required(catalog[template]).fields[0]).id,
        text: id === "b" ? "지역 방문" : "김민서",
      },
    ],
    sourceQuote: "김민서는 환경 연구원입니다.",
  });
  const result: CueDraftResult = {
    requestId: "request",
    title: "오늘의 뉴스",
    sections: [
      {
        id: "s1",
        title: "인물",
        notes: "검토",
        items: [
          make("a", null),
          make("a1", "a", 1),
          make("a2", "a"),
          make("b", null),
        ],
      },
      { id: "s2", title: "지역", notes: "", items: [make("c", null)] },
    ],
  };
  return { data, base, catalog, input, result };
}
function treeFixture() {
  const { data, base } = fixture();
  const section = (id: string) => ({
    id,
    title: id,
    author: "제작",
    task: "",
    notes: "",
  });
  const e = (id: string, sectionId = "s1", parentId: string | null = null) => ({
    id,
    sectionId,
    parentId,
    slotId: "",
    ref: { graphicId: "g", revision: 1 },
    headline: id,
    image: "",
  });
  const cue: Cue = {
    ...base,
    id: "cue",
    sections: [section("s1"), section("s2")],
    entries: [
      e("a"),
      e("a1", "s1", "a"),
      e("a2", "s1", "a"),
      e("b"),
      e("c", "s2"),
    ],
  };
  data.cues = [cue];
  return { data, cue };
}
describe("AI cuesheet draft contracts", () => {
  it("uses published native/HTML text fields and omits numbers, images and source code", () => {
    const { input } = fixture();
    validateCueDraftRequest(input);
    expect(input.templates).toHaveLength(2);
    expect(
      input.templates
        .flatMap((t) => t.fields)
        .some((f) => f.id === "number-id" || f.id === "image"),
    ).toBe(false);
    expect(cueDraftMessages(input)[1]?.content).not.toContain("<h1");
  });
  it.each([
    "template",
    "field",
    "duplicate",
    "quote",
    "parent",
    "cross-section",
    "length",
    "extra",
  ])("rejects malformed %s without accepting a partial draft", (kind) => {
    const { input, result } = fixture();
    const item = required(required(result.sections[0]).items[1]);
    if (kind === "template") item.templateId = "invented";
    if (kind === "field") required(item.inputs[0]).fieldId = "number-id";
    if (kind === "duplicate") item.id = "a";
    if (kind === "quote") item.sourceQuote = "출처에 없는 주장";
    if (kind === "parent") item.parentId = "b";
    if (kind === "cross-section")
      required(required(result.sections[1]).items[0]).parentId = "a";
    if (kind === "length") required(item.inputs[0]).text = "가".repeat(10001);
    if (kind === "extra") Object.assign(item, { html: "<script/>" });
    expect(() => validateCueDraftResult(input, result)).toThrow();
  });
  it("enforces request limits and rejects forbidden field IDs", () => {
    const { input } = fixture();
    expect(() =>
      validateCueDraftRequest({ ...input, source: "가".repeat(30001) }),
    ).toThrow();
    expect(() =>
      validateCueDraftRequest({ ...input, templates: [] }),
    ).toThrow();
    required(required(input.templates[0]).fields[0]).id = "__proto__";
    expect(() => validateCueDraftRequest(input)).toThrow();
  });
  it("accepts three graphic layers and rejects a fourth AI layer", () => {
    const { input, result } = fixture();
    const section = required(result.sections[0]);
    const sample = required(section.items[0]);
    section.items = Array.from({ length: 3 }, (_, i) => ({
      ...sample,
      id: `layer${i}`,
      parentId: i ? `layer${i - 1}` : null,
    }));
    expect(() => validateCueDraftResult(input, result)).not.toThrow();
    section.items.push({ ...sample, id: "layer3", parentId: "layer2" });
    expect(() => validateCueDraftResult(input, result)).toThrow(/3층/);
    expect(cueDraftMessages(input)[0]?.content).toContain(
      "At most 3 graphic levels",
    );
  });
  it("materializes inputs, preserves source publications and creates independent identities", () => {
    const { data, base, input, result, catalog } = fixture();
    const before = structuredClone(data);
    const draft = materializeCueDraft(data, base, input, result, catalog);
    expect(draft.cue.entries[1]?.parentId).toBe(draft.cue.entries[0]?.id);
    expect(draft.cue.entries[1]?.htmlInputs).toEqual({
      "caption-id": "김민서",
    });
    const cue = createCueFromDraft(data, draft.cue, producer, "2026-09-28");
    expect(cue.entries[1]?.parentId).toBe(cue.entries[0]?.id);
    expect(cue.entries[0]?.id).not.toBe(draft.cue.entries[0]?.id);
    expect(cue.workflow.airDate).toBe("2026.09.28");
    expect(data).toEqual(before);
    expect(draft.quotes[required(draft.cue.entries[0]).id]).toBe(
      result.sections[0]?.items[0]?.sourceQuote,
    );
  });
  it("rejects vanished publication, permission, invalid date, and blank section at creation", () => {
    const { data, base, input, result, catalog } = fixture();
    const draft = materializeCueDraft(data, base, input, result, catalog);
    expect(() =>
      createCueFromDraft(
        data,
        draft.cue,
        required(people.find((p) => p.id === "designer")),
        "",
      ),
    ).toThrow(/권한/);
    expect(() =>
      createCueFromDraft(data, draft.cue, producer, "2026-02-30"),
    ).toThrow();
    required(required(draft.cue.sections)[0]).title = "";
    expect(() => createCueFromDraft(data, draft.cue, producer, "")).toThrow(
      /섹션/,
    );
    required(required(draft.cue.sections)[0]).title = "제목";
    required(data.htmlGraphics[0]).publications = [];
    expect(() => createCueFromDraft(data, draft.cue, producer, "")).toThrow(
      /게시본/,
    );
  });
  it("routes cuesheet defaults, output cap and disable policy independently", () => {
    const store = createAiSettingsStore({ OPENROUTER_API_KEY: "fixture-only" });
    expect(store.resolve("news", "cuesheet").runtime.model).toBe(
      "z-ai/glm-5.3",
    );
    expect(store.resolve("news", "cuesheet").maxOutputTokens).toBe(8192);
    const state = store.read("news");
    const task = required(state.assignments.find((a) => a.id === "cuesheet"));
    store.change("news", "admin", state.revision, {
      type: "save-assignment",
      value: { ...task, enabled: false },
    });
    expect(() => store.resolve("news", "cuesheet")).toThrow();
    expect(store.resolve("news", "proofread").runtime.model).toBe(
      "z-ai/glm-5.3",
    );
  });
});
describe("mockup v2 tree adaptation", () => {
  it("counts root as level one and rejects moving a branch beyond three layers", () => {
    const { cue } = treeFixture();
    required(cue.entries.find((e) => e.id === "a2")).parentId = "a1";
    expect(() => validateCueTree(cue)).not.toThrow();
    const before = structuredClone(cue);
    expect(placeCueBranch(cue, "a", "b", "inside")).toBeNull();
    expect(placeCueBranch(cue, "b", "a2", "inside")).toBeNull();
    expect(cue).toEqual(before);
  });
  it("remaps every parent when duplicating a whole cuesheet", () => {
    const { data, cue } = treeFixture();
    const before = structuredClone(cue);
    const copy = required(
      duplicateItem(
        data,
        "cuesheets",
        cue.id,
        {
          title: "다음 방송",
          broadcastDate: "2026-09-29",
          cueTime: "",
          outlet: "1TV",
        },
        producer,
      ),
    );
    expect("sections" in copy).toBe(true);
    const copiedCue = copy as Cue;
    validateCueTree(copiedCue);
    expect(copiedCue.entries[1]?.parentId).toBe(copiedCue.entries[0]?.id);
    expect(copiedCue.entries[1]?.parentId).not.toBe(cue.entries[0]?.id);
    expect(cue).toEqual(before);
  });
  it("rejects a bundle section over the tree limit without partial mutation", () => {
    const { data, cue } = treeFixture();
    const release = bundleFromSection(data, cue, "s1", true);
    data.bundles = [
      { id: "bundle", title: "묶음", programId: "p", releases: [release] },
    ];
    const sample = required(cue.sections?.[0]);
    cue.sections = [
      ...required(cue.sections),
      ...Array.from({ length: 78 }, (_, i) => ({ ...sample, id: `extra${i}` })),
    ];
    const before = structuredClone(cue);
    expect(
      changeCue(data, cue.id, producer, {
        type: "add-bundle",
        id: "new0",
        ids: release.entries.map((_, i) => `new${i}`),
        bundleId: "bundle",
        revision: release.revision,
        sectionId: "extra-section",
        section: { ...sample, id: "extra-section" },
      }),
    ).toBe(false);
    expect(cue).toEqual(before);
    validateCueTree(cue);
  });
  it("moves, indents and outdents whole branches, rejects cycles and crossing parents", () => {
    const { cue } = treeFixture();
    expect(cueBranch(cue.entries, "a").map((e) => e.id)).toEqual([
      "a",
      "a1",
      "a2",
    ]);
    expect(placeCueBranch(cue, "a", "b", "after")?.map((e) => e.id)).toEqual([
      "b",
      "a",
      "a1",
      "a2",
      "c",
    ]);
    expect(placeCueBranch(cue, "a", "a1", "inside")).toBeNull();
    const indented = required(indentCueBranch(cue, "b"));
    expect(indented.find((e) => e.id === "b")?.parentId).toBe("a");
    const outdented = required(
      indentCueBranch({ ...cue, entries: indented }, "a1", true),
    );
    expect(outdented.map((e) => e.id)).toEqual(["a", "a2", "b", "a1", "c"]);
    const moved = required(placeCueBranch(cue, "a", "s2", "inside"));
    expect(
      moved
        .filter((e) => ["a", "a1", "a2"].includes(e.id))
        .every((e) => e.sectionId === "s2"),
    ).toBe(true);
    required(cue.entries[4]).parentId = "a";
    expect(() => validateCueTree(cue)).toThrow();
  });
  it("duplicates a section with remapped parents, and deletes a branch without dangling children", () => {
    const { data, cue } = treeFixture();
    expect(
      changeCue(data, cue.id, producer, {
        type: "duplicate-section",
        id: "s1",
        copyId: "s3",
        title: "복사",
        entryIds: { a: "d", a1: "d1", a2: "d2", b: "e" },
        requestId: "r",
      }),
    ).toBe(true);
    expect(cue.entries.find((e) => e.id === "d1")?.parentId).toBe("d");
    validateCueTree(cue);
    expect(
      changeCue(data, cue.id, producer, { type: "remove-entry", id: "a" }),
    ).toBe(true);
    expect(cue.entries.some((e) => ["a", "a1", "a2"].includes(e.id))).toBe(
      false,
    );
    validateCueTree(cue);
  });
  it("copies branches and bundles independently and rejects forged or incomplete branch copies", () => {
    const { data, cue } = treeFixture();
    const before = structuredClone(cue);
    expect(
      changeCue(data, cue.id, producer, {
        type: "duplicate-entry",
        id: "a",
        copyId: "d",
        sectionId: "s2",
      }),
    ).toBe(false);
    expect(cue).toEqual(before);
    expect(
      changeCue(data, cue.id, producer, {
        type: "duplicate-entry",
        id: "a",
        copyId: "d",
        sectionId: "s2",
        entryIds: { a1: "d1", a2: "d2" },
      }),
    ).toBe(true);
    expect(cue.entries.find((e) => e.id === "d1")?.parentId).toBe("d");
    const release = bundleFromSection(data, cue, "s1", true);
    let i = 0;
    const copies = instantiateCueBundle(
      data,
      cue,
      { id: "bundle", title: "묶음", programId: "p", releases: [release] },
      release,
      "s2",
      () => `copy-${++i}`,
    );
    expect(copies[1]?.parentId).toBe(copies[0]?.id);
    expect(release.entries[1]?.parentId).toBe("a");
  });
  it("disallows edits for archived/read-only cues and enforces depth limit", () => {
    const { data, cue } = treeFixture();
    cue.archivedAt = "today";
    expect(
      changeCue(data, cue.id, producer, { type: "indent-entry", id: "b" }),
    ).toBe(false);
    delete cue.archivedAt;
    cue.entries = Array.from({ length: 4 }, (_, i) => ({
      ...required(cue.entries[0]),
      id: `depth${i}`,
      parentId: i ? `depth${i - 1}` : null,
    }));
    expect(() => validateCueTree(cue)).toThrow(/3층/);
  });
});

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Missing fixture value");
  return value;
}
