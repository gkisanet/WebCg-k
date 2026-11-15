import {
  bundleInsertionSources,
  bundleSlotKeys,
  type GraphicBundle,
  type HtmlCuesheetUsage,
  htmlPublicationSchema,
  isCuesheetHtml,
  type ProgramDesignRelease,
  prepareGraphicBundleInsertion,
} from "@webcg/contracts";
import { expect, it, vi } from "vitest";
import {
  bundleReleasePages,
  sectionBundleRoles,
} from "../../apps/studio/src/connected/bundles/bundle-design";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import type {
  CuesheetRecord,
  GraphicApi,
} from "../../apps/studio/src/services/api";
import { authoringFixture } from "./fixtures/authoring";

function fixture() {
  const { publication, usage } = authoringFixture();
  const document = createHtmlDocument();
  document.fields = [
    { id: "old-title", key: "headline", label: "제목", type: "text" },
    { id: "old-count", key: "count", label: "수", type: "number" },
    { id: "old-photo", key: "photo", label: "사진", type: "image" },
  ];
  document.values = { headline: "기본", count: 0, photo: "" };
  const html = htmlPublicationSchema.parse({
    id: "html",
    workspaceId: usage.workspaceId,
    revision: 1,
    sourceVersion: 1,
    programId: "weekend",
    title: "HTML",
    document,
    createdAt: "2026-10-06T00:00:00.000Z",
  });
  const next = structuredClone(html);
  next.id = "new-html";
  for (const field of next.document.fields)
    field.id = field.id.replace("old-", "new-");
  next.document.steps = [{ id: "new-stage", label: "새 단계" }];
  const photo = {
    kind: "image-asset" as const,
    asset: { id: "photo", revision: 1, url: "/photo" },
    sha256: "a".repeat(64),
    byteLength: 100,
    width: 640,
    height: 360,
  };
  const item: HtmlCuesheetUsage = {
    schemaVersion: 1,
    kind: "html",
    workspaceId: usage.workspaceId,
    cuesheetId: usage.cuesheetId,
    id: "html-child",
    revision: 1,
    title: "HTML 자식",
    parentId: usage.id,
    ref: { id: html.id, revision: 1 },
    htmlInputs: {
      "old-title": "현재 문구",
      "old-count": 3,
      "old-photo": photo,
    },
    htmlStep: html.document.steps[0]?.id ?? "",
  };
  const free = { ...structuredClone(item), id: "free-html", parentId: null };
  const source: ProgramDesignRelease = {
    id: "source",
    revision: 1,
    programId: "weekend",
    title: "원래",
    mappings: [
      {
        key: "native",
        title: "정적",
        graphicId: publication.definition.id,
        revision: publication.definition.revision,
      },
      {
        key: "html",
        kind: "html",
        title: "HTML",
        graphicId: html.id,
        revision: 1,
        fieldBindings: {
          "old-title": "title",
          "old-count": "count",
          "old-photo": "photo",
        },
      },
    ],
  };
  const target: ProgramDesignRelease = {
    ...structuredClone(source),
    id: "target",
    mappings: [
      source.mappings[0] ?? {
        key: "native",
        title: "정적",
        graphicId: publication.definition.id,
        revision: 1,
      },
      {
        key: "html",
        kind: "html",
        title: "HTML",
        graphicId: next.id,
        revision: 1,
        htmlStep: "new-stage",
        fieldBindings: {
          "new-title": "title",
          "new-count": "count",
          "new-photo": "photo",
        },
      },
    ],
  };
  const bundle: GraphicBundle = {
    schemaVersion: 1,
    id: "bundle",
    workspaceId: usage.workspaceId,
    title: "혼합 묶음",
    revision: 1,
    programId: "weekend",
    designRef: { id: source.id, revision: 1 },
    slotKeys: { [usage.id]: "native", [item.id]: "html" },
    items: [usage, item, free],
    createdAt: "2026-10-06T00:00:00.000Z",
  };
  let counter = 0;
  const nextId = vi.fn(() => `fresh-${++counter}`);
  const options = {
    design: target,
    readDesign: vi.fn(async () => source),
    readPublication: vi.fn(async () => publication),
    readHtmlPublication: vi.fn(async (ref: { id: string }) =>
      ref.id === next.id ? next : html,
    ),
  };
  const insert = () =>
    prepareGraphicBundleInsertion(
      bundle,
      usage.workspaceId,
      "target-cue",
      nextId,
      options,
    );
  return {
    publication,
    usage,
    html,
    next,
    item,
    source,
    target,
    bundle,
    nextId,
    options,
    insert,
  };
}
it("prepares a mixed bundle losslessly and keeps role provenance separate from free HTML", async () => {
  const f = fixture(),
    original = structuredClone(f.bundle);
  const first = await f.insert(),
    second = await f.insert();
  const child = first.find(isCuesheetHtml);
  if (!child) throw Error("missing fixture child");
  expect(child.ref.id).toBe(f.next.id);
  expect(child.htmlStep).toBe("new-stage");
  expect(child.htmlInputs).toEqual({
    "new-title": "현재 문구",
    "new-count": 3,
    "new-photo": f.item.htmlInputs["old-photo"],
  });
  expect(child.parentId).toBe(first[0]?.id);
  expect(first[2]).toMatchObject({
    ref: f.item.ref,
    htmlStep: f.item.htmlStep,
    htmlInputs: f.item.htmlInputs,
  });
  expect(new Set([...first, ...second].map((i) => i.id)).size).toBe(6);
  expect(f.bundle).toEqual(original);
  expect(bundleInsertionSources(f.bundle, first, f.target)).toEqual({
    [first[0]?.id ?? ""]: {
      programId: "weekend",
      design: { id: "target", revision: 1 },
    },
    [child.id]: { programId: "weekend", design: { id: "target", revision: 1 } },
    [first[2]?.id ?? ""]: null,
  });
});
it("rejects missing steps, wrong types, namespaces and foreign publications before issuing IDs", async () => {
  for (const fault of ["step", "type", "kind", "workspace", "source-role"]) {
    const f = fixture();
    const mapping = f.target.mappings[1];
    if (!mapping) throw Error("missing mapping");
    if (fault === "step") delete mapping.htmlStep;
    if (fault === "type") {
      const field = f.next.document.fields[0];
      if (field) field.type = "number";
    }
    if (fault === "kind") delete mapping.kind;
    if (fault === "workspace") f.next.workspaceId = "foreign";
    if (fault === "source-role") {
      const field = f.source.mappings[1];
      if (field) field.graphicId = "wrong";
    }
    await expect(f.insert()).rejects.toThrow();
    expect(f.nextId).not.toHaveBeenCalled();
  }
});
it("does not assign roles to mixed, explicitly free, ambiguous or wrong-format items", () => {
  const f = fixture();
  const current: CuesheetRecord = {
    cuesheet: {
      schemaVersion: 1,
      id: f.usage.cuesheetId,
      workspaceId: f.usage.workspaceId,
      title: "회차",
      revision: 1,
      airDate: null,
      programId: "weekend",
      designRef: { id: "source", revision: 1 },
      designSourceRefs: { [f.item.id]: null },
      designExcludedItemIds: ["free-html"],
    },
    items: f.bundle.items,
  };
  expect(sectionBundleRoles(current, current.items, f.source)).toEqual({
    [f.usage.id]: "native",
  });
  current.cuesheet.designSourceRefs = {
    [f.item.id]: {
      programId: "weekend",
      design: { id: "earlier", revision: 1 },
    },
  };
  expect(sectionBundleRoles(current, current.items, f.source)).toEqual({
    [f.usage.id]: "native",
  });
  const htmlMapping = f.source.mappings[1];
  if (!htmlMapping) throw Error("missing mapping");
  f.source.mappings.push({ ...htmlMapping, key: "ambiguous" });
  expect(bundleSlotKeys([f.item], "weekend", f.source)).toEqual({});
  expect(bundleSlotKeys([f.item], "other", f.source)).toEqual({});
});
it("preserves template emptiness and source references when no target theme is selected", async () => {
  const f = fixture();
  f.bundle.items = f.bundle.items.map((i) =>
    isCuesheetHtml(i) ? { ...i, htmlInputs: {} } : i,
  );
  const items = await prepareGraphicBundleInsertion(
    f.bundle,
    f.usage.workspaceId,
    "another-program",
    f.nextId,
    { ...f.options, design: null },
  );
  expect(items[1]).toMatchObject({
    ref: f.item.ref,
    htmlInputs: {},
    htmlStep: f.item.htmlStep,
  });
  expect(
    bundleInsertionSources(f.bundle, items, null)[items[1]?.id ?? ""],
  ).toEqual({ programId: "weekend", design: { id: "source", revision: 1 } });
});

it("reads immutable bundle history in descending pages and rejects untrusted cursors or identities", async () => {
  const { bundle } = fixture();
  const signal = new AbortController().signal;
  const read = async (pages: unknown[]) => {
    const request = vi.fn(async () => pages.shift());
    const api = {
      workspace: bundle.workspaceId,
      request,
    } as unknown as GraphicApi;
    const result = await bundleReleasePages(api, bundle.id, signal);
    return { result, request };
  };
  const first = { ...bundle, revision: 2 };
  const { result, request } = await read([
    { items: [first], nextCursor: 2 },
    { items: [bundle], nextCursor: null },
  ]);
  expect(result).toEqual([first, bundle]);
  expect(request.mock.calls).toHaveLength(2);
  for (const pages of [
    [{ items: [first], nextCursor: 3 }],
    [{ items: [], nextCursor: 1 }],
    [{ items: [{ ...bundle, workspaceId: "other" }], nextCursor: null }],
    [{ items: [{ ...bundle, id: "other" }], nextCursor: null }],
    [
      { items: [first], nextCursor: 2 },
      { items: [first], nextCursor: null },
    ],
  ])
    await expect(read(pages)).rejects.toThrow();
});
