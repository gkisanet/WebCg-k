import type { CatalogRecord } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  workbenchGrid,
  workbenchImageAsset,
} from "../../apps/studio/src/connected/graphic-editor/graphic-workbench-resources";
import { gridLayout } from "../../apps/studio/src/features/grid/grid-model";
import type { StoredAsset } from "../../apps/studio/src/services/api";

const context = { workspaceId: "workspace-a", ownerId: "actor-a" };
const imageContext = {
  ...context,
  scope: "workspace" as const,
  origin: "https://studio.example.test",
};
function grid(): CatalogRecord {
  return {
    id: "actual-grid",
    workspaceId: "workspace-a",
    revision: 3,
    updatedAt: "2026-10-03T00:00:00Z",
    access: { scope: "workspace", ownerActorId: "actor-b" },
    value: {
      kind: "grid",
      title: "제작 그리드",
      description: "균등 분할",
      width: 2560,
      height: 1440,
      columns: 3,
      rows: 2,
      safePercent: 12.5,
    },
  };
}
function image(id = "actual-image"): Extract<StoredAsset, { kind: "image" }> {
  return {
    id,
    revision: 1,
    workspaceId: "workspace-a",
    name: "원본 제목",
    byteLength: 100,
    kind: "image",
    width: 1920,
    height: 1080,
    descriptor: {
      id,
      revision: 1,
      url: `/api/v2/workspaces/workspace-a/assets/${id}/revisions/1/content`,
    },
    access: {
      scope: "workspace",
      ownerActorId: "actor-b",
      workspaceUsable: true,
    },
    metadata: {
      revision: 2,
      title: "실제 편집한 제목",
      programId: "another-program",
      description: "정상 접근 가능한 프로그램별 자산",
      scope: "workspace",
      updatedAt: "2026-10-03T00:00:00Z",
    },
  };
}

describe("actual uniform-grid projection", () => {
  it("uses the stored columns, rows, dimensions and safe percentage without introducing a mockup preset", () => {
    const record = grid(),
      before = JSON.stringify(record),
      result = workbenchGrid(record, context);
    expect(result).toMatchObject({
      id: record.id,
      title: record.value.title,
      grid: {
        width: 2560,
        height: 1440,
        safe: 12.5,
        showSafe: true,
        guide: 0,
        reference: null,
      },
    });
    const layout = gridLayout(result.grid.root);
    expect(layout.areas).toHaveLength(6);
    expect(
      layout.areas.map((area) => ({
        x: area.x,
        y: area.y,
        width: area.width,
        height: area.height,
      })),
    ).toEqual([
      { x: 0, y: 0, width: 1 / 3, height: 1 / 2 },
      { x: 1 / 3, y: 0, width: 1 / 3, height: 1 / 2 },
      { x: 2 / 3, y: 0, width: 1 - 2 / 3, height: 1 / 2 },
      { x: 0, y: 1 / 2, width: 1 / 3, height: 1 / 2 },
      { x: 1 / 3, y: 1 / 2, width: 1 / 3, height: 1 / 2 },
      { x: 2 / 3, y: 1 / 2, width: 1 - 2 / 3, height: 1 / 2 },
    ]);
    expect(new Set(layout.areas.map((a) => a.node.id)).size).toBe(6);
    expect(
      layout.boundaries.map((b) => ({
        axis: b.node.axis,
        ratio: b.node.ratio,
      })),
    ).toEqual(
      expect.arrayContaining([
        { axis: "x", ratio: 1 / 3 },
        { axis: "x", ratio: 2 / 3 },
        { axis: "y", ratio: 1 / 2 },
      ]),
    );
    const first = layout.areas[0];
    if (!first) throw new Error("missing grid cell");
    first.node.name = "화면에서만 변경";
    expect(JSON.stringify(record)).toBe(before);
  });
  it("preserves a one-cell full layout and zero safe inset even when the title sounds like a lower-third preset", () => {
    const record = grid();
    if (record.value.kind !== "grid") throw Error("grid");
    Object.assign(record.value, {
      title: "하단 자막",
      columns: 1,
      rows: 1,
      safePercent: 0,
      width: 64,
      height: 8192,
    });
    const result = workbenchGrid(record, context),
      layout = gridLayout(result.grid.root);
    expect(layout.areas).toHaveLength(1);
    expect(layout.areas[0]).toMatchObject({ x: 0, y: 0, width: 1, height: 1 });
    expect(layout.boundaries).toHaveLength(0);
    expect(result.grid).toMatchObject({ width: 64, height: 8192, safe: 0 });
  });
  it("keeps every cell of the supported catalog maximum instead of silently truncating the guide", () => {
    const record = grid();
    if (record.value.kind !== "grid") throw Error("grid");
    record.value.columns = 64;
    record.value.rows = 64;
    const result = workbenchGrid(record, context);
    if (result.grid.root.kind !== "layout") throw Error("layout");
    expect(result.grid.root.cells).toHaveLength(4096);
    expect(result.grid.root.cells.at(-1)).toMatchObject({
      x: 63 / 64,
      y: 63 / 64,
      width: 1 / 64,
      height: 1 / 64,
    });
  });
  it.each([
    { columns: 0 },
    { rows: 65 },
    { safePercent: 46 },
    { columns: 2.5 },
    { cells: [] },
  ])(
    "rejects unavailable catalog geometry rather than inventing an editable layout: %j",
    (patch) => {
      const record = grid();
      Object.assign(record.value, patch);
      expect(() => workbenchGrid(record, context)).toThrow();
    },
  );
  it("allows readable personal guides as editor-only aids and rejects other actors' private or foreign-workspace guides", () => {
    const record = grid();
    record.access = { scope: "private", ownerActorId: "actor-a" };
    expect(workbenchGrid(record, context).id).toBe(record.id);
    record.access.ownerActorId = "actor-b";
    expect(() => workbenchGrid(record, context)).toThrow(
      "invalid_workbench_grid",
    );
    record.access = { scope: "workspace", ownerActorId: null };
    record.workspaceId = "workspace-other";
    expect(() => workbenchGrid(record, context)).toThrow(
      "invalid_workbench_grid",
    );
  });
  it("rejects an HTML catalog record and an invalid record revision", () => {
    const record = grid();
    record.value = {
      kind: "html",
      title: "다른 도구",
      description: "",
      width: 1920,
      height: 1080,
      html: "<div/>",
    };
    expect(() => workbenchGrid(record, context)).toThrow();
    const stale = grid();
    stale.revision = 0;
    expect(() => workbenchGrid(stale, context)).toThrow(
      "invalid_workbench_grid",
    );
  });
});

describe("actual image-library access projection", () => {
  it("uses the actual metadata title and canonical output URL without treating another program as another permission scope", () => {
    const asset = image(),
      before = JSON.stringify(asset);
    expect(workbenchImageAsset(asset, imageContext)).toEqual({
      name: "실제 편집한 제목",
      source: asset.descriptor.url,
    });
    expect(JSON.stringify(asset)).toBe(before);
  });
  it("allows an actor's unshared private photo in a private draft and rejects it from a team draft", () => {
    const asset = image();
    asset.access = {
      scope: "private",
      ownerActorId: "actor-a",
      workspaceUsable: false,
    };
    expect(
      workbenchImageAsset(asset, { ...imageContext, scope: "private" }).source,
    ).toBe(asset.descriptor.url);
    expect(() => workbenchImageAsset(asset, imageContext)).toThrow(
      "invalid_workbench_image",
    );
    asset.access.ownerActorId = "actor-b";
    expect(() =>
      workbenchImageAsset(asset, { ...imageContext, scope: "private" }),
    ).toThrow("invalid_workbench_image");
  });
  it("uses a published private output grant without exposing or inventing its raw-original URL", () => {
    const asset = image();
    asset.access = {
      scope: "private",
      ownerActorId: "actor-b",
      workspaceUsable: true,
    };
    asset.original = {
      fileName: "original.jpg",
      mimeType: "image/jpeg",
      byteLength: 100,
      sha256: "a".repeat(64),
      width: 8000,
      height: 5000,
      url: "/raw-original-not-in-the-card",
    };
    expect(workbenchImageAsset(asset, imageContext)).toEqual({
      name: "실제 편집한 제목",
      source: asset.descriptor.url,
    });
    expect(Object.keys(workbenchImageAsset(asset, imageContext))).toEqual([
      "name",
      "source",
    ]);
  });
  it("rejects cross-workspace, foreign-origin and forged descriptor identities", () => {
    const foreign = image();
    foreign.workspaceId = "workspace-other";
    expect(() => workbenchImageAsset(foreign, imageContext)).toThrow(
      "invalid_workbench_image",
    );
    const external = image();
    external.descriptor.url = "https://foreign.example/portrait.png";
    expect(() => workbenchImageAsset(external, imageContext)).toThrow();
    const forged = image();
    forged.descriptor.id = "another-image";
    expect(() => workbenchImageAsset(forged, imageContext)).toThrow(
      "invalid_workbench_image",
    );
    const wrongRevision = image();
    wrongRevision.descriptor.url = wrongRevision.descriptor.url.replace(
      "/revisions/1/",
      "/revisions/2/",
    );
    expect(() => workbenchImageAsset(wrongRevision, imageContext)).toThrow(
      "invalid_workbench_image",
    );
  });
  it("retains equal actual titles for different photographs without manufacturing unique names", () => {
    const first = image("first"),
      second = image("second");
    const a = workbenchImageAsset(first, imageContext),
      b = workbenchImageAsset(second, imageContext);
    expect(a.name).toBe(b.name);
    expect(a.source).not.toBe(b.source);
    delete first.metadata;
    expect(workbenchImageAsset(first, imageContext).name).toBe("원본 제목");
  });
});
