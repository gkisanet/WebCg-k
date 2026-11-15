import {
  cuesheetItemContent,
  type GraphicBundle,
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  htmlDocumentSchema,
  htmlImageValueSchema,
  htmlRequiredImages,
  isCuesheetGraphic,
  isCuesheetHtml,
  prepareGraphicBundleInsertion,
  resolveHtmlCuesheetUsage,
  saveCuesheetItemsSchema,
} from "@webcg/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  htmlChangedInputs,
  reviewHtmlInput,
} from "../../apps/studio/src/connected/html-editor/html-cuesheet-input";
import {
  createHtmlDocument,
  validHtmlDocument,
} from "../../apps/studio/src/features/html-editor/html-graphic-document";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { authoringFixture } from "./fixtures/authoring";

function fixture() {
  const { publication: native, usage } = authoringFixture();
  const document = createHtmlDocument();
  document.fields = [
    { id: "stable-title", key: "headline", label: "제목", type: "text" },
    { id: "stable-count", key: "count", label: "인원", type: "number" },
    { id: "stable-urgent", key: "urgent", label: "긴급", type: "boolean" },
    { id: "stable-photo", key: "photo", label: "사진", type: "image" },
    {
      id: "stable-category",
      key: "category",
      label: "분류",
      type: "select",
      options: ["현장", "속보"],
    },
  ];
  document.values = {
    headline: "기본",
    count: 3,
    urgent: false,
    photo: "",
    category: "현장",
  };
  document.steps = [
    { id: "intro", label: "소개" },
    { id: "detail", label: "상세" },
  ];
  const html: HtmlGraphicPublication = {
    id: "html",
    workspaceId: usage.workspaceId,
    revision: 2,
    sourceVersion: 5,
    programId: null,
    title: "HTML 속보",
    document: htmlDocumentSchema.parse(document),
    createdAt: "2026-10-05T00:00:00.000Z",
  };
  const item: HtmlCuesheetUsage = {
    schemaVersion: 1,
    kind: "html",
    workspaceId: usage.workspaceId,
    cuesheetId: usage.cuesheetId,
    id: "html-item",
    revision: 9,
    title: "이번 속보",
    parentId: usage.id,
    ref: { id: html.id, revision: html.revision },
    htmlInputs: { "stable-title": "방송 제목" },
    htmlStep: "detail",
  };
  return { native, usage, html, item };
}
describe("pinned HTML cuesheet input", () => {
  it("merges only reviewed input while retaining remote input and start step", () => {
    const { item, usage } = fixture();
    const base: CuesheetRecord = {
      cuesheet: {
        schemaVersion: 1,
        workspaceId: usage.workspaceId,
        id: usage.cuesheetId,
        revision: 5,
        structureRevision: 1,
        title: "방송",
        programId: null,
        airDate: null,
      },
      items: [usage, item],
    };
    const remote = structuredClone(base);
    remote.cuesheet.revision = 6;
    const server = remote.items[1];
    if (!server || !isCuesheetHtml(server)) throw new Error("fixture");
    server.revision++;
    server.htmlInputs["stable-count"] = 99;
    server.htmlStep = "intro";
    const draft = {
      base,
      item: {
        ...item,
        htmlInputs: { ...item.htmlInputs, "stable-title": "내 수정" },
      },
    };
    const next = reviewHtmlInput(draft, remote, ["stable-title"], false);
    expect(next?.item.htmlInputs).toEqual({
      "stable-title": "내 수정",
      "stable-count": 99,
    });
    expect(next?.item.htmlStep).toBe("intro");
    expect(next?.base).toBe(remote);
    expect(next?.item.revision).toBe(server.revision);
    expect(reviewHtmlInput(draft, remote, ["stable-count"], false)).toBeNull();
    server.ref.revision++;
    expect(reviewHtmlInput(draft, remote, ["stable-title"], false)).toBeNull();
  });
  it("maps stable input IDs to executable keys without changing the publication", () => {
    const { html, item } = fixture();
    const before = structuredClone(html);
    expect(resolveHtmlCuesheetUsage(html, item).values).toEqual({
      ...html.document.values,
      headline: "방송 제목",
    });
    expect(html).toEqual(before);
    expect(isCuesheetHtml(item)).toBe(true);
    expect(isCuesheetGraphic(item)).toBe(false);
  });
  it.each(["workspaceId", "id", "revision"] as const)(
    "rejects a publication with a different %s",
    (key) => {
      const { html, item } = fixture();
      const wrong = { ...html, [key]: key === "revision" ? 3 : "other" };
      expect(() => resolveHtmlCuesheetUsage(wrong, item)).toThrow(
        "html_publication_mismatch",
      );
    },
  );
  it.each([
    ["stable-count", "3"],
    ["stable-urgent", "true"],
    ["stable-category", "임의 분류"],
    ["stable-photo", "https://example.com/live-photo.png"],
    ["headline", "키를 ID로 사용"],
  ])("rejects invalid or unpinned input %s", (id, value) => {
    const { html, item } = fixture();
    item.htmlInputs[id as string] = value as string;
    expect(() => resolveHtmlCuesheetUsage(html, item)).toThrow();
  });
  it("rejects removed steps and native property patch envelopes", () => {
    const { html, item } = fixture();
    expect(() =>
      resolveHtmlCuesheetUsage(html, { ...item, htmlStep: "removed" }),
    ).toThrow("html_step_unknown");
    const change = { expectedRevision: 9, item };
    expect(
      saveCuesheetItemsSchema.safeParse({
        expectedStructureRevision: 1,
        changes: [change],
      }).success,
    ).toBe(true);
    expect(
      saveCuesheetItemsSchema.safeParse({
        expectedStructureRevision: 1,
        changes: [
          {
            ...change,
            fields: { expectedContextRevision: 1, data: [], overrides: [] },
          },
        ],
      }).success,
    ).toBe(false);
    expect(cuesheetItemContent(item)).toBe(
      cuesheetItemContent({ ...item, revision: 100 }),
    );
    expect(cuesheetItemContent(item)).not.toBe(
      cuesheetItemContent({ ...item, htmlStep: "intro" }),
    );
  });
  it("copies mixed bundle identities and parents while preserving pinned inputs and start step", async () => {
    const { html, item, native, usage } = fixture();
    const bundle: GraphicBundle = {
      schemaVersion: 1,
      workspaceId: usage.workspaceId,
      id: "bundle",
      revision: 1,
      title: "혼합",
      programId: null,
      designRef: null,
      slotKeys: {},
      createdAt: html.createdAt,
      items: [usage, item],
    };
    const original = structuredClone(bundle);
    const readHtmlPublication = vi.fn(async () => html);
    let id = 0;
    const copied = await prepareGraphicBundleInsertion(
      bundle,
      usage.workspaceId,
      "new-cue",
      () => `new-${++id}`,
      {
        design: null,
        readDesign: async () => {
          throw new Error("unexpected design");
        },
        readPublication: async () => native,
        readHtmlPublication,
      },
    );
    const child = copied[1];
    if (!child || !isCuesheetHtml(child)) throw new Error("HTML missing");
    expect(child.parentId).toBe(copied[0]?.id);
    expect(child.cuesheetId).toBe("new-cue");
    expect(child.ref).toEqual(item.ref);
    expect(child.htmlStep).toBe("detail");
    expect(child.htmlInputs).toEqual(item.htmlInputs);
    expect(readHtmlPublication).toHaveBeenCalledWith(item.ref);
    child.htmlInputs["stable-title"] = "독립 수정";
    expect(bundle).toEqual(original);
  });
});

it("pins typed image defaults/overrides, rejects wrong field/identity and compares copied descriptors by value", () => {
  const f = fixture();
  const image = htmlImageValueSchema.parse({
    kind: "image-asset",
    asset: {
      id: "photo",
      revision: 2,
      url: "/api/v2/workspaces/ws/assets/photo/revisions/2/content",
    },
    sha256: "a".repeat(64),
    byteLength: 80,
    width: 2,
    height: 3,
  });
  f.html.document.values.photo = image;
  expect(validHtmlDocument(f.html.document)).toBe(true);
  f.item.htmlInputs["stable-photo"] = structuredClone(image);
  const resolved = resolveHtmlCuesheetUsage(f.html, f.item);
  expect(resolved.values.photo).toEqual(image);
  expect(htmlRequiredImages(resolved.document, resolved.values)).toEqual([
    image,
  ]);
  expect(() =>
    resolveHtmlCuesheetUsage(f.html, {
      ...f.item,
      htmlInputs: { "stable-title": image },
    }),
  ).toThrow("html_field_invalid");
  expect(() =>
    resolveHtmlCuesheetUsage(f.html, {
      ...f.item,
      htmlInputs: { "stable-photo": { ...image, sha256: "b".repeat(64) } },
    }),
  ).toThrow("html_image_identity_conflict");
  const base = {
    cuesheet: { id: f.item.cuesheetId },
    items: [f.item],
  } as CuesheetRecord;
  expect(htmlChangedInputs({ base, item: structuredClone(f.item) })).toEqual(
    [],
  );
  expect(
    htmlImageValueSchema.safeParse({ ...image, width: 16384, height: 16384 })
      .success,
  ).toBe(false);
  expect(
    htmlImageValueSchema.safeParse({
      ...image,
      asset: { ...image.asset, revision: 0 },
    }).success,
  ).toBe(false);
});
