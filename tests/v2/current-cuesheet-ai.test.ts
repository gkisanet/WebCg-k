import {
  cueAiScope,
  cueAiTexts,
  type HtmlGraphicPublication,
  htmlDocumentSchema,
  isCuesheetGraphic,
  isCuesheetHtml,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  type CueAiDraftResponse,
  materializeAiCue,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-ai-draft";
import { proofreadSave } from "../../apps/studio/src/connected/cuesheet/cuesheet-proofread";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";

function fixture() {
  const { usage, publication } = authoringFixture();
  usage.data.values["title-field"] = "내일 뵈요. 3명";
  const html: HtmlGraphicPublication = {
    id: "html",
    revision: 4,
    workspaceId: usage.workspaceId,
    sourceVersion: 2,
    programId: null,
    title: "HTML 입력",
    createdAt: "2026-10-08T00:00:00.000Z",
    document: htmlDocumentSchema.parse({
      ...createHtmlDocument(),
      html: '<h1 data-field="caption"></h1>',
      fields: [
        { id: "caption-id", key: "caption", label: "제목", type: "multiline" },
        { id: "count", key: "count", label: "인원", type: "number" },
      ],
      values: { caption: "함꼐 참석합니다.", count: 3 },
      steps: [{ id: "intro", label: "소개" }],
    }),
  };
  const record: CuesheetRecord = {
      cuesheet: {
        schemaVersion: 1,
        workspaceId: usage.workspaceId,
        id: usage.cuesheetId,
        revision: 5,
        structureRevision: 2,
        title: "교정",
        programId: null,
        airDate: null,
      },
      items: [
        newSection(usage.cuesheetId, usage.workspaceId, "s", "첫 섹션"),
        usage,
        {
          schemaVersion: 1,
          kind: "html",
          id: "h",
          revision: 3,
          workspaceId: usage.workspaceId,
          cuesheetId: usage.cuesheetId,
          title: "HTML",
          parentId: usage.id,
          ref: { id: html.id, revision: html.revision },
          htmlInputs: { count: 5 },
          htmlStep: "intro",
        },
        newSection(usage.cuesheetId, usage.workspaceId, "next", "다음 섹션"),
      ],
    },
    native = new Map([
      [
        `${publication.definition.id}@${publication.definition.revision}`,
        publication,
      ],
    ]),
    htmls = new Map([["html@4", html]]);
  return { record, usage, publication, html, native, htmls };
}
describe("current cue AI review and creation", () => {
  it("selects a section or complete child branch and extracts only stored/default text from exact pinned publications", () => {
    const { record, usage, native, htmls } = fixture();
    expect(cueAiScope(record.items, usage.id).map((item) => item.id)).toEqual([
      usage.id,
      "h",
    ]);
    expect(cueAiScope(record.items, "s").map((item) => item.id)).toEqual([
      "s",
      usage.id,
      "h",
    ]);
    const texts = cueAiTexts(record.items, native, htmls);
    expect(texts.map((text) => [text.kind, text.fieldId, text.text])).toEqual([
      ["native", "title-field", "내일 뵈요. 3명"],
      ["html", "caption-id", "함꼐 참석합니다."],
    ]);
    expect(() => cueAiScope(record.items, "missing")).toThrow();
    expect(() => cueAiTexts(record.items, new Map(), htmls)).toThrow();
  });
  it("applies selected native and HTML strings in one request without changing pins, overrides, numeric inputs or the frozen base", () => {
    const { record, native, htmls } = fixture(),
      before = structuredClone(record),
      texts = cueAiTexts(record.items, native, htmls);
    const changes = texts.map((text) => ({
      id: text.id,
      before: text.text,
      after: text.text.replace("뵈요", "봬요").replace("함꼐", "함께"),
      reason: "맞춤법",
    }));
    const body = proofreadSave(record, texts, changes);
    expect(body.expectedStructureRevision).toBe(2);
    expect(body.changes).toHaveLength(2);
    const n = body.changes[0]?.item,
      h = body.changes[1]?.item;
    expect(n && isCuesheetGraphic(n) && n.data.values["title-field"]).toBe(
      "내일 봬요. 3명",
    );
    expect(body.changes[0]?.fields).toBeDefined();
    expect(h && isCuesheetHtml(h) && h.htmlInputs).toEqual({
      count: 5,
      "caption-id": "함께 참석합니다.",
    });
    expect(body.changes[1]?.expectedRevision).toBe(3);
    expect(record).toEqual(before);
    expect(proofreadSave(record, texts, changes.slice(1)).changes).toHaveLength(
      1,
    );
    expect(() =>
      proofreadSave(record, texts, [
        { id: "wrong", before: "x", after: "y", reason: "test" },
      ]),
    ).toThrow();
    expect(() =>
      proofreadSave(
        record,
        texts,
        changes.map((change) => ({
          ...change,
          after: change.after.replace("3", "4"),
        })),
      ),
    ).toThrow();
  });
  it("materializes reviewed native/HTML drafts with independent IDs and exact parent, step, input and publication references", () => {
    const { record, publication, html, native, htmls } = fixture();
    const response: CueAiDraftResponse = {
      input: {
        requestId: "draft",
        modelId: "model",
        source: "내일 3명이 참석합니다.",
        brief: "",
        templates: [
          {
            id: "n",
            kind: "graphic",
            title: "원본",
            fields: [{ id: "title-field", label: "제목", maxLength: 10000 }],
          },
          {
            id: "h",
            kind: "html",
            title: "HTML",
            fields: [{ id: "caption-id", label: "문구", maxLength: 10000 }],
          },
        ],
      },
      result: {
        requestId: "draft",
        title: "검토한 원고",
        sections: [
          {
            id: "s",
            title: "기사",
            notes: "검토 메모",
            items: [
              {
                id: "n",
                parentId: null,
                templateId: "n",
                inputs: [{ fieldId: "title-field", text: "내일 3명 참석" }],
                sourceQuote: "내일 3명이 참석합니다.",
              },
              {
                id: "h",
                parentId: "n",
                templateId: "h",
                inputs: [{ fieldId: "caption-id", text: "함께 참석" }],
                sourceQuote: "내일 3명이 참석합니다.",
              },
            ],
          },
        ],
      },
      templates: [
        { kind: "native", id: publication.definition.id, revision: 1 },
        { kind: "html", id: html.id, revision: 4 },
      ],
      usage: { inputTokens: null, outputTokens: null, costUsd: null },
    };
    let id = 0;
    const result = materializeAiCue(
      response,
      record.cuesheet.workspaceId,
      { native, html: htmls },
      { programId: null, airDate: null },
      () => `new-${++id}`,
    );
    expect(result.record.items.map((item) => [item.id, item.parentId])).toEqual(
      [
        ["new-2", null],
        ["new-3", null],
        ["new-4", "new-3"],
      ],
    );
    expect(result.record.cuesheet.id).toBe("new-1");
    const h = result.record.items[2];
    expect(h && isCuesheetHtml(h) && [h.ref, h.htmlStep, h.htmlInputs]).toEqual(
      [{ id: "html", revision: 4 }, "intro", { "caption-id": "함께 참석" }],
    );
    expect(result.quotes["new-4"]).toBe(response.input.source);
    expect(result.notes["new-2"]).toBe("검토 메모");
    expect(() =>
      materializeAiCue(
        response,
        "other",
        { native, html: htmls },
        { programId: null, airDate: null },
      ),
    ).toThrow();
    expect(() =>
      materializeAiCue(
        response,
        record.cuesheet.workspaceId,
        { native, html: htmls },
        { programId: null, airDate: null },
        () => "same",
      ),
    ).toThrow();
  });
});
