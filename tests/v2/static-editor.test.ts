import {
  canonicalJson,
  compileStaticEditor,
  parseGraphicDraft,
  parseGraphicPublication,
  prepareGraphicPublication,
  RUNTIME_VERSION,
  resolveSceneData,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  combineGraphicElements,
  releaseGraphicCompound,
} from "../../apps/studio/src/features/graphic-editor/graphic-boolean";
import {
  groupGraphicElements,
  newGraphicElement,
  ungroupGraphicElements,
} from "../../apps/studio/src/features/graphic-editor/graphic-document";
import { authoringFixture } from "./fixtures/authoring";
import { staticEditorFixture } from "./fixtures/static-editor";

function present<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("missing fixture");
  return value;
}

describe("reviewed static editor source and output", () => {
  it("saves every editable property and freezes it in the publication", () => {
    const { draft, source } = staticEditorFixture();
    const before = canonicalJson(draft);
    const saved = parseGraphicDraft(JSON.parse(before));
    const publication = parseGraphicPublication(
      prepareGraphicPublication(saved, 1, 1),
    );
    expect(saved.editorSource).toEqual(source);
    expect(publication.definition.editorSource).toEqual(source);
    expect(publication.definition.base).toEqual(draft.scene);
    const picture = draft.scene.elements.find(
      (n) => n.type === "image" && n.id === "photo",
    );
    if (picture?.type !== "image") throw new Error("picture fixture required");
    expect(picture?.appearance?.imageAdjust).toEqual({
      brightness: 12,
      contrast: 8,
      saturation: -20,
    });
    const hidden = draft.scene.elements.find((n) => n.id === "rule");
    expect(hidden?.opacity).toBe(0);
    const name = draft.scene.elements.find(
      (n) => n.type === "text" && n.id === "name",
    );
    if (name?.type !== "text") throw new Error("name fixture required");
    expect(name?.appearance?.text).toEqual({
      mode: "shrink",
      minimum: 48,
      maxLines: 1,
      trackingPercent: 8,
      leadingPercent: 155,
    });
    present(source.document.elements[0]).name = "수정한 제작 원본";
    expect(
      publication.definition.editorSource?.document.elements[0]?.name,
    ).not.toBe("수정한 제작 원본");
    expect(canonicalJson(saved)).toBe(before);
  });

  it.each(["scene", "editorSource"] as const)(
    "rejects unrelated %s instead of saving different output",
    (target) => {
      const { draft } = staticEditorFixture();
      if (target === "scene") present(draft.scene.elements[0]).x += 20;
      else
        present(present(draft.editorSource).document.elements[0]).color =
          "#123456";
      expect(() => parseGraphicDraft(draft)).toThrow(/편집 원본과 출력 문서/);
    },
  );

  it("preserves both unentered node seeds and synchronizes one explicit shared field", () => {
    const { draft, source } = staticEditorFixture();
    const name = present(source.document.elements.find((n) => n.id === "name"));
    source.document.elements.push({
      ...structuredClone(name),
      id: "repeat-name",
      y: 700,
      text: "개별 제작 기본 문구",
    });
    const document = compileStaticEditor(source, draft.scene);
    const input = {
      document,
      data: { revision: 1, values: {} },
      output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    };
    const initial = resolveSceneData(input);
    expect(initial.text.get("name")).toBe("김민서");
    expect(initial.text.get("repeat-name")).toBe("개별 제작 기본 문구");
    const changed = resolveSceneData({
      ...input,
      data: { revision: 2, values: { headline: "긴급 수정" } },
    });
    expect(changed.text.get("name")).toBe("긴급 수정");
    expect(changed.text.get("repeat-name")).toBe("긴급 수정");
    expect(source.document.elements.at(-1)?.text).toBe("개별 제작 기본 문구");
  });

  it("retains compound originals, stack anchors and grouping through save, ungroup and release", () => {
    const { draft, source } = staticEditorFixture();
    const a = {
      ...newGraphicElement("rect"),
      id: "shape-a",
      x: 250,
      y: 80,
      width: 160,
      height: 140,
      rotation: 16,
      radius: 25,
    };
    const b = {
      ...newGraphicElement("rect"),
      id: "shape-b",
      x: 300,
      y: 130,
      width: 120,
      height: 90,
      radius: 12,
    };
    const withShapes = staticEditorSourceSchema.parse({
      ...source,
      document: {
        ...source.document,
        elements: [...source.document.elements, a, b],
      },
    }).document;
    const grouped = groupGraphicElements(withShapes, [a.id, b.id]);
    const combined = combineGraphicElements(
      grouped,
      [a.id, b.id],
      "subtract",
      a.id,
    );
    const document = ungroupGraphicElements(combined.doc, [combined.id]);
    const next = staticEditorSourceSchema.parse({ ...source, document });
    const scene = compileStaticEditor(next, draft.scene);
    const stored = parseGraphicDraft({
      ...draft,
      editorSource: next,
      scene,
      elementMetadata: document.elements.map((n) => ({
        nodeId: n.id,
        label: n.name,
        locked: n.locked,
      })),
    });
    const reopened = JSON.parse(
      JSON.stringify(present(stored.editorSource).document),
    );
    expect(reopened).toEqual(document);
    const shape = present(scene.elements.at(-1));
    if (shape.type !== "rect") throw new Error("compound fixture required");
    expect(shape.appearance?.rings?.length).toBeGreaterThan(0);
    const released = releaseGraphicCompound(reopened, combined.id);
    expect(released.doc.elements.find((n) => n.id === a.id)).toMatchObject({
      width: a.width,
      height: a.height,
      radius: a.radius,
      rotation: a.rotation,
    });
    expect(released.doc.elements.find((n) => n.id === a.id)?.x).toBeCloseTo(
      a.x,
      7,
    );
    expect(released.doc.elements.find((n) => n.id === b.id)?.y).toBeCloseTo(
      b.y,
      7,
    );
  });

  it("uses registered family faces and rejects missing or wrong-weight bindings", () => {
    const { draft, source } = staticEditorFixture();
    present(source.fonts[0]).weight = 700;
    expect(() => compileStaticEditor(source, draft.scene)).toThrow();
    source.fonts = [];
    expect(() => compileStaticEditor(source, draft.scene)).toThrow(
      /editor_font_unresolved/,
    );
  });

  it("rejects different layer names/locks and bounds curve work before clipping", () => {
    const { draft } = staticEditorFixture();
    present(draft.elementMetadata[0]).locked = true;
    expect(() => parseGraphicDraft(draft)).toThrow(/이름·잠금/);
    const shape = {
      ...newGraphicElement("rect"),
      width: 1_000_000,
      height: 1_000_000,
      radius: 500_000,
    };
    const source = {
      schemaVersion: 1,
      fonts: [],
      document: {
        width: 1920,
        height: 1080,
        groups: [],
        elements: [
          {
            ...shape,
            id: "compound",
            compound: {
              operation: "union",
              baseId: "source-0",
              width: shape.width,
              height: shape.height,
              sources: Array.from({ length: 20 }, (_, i) => ({
                node: { ...shape, id: `source-${i}` },
              })),
            },
          },
        ],
      },
    };
    expect(() =>
      compileStaticEditor(source, { ...draft.scene, fonts: [], assets: [] }),
    ).toThrow(/geometry_budget/);
  });

  it("resolves only persisted image descriptors and preserves an explicit empty picture", () => {
    const { draft, source } = staticEditorFixture();
    const node = present(
      source.document.elements.find((n) => n.type === "image"),
    );
    node.source = "blob:expired-local-tab";
    expect(() => compileStaticEditor(source, draft.scene)).toThrow(
      /editor_image_unresolved/,
    );
    node.source = "";
    expect(() => compileStaticEditor(source, draft.scene)).toThrow(
      /editor_image_unresolved/,
    );
    const transparent = {
      id: "transparent",
      revision: 1,
      url: "/local/transparent.png",
    };
    source.emptyImage = { id: transparent.id, revision: 1 };
    const scene = compileStaticEditor(source, {
      ...draft.scene,
      assets: [...draft.scene.assets, transparent],
    });
    expect(scene.elements.find((n) => n.id === node.id)).toMatchObject({
      source: { type: "asset", asset: source.emptyImage },
    });
    expect(source.document.elements.find((n) => n.id === node.id)?.source).toBe(
      "",
    );
  });

  it("retains old Scene-only drafts and rejects malformed source without truncating it", () => {
    const { draft } = authoringFixture();
    expect(parseGraphicDraft(draft).editorSource).toBeUndefined();
    const { source } = staticEditorFixture();
    const invalid = { ...source, script: "not editable data" };
    expect(() => staticEditorSourceSchema.parse(invalid)).toThrow();
    source.document.elements.push(
      structuredClone(present(source.document.elements[0])),
    );
    expect(() => staticEditorSourceSchema.parse(source)).toThrow(/ID 중복/);
  });
});
