import {
  findHtmlProgramDesignSourceMapping,
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  htmlCuesheetUsageSchema,
  htmlDocumentSchema,
  htmlPublicationSchema,
  type ProgramDesignMapping,
  remapHtmlProgramDesignUsage,
  resolveHtmlCuesheetUsage,
  validateHtmlProgramDesignFieldBindings,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";

function fixture() {
  const doc = createHtmlDocument();
  doc.fields = [
    { id: "old-title", key: "headline", label: "제목", type: "text" },
    { id: "old-count", key: "count", label: "수", type: "number" },
    { id: "old-photo", key: "photo", label: "사진", type: "image" },
  ];
  doc.values = { headline: "기본", count: 0, photo: "" };
  doc.steps = [
    { id: "intro", label: "소개" },
    { id: "detail", label: "상세" },
  ];
  const source: HtmlGraphicPublication = {
    id: "html-a",
    workspaceId: "team",
    revision: 1,
    sourceVersion: 1,
    programId: "program",
    title: "기존",
    document: htmlDocumentSchema.parse(doc),
    createdAt: "2026-10-06T00:00:00.000Z",
  };
  const target = structuredClone(source);
  target.id = "html-b";
  for (const field of target.document.fields)
    field.id = field.id.replace("old-", "new-");
  const a: ProgramDesignMapping = {
    kind: "html",
    key: "title",
    title: "제목",
    graphicId: source.id,
    revision: 1,
    fieldBindings: {
      "old-title": "headline",
      "old-count": "count",
      "old-photo": "photo",
    },
  };
  const b: ProgramDesignMapping = {
    ...a,
    graphicId: target.id,
    fieldBindings: {
      "new-title": "headline",
      "new-count": "count",
      "new-photo": "photo",
    },
  };
  const item: HtmlCuesheetUsage = {
    schemaVersion: 1,
    kind: "html",
    workspaceId: "team",
    cuesheetId: "cue",
    id: "item",
    revision: 1,
    title: "항목",
    parentId: null,
    ref: { id: source.id, revision: 1 },
    htmlInputs: { "old-title": "입력", "old-count": 17, "old-photo": "" },
    htmlStep: "detail",
  };
  return { source, target, a, b, item };
}
it("preserves all explicit typed inputs and current step without mutating the source", () => {
  const f = fixture(),
    old = JSON.stringify(f.item);
  const next = remapHtmlProgramDesignUsage(
    f.item,
    f.source,
    f.target,
    f.a,
    f.b,
  );
  expect(next.htmlInputs).toEqual({
    "new-title": "입력",
    "new-count": 17,
    "new-photo": "",
  });
  expect(next.htmlStep).toBe("detail");
  expect(next.id).toBe(f.item.id);
  expect(JSON.stringify(f.item)).toBe(old);
});
it("blocks orphan values, changed input types and lost stages, but accepts an explicit target stage", () => {
  const f = fixture();
  const field = f.target.document.fields[0];
  if (!field) throw Error("field missing");
  field.type = "number";
  f.target.document.values.headline = 0;
  expect(() =>
    remapHtmlProgramDesignUsage(f.item, f.source, f.target, f.a, f.b),
  ).toThrow();
  field.type = "text";
  f.target.document.values.headline = "";
  f.target.document.steps = [{ id: "intro", label: "소개" }];
  expect(() =>
    remapHtmlProgramDesignUsage(f.item, f.source, f.target, f.a, f.b),
  ).toThrow("html_step_unknown");
  expect(
    remapHtmlProgramDesignUsage(f.item, f.source, f.target, f.a, {
      ...f.b,
      htmlStep: "intro",
    }).htmlStep,
  ).toBe("intro");
  expect(() =>
    remapHtmlProgramDesignUsage(f.item, f.source, f.target, f.a, {
      ...f.b,
      fieldBindings: { "new-title": "other" },
    }),
  ).toThrow();
});
it("keeps prototype-like stable IDs and rejects namespace confusion, invalid stage and shadowed keys", () => {
  const f = fixture();
  const field = f.source.document.fields[0];
  if (!field) throw Error("field missing");
  field.id = "__proto__";
  f.item.htmlInputs = Object.fromEntries([["__proto__", "원문"]]);
  f.a.fieldBindings = Object.fromEntries([
    ["__proto__", "headline"],
    ["old-count", "count"],
    ["old-photo", "photo"],
  ]);
  const source = htmlPublicationSchema.parse(f.source),
    item = htmlCuesheetUsageSchema.parse(f.item);
  expect(Object.hasOwn(item.htmlInputs, "__proto__")).toBe(true);
  expect(resolveHtmlCuesheetUsage(source, item).values.headline).toBe("원문");
  expect(
    remapHtmlProgramDesignUsage(item, source, f.target, f.a, f.b).htmlInputs[
      "new-title"
    ],
  ).toBe("원문");
  for (const patch of [
    { kind: "scene" as const },
    { variantId: "native-variant" },
    { htmlStep: "missing" },
    { fieldBindings: { "new-title": "new-count" } },
  ])
    expect(() =>
      validateHtmlProgramDesignFieldBindings({ ...f.b, ...patch }, f.target),
    ).toThrow();
});
it("requires an explicit role when the same fixed HTML publication has competing input meanings", () => {
  const f = fixture();
  const design = {
    id: "theme",
    programId: "program",
    title: "테마",
    revision: 1,
    mappings: [f.a, { ...f.a, key: "other" }],
  };
  expect(findHtmlProgramDesignSourceMapping(f.item, design, f.b)).toEqual(f.a);
  expect(() =>
    findHtmlProgramDesignSourceMapping(f.item, design, {
      ...f.b,
      key: "ambiguous",
    }),
  ).toThrow();
});

it("preserves visible HTML defaults and rejects added empty inputs", () => {
  const f = fixture();
  f.item.htmlInputs = {};
  f.target.document.values.headline = "새 기본값";
  expect(
    remapHtmlProgramDesignUsage(f.item, f.source, f.target, f.a, f.b)
      .htmlInputs,
  ).toEqual({ "new-title": "기본", "new-count": 0, "new-photo": "" });
  f.target.document.fields.push({
    id: "extra",
    key: "extra",
    type: "text",
    label: "추가",
  });
  expect(() =>
    remapHtmlProgramDesignUsage(f.item, f.source, f.target, f.a, f.b),
  ).toThrow("추가된 입력");
});
