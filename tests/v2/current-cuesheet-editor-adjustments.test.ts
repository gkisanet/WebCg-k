import {
  applyEditorOverrides,
  compileStaticEditor,
  type EditorOverrideValue,
  formatEditorTextRange,
  type GraphicUsage,
  materializeGraphicUsage,
  prepareGraphicPublication,
  RUNTIME_VERSION,
  staticEditorNodeLocked,
  staticEditorProperties,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  displayEditorAdjustment,
  editorAdjustedUsage,
  editorAdjustmentAllowed,
  editorAdjustmentFontOptions,
  editorAdjustmentModel,
  editorAdjustmentPatch,
  editorAdjustmentReset,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-editor-adjustments";
import {
  staticEditorOverrideFixture,
  staticOverrideValues,
} from "./fixtures/static-editor-overrides";

type Fixture = ReturnType<typeof staticEditorOverrideFixture>;
function fixture(change?: (value: Fixture) => void) {
  const value = staticEditorOverrideFixture();
  change?.(value);
  value.draft.editorSource = value.source;
  value.draft.scene = compileStaticEditor(value.source, value.draft.scene);
  value.draft.elementMetadata = value.source.document.elements.map((node) => ({
    nodeId: node.id,
    label: node.name,
    locked: staticEditorNodeLocked(value.source.document, node),
  }));
  const publication = prepareGraphicPublication(value.draft, 1, 1);
  const item: GraphicUsage = {
    schemaVersion: 1,
    workspaceId: publication.workspaceId,
    cuesheetId: "editor-cue",
    id: "editor-item",
    revision: 1,
    title: "정적 보정 검사",
    parentId: null,
    instance: {
      ...value.request.instance,
      definitionRef: { id: publication.definition.id, revision: 1 },
    },
    data: { revision: 1, values: {} },
  };
  return { ...value, publication, item };
}
function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("fixture reference");
  return value;
}

function booleanBlackFixture() {
  return fixture((v) => {
    const seed = required(
      v.draft.scene.fonts.find((font) => font.weight === 400),
    );
    const black = {
      ...seed,
      id: "frozen-black-400",
      weight: 400,
      url: "/BlackHanSans-Regular.woff2",
    };
    v.draft.scene.fonts.push(black);
    v.source.fonts.push({
      family: "black",
      weight: 400,
      font: { id: black.id, revision: black.revision },
    });
    const node = required(
      v.source.document.elements.find((node) => node.id === "name"),
    );
    node.fontFamily = "black";
    node.fontWeight = 400;
    node.bold = false;
    node.exposed = node.exposed?.filter(
      (property) => property !== "fontWeight",
    );
    v.draft.editorExposedProperties = v.draft.editorExposedProperties?.filter(
      (target) => target.nodeId !== node.id || target.property !== "fontWeight",
    );
  });
}

function booleanMediumFixture() {
  return fixture((v) => {
    const seed = required(
      v.draft.scene.fonts.find((font) => font.weight === 400),
    );
    for (const weight of [400, 500, 700] as const) {
      const face = {
        ...seed,
        id: `frozen-pretendard-${weight}`,
        weight,
        url: `/Pretendard-${weight}.woff2`,
      };
      v.draft.scene.fonts.push(face);
      v.source.fonts.push({
        family: "pretendard",
        weight,
        font: { id: face.id, revision: face.revision },
      });
    }
    const node = required(
      v.source.document.elements.find((node) => node.id === "name"),
    );
    node.fontWeight = 500;
    node.bold = false;
    node.exposed = node.exposed?.filter(
      (property) => property !== "fontWeight",
    );
    v.draft.editorExposedProperties = v.draft.editorExposedProperties?.filter(
      (target) => target.nodeId !== node.id || target.property !== "fontWeight",
    );
  });
}

describe("pinned static cue adjustments", () => {
  it("keeps partial formatting on the current broadcast text through JSON, typing, reset and output", () => {
    const { publication, item } = fixture();
    const before = structuredClone(publication);
    item.data.values.headline = "긴급 김민서";
    item.data.values.job = "기자";
    const formatting = formatEditorTextRange("긴급 김민서", null, 3, 4, {
      color: "#ff000080",
      underline: true,
      highlight: "#ffe58a",
      font: { family: "suit", weight: 400 },
    });
    const next = editorAdjustedUsage(
      item,
      editorAdjustmentPatch(publication, item, ["name"], {
        textFormatting: formatting,
      }),
    );
    const reopened: GraphicUsage = JSON.parse(JSON.stringify(next));
    expect(reopened.instance.editorOverrides?.["name.textFormatting"]).toEqual(
      formatting,
    );
    expect(
      editorAdjustmentModel(publication, reopened).document?.elements.find(
        (node) => node.id === "name",
      ),
    ).toMatchObject({ text: "긴급 김민서", textFormatting: formatting });
    reopened.data.values.headline = "추가 긴급 김민서";
    const model = editorAdjustmentModel(publication, reopened);
    expect(model.error).toBe("");
    expect(
      model.document?.elements.find((node) => node.id === "name")
        ?.textFormatting?.runs[0],
    ).toMatchObject({ start: 6, end: 7 });
    const rendered = materializeGraphicUsage({
      schemaVersion: 1,
      publication,
      usage: reopened,
      dataAssets: {
        schemaVersion: 1,
        workspaceId: item.workspaceId,
        assets: [],
        assetFamilies: [],
      },
      output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    });
    expect(
      rendered.input.document.elements
        .flatMap((node) => (node.type === "group" ? node.children : [node]))
        .find((node) => node.id === "name"),
    ).toMatchObject({
      textFormatting: {
        sourceText: "추가 긴급 김민서",
        runs: [{ start: 6, end: 7, style: { color: "#ff000080" } }],
      },
    });
    const reset = editorAdjustedUsage(
      reopened,
      editorAdjustmentReset(publication, reopened),
    );
    expect(reset.instance.editorOverrides).toEqual({});
    expect(reset.data).toEqual(reopened.data);
    expect(publication).toEqual(before);
  });

  it("rejects partial formatting for locked, unpublished, non-text nodes and unfrozen fonts", () => {
    const { publication, item } = fixture();
    const formatting = formatEditorTextRange("김민서", null, 0, 1, {
      font: { family: "black", weight: 400 },
    });
    expect(() =>
      editorAdjustmentPatch(publication, item, ["name"], {
        textFormatting: formatting,
      }),
    ).toThrow(/editor_font_unresolved/);
    expect(() =>
      editorAdjustmentPatch(publication, item, ["photo"], {
        textFormatting: formatting,
      }),
    ).toThrow();
    const missing = structuredClone(publication);
    missing.definition.editorExposedProperties =
      missing.definition.editorExposedProperties?.filter(
        (p) => p.property !== "textFormatting",
      );
    expect(() =>
      editorAdjustmentPatch(missing, item, ["name"], {
        textFormatting: formatting,
      }),
    ).toThrow(/unknown/);
    const locked = fixture((v) => {
      const node = v.source.document.elements.find((n) => n.id === "name");
      if (node) node.locked = true;
    });
    expect(() =>
      editorAdjustmentPatch(locked.publication, locked.item, ["name"], {
        textFormatting: null,
      }),
    ).toThrow(/locked/);
  });
  it.each(staticEditorProperties)(
    "writes %s using the real published ID and editor units",
    (property) => {
      const { publication, item } = fixture();
      const target = required(
        publication.definition.editorExposedProperties?.find(
          (p) => p.property === property,
        ),
      );
      const before = structuredClone({ publication, item });
      const value =
        property === "minFontSize" ? 20 : staticOverrideValues[property];
      const delta = editorAdjustmentPatch(publication, item, [target.nodeId], {
        [property]: value,
      });
      const next = editorAdjustedUsage(item, delta);
      const source = applyEditorOverrides(
        required(publication.definition.editorSource),
        publication.definition.editorExposedProperties ?? [],
        next.instance.editorOverrides ?? {},
      );
      expect(
        source.document.elements.find((n) => n.id === target.nodeId)?.[
          property
        ],
      ).toEqual(value);
      expect(Object.keys(delta.editorOverrides ?? {})).toEqual([target.id]);
      expect(next.instance.overrides).toEqual(item.instance.overrides);
      expect(next.data).toEqual(item.data);
      expect({ publication, item }).toEqual(before);
    },
  );

  it("refuses unpublished or structural fields rather than inventing public IDs", () => {
    const { publication, item } = fixture((v) => {
      v.draft.editorExposedProperties = v.draft.editorExposedProperties?.filter(
        (p) => p.property !== "color",
      );
      for (const n of v.source.document.elements)
        n.exposed = n.exposed?.filter((key) => key !== "color");
    });
    const model = editorAdjustmentModel(publication, item);
    expect(model.error).toBe("");
    expect(editorAdjustmentAllowed(model, ["name"], "fill")).toBe(true);
    expect(editorAdjustmentAllowed(model, ["name"], "color")).toBe(false);
    expect(() =>
      editorAdjustmentPatch(publication, item, ["name"], { color: "#abcdef" }),
    ).toThrow("unknown");
    expect(() =>
      editorAdjustmentPatch(publication, item, ["name"], { text: "원본 변경" }),
    ).toThrow("structure");
    expect(() =>
      editorAdjustmentPatch(publication, item, ["name"], { hidden: true }),
    ).toThrow("structure");
    expect(() =>
      editorAdjustmentPatch(publication, item, ["name"], {
        source: "/fabricated.png",
      }),
    ).toThrow("structure");
    expect(() =>
      editorAdjustmentPatch(publication, item, ["name"], { opacity: 101 }),
    ).toThrow();
    expect(() =>
      editorAdjustmentPatch(publication, item, ["name"], {
        textFit: "wrap",
        fontSize: 12,
        minFontSize: 20,
      }),
    ).toThrow("text_fit");
  });

  it("inherits nested group locks and never enables a locked mixed selection", () => {
    const { publication, item, source } = fixture((v) => {
      const parent = required(v.source.document.groups[0]);
      v.source.document.groups.push({
        id: "locked-outer",
        name: "잠긴 상위",
        locked: true,
      });
      parent.groupId = "locked-outer";
    });
    const model = editorAdjustmentModel(publication, item);
    expect(model.error).toBe("");
    const target = required(
      model.targets.find(
        (p) => p.nodeId === "name" && p.property === "opacity",
      ),
    );
    const unlocked = required(
      source.document.elements.find((n) => n.type === "rect" && !n.locked),
    );
    expect(target.locked).toBe(true);
    expect(editorAdjustmentAllowed(model, ["name"], "opacity")).toBe(false);
    expect(
      editorAdjustmentAllowed(model, [unlocked.id, "name"], "opacity"),
    ).toBe(false);
    expect(() =>
      editorAdjustmentPatch(publication, item, ["name"], { opacity: 50 }),
    ).toThrow("locked");
  });

  it("requires atomic proportional compound dimensions and forbids radius", () => {
    let id = "";
    const { publication, item, source } = fixture((v) => {
      const node = required(
        v.source.document.elements.find((n) => n.type === "rect" && !n.locked),
      );
      id = node.id;
      node.compound = {
        operation: "union",
        baseId: "compound-a",
        width: node.width,
        height: node.height,
        sources: [
          { node: { ...structuredClone(node), id: "compound-a", x: 0, y: 0 } },
          { node: { ...structuredClone(node), id: "compound-b", x: 10, y: 0 } },
        ],
      };
    });
    const node = required(source.document.elements.find((n) => n.id === id));
    expect(
      editorAdjustmentAllowed(
        editorAdjustmentModel(publication, item),
        [id],
        "width",
      ),
    ).toBe(true);
    expect(
      editorAdjustmentAllowed(
        editorAdjustmentModel(publication, item),
        [id],
        "radius",
      ),
    ).toBe(false);
    expect(() =>
      editorAdjustmentPatch(publication, item, [id], { width: node.width * 2 }),
    ).toThrow("compound");
    expect(() =>
      editorAdjustmentPatch(publication, item, [id], { radius: 20 }),
    ).toThrow("compound");
    const delta = editorAdjustmentPatch(publication, item, [id], {
      width: node.width * 2,
      height: node.height * 2,
    });
    expect(Object.keys(delta.editorOverrides ?? {})).toHaveLength(2);
    expect(
      editorAdjustmentModel(publication, editorAdjustedUsage(item, delta))
        .error,
    ).toBe("");
  });

  it("keeps native opacity in 0..1 and editor opacity in percent when resetting one node", () => {
    const { publication, item } = fixture((v) => {
      const image = required(
        v.source.document.elements.find((n) => n.type === "image"),
      );
      v.draft.exposedProperties = [
        { id: "native-alpha", nodeId: image.id, property: "opacity" },
      ];
      v.draft.editorExposedProperties = v.draft.editorExposedProperties?.filter(
        (p) => p.nodeId !== image.id || p.property !== "opacity",
      );
    });
    item.instance.overrides = { "native-alpha": 0.25 };
    item.instance.editorOverrides = { "name.opacity": 70 };
    const next = editorAdjustedUsage(
      item,
      editorAdjustmentReset(publication, item, ["name"]),
    );
    expect(next.instance.overrides).toEqual({ "native-alpha": 0.25 });
    expect(next.instance.editorOverrides).toEqual({});
    const all = editorAdjustmentReset(publication, item);
    expect(all).toEqual({
      overrides: { "native-alpha": undefined },
      editorOverrides: { "name.opacity": undefined },
    });
    expect(editorAdjustedUsage(item, all).instance.overrides).toEqual({});
    expect(item.instance.editorOverrides).toEqual({ "name.opacity": 70 });
  });

  it("preserves arbitrary own IDs including constructor and __proto__ on write and reset", () => {
    for (const id of ["constructor", "__proto__"]) {
      const { publication, item } = fixture((v) => {
        required(
          v.draft.editorExposedProperties?.find(
            (p) => p.nodeId === "name" && p.property === "opacity",
          ),
        ).id = id;
      });
      const delta = editorAdjustmentPatch(publication, item, ["name"], {
        opacity: 50,
      });
      expect(Object.hasOwn(required(delta.editorOverrides), id)).toBe(true);
      expect(required(delta.editorOverrides)[id]).toBe(50);
      const next = editorAdjustedUsage(item, delta);
      expect(Object.hasOwn(required(next.instance.editorOverrides), id)).toBe(
        true,
      );
      const reset = editorAdjustmentReset(publication, next);
      expect(Object.hasOwn(required(reset.editorOverrides), id)).toBe(true);
      expect(required(reset.editorOverrides)[id]).toBeUndefined();
      expect(editorAdjustedUsage(next, reset).instance.editorOverrides).toEqual(
        {},
      );
      expect(Object.getPrototypeOf(next.instance.editorOverrides)).toBe(
        Object.prototype,
      );
    }
  });

  it("maps the existing weight select to the fixed boolean ID without adding numeric exposure", () => {
    const { publication, item } = fixture((v) => {
      v.draft.editorExposedProperties = v.draft.editorExposedProperties?.filter(
        (p) => p.nodeId !== "name" || p.property !== "fontWeight",
      );
      const node = required(
        v.source.document.elements.find((n) => n.id === "name"),
      );
      node.exposed = node.exposed?.filter((p) => p !== "fontWeight");
    });
    const model = editorAdjustmentModel(publication, item);
    expect(editorAdjustmentAllowed(model, ["name"], "fontWeight")).toBe(true);
    const delta = editorAdjustmentPatch(publication, item, ["name"], {
      fontWeight: 400,
    });
    expect(delta.editorOverrides).toEqual({ "name.bold": false });
    const next = editorAdjustmentModel(
      publication,
      editorAdjustedUsage(item, delta),
    );
    expect(
      next.document?.elements.find((n) => n.id === "name")?.fontWeight,
    ).toBe(400);
    expect(() =>
      editorAdjustmentPatch(publication, item, ["name"], { fontWeight: 500 }),
    ).toThrow("font_weight");
    for (const patch of [
      { fontWeight: 700, bold: false },
      { bold: false, fontWeight: 700 },
    ])
      expect(() =>
        editorAdjustmentPatch(publication, item, ["name"], patch),
      ).toThrow("font_weight");
    expect(
      publication.definition.editorExposedProperties?.some(
        (p) => p.nodeId === "name" && p.property === "fontWeight",
      ),
    ).toBe(false);
  });

  it("uses the effective corrected family for a subsequent boolean weight selection", () => {
    const { publication, item } = booleanBlackFixture();
    const before = structuredClone({ publication, item });
    const changedFamily = editorAdjustedUsage(
      item,
      editorAdjustmentPatch(publication, item, ["name"], {
        fontFamily: "gowun",
      }),
    );
    expect(
      editorAdjustmentFontOptions(publication, changedFamily, "name").weights,
    ).toEqual([400, 700]);
    const weight = editorAdjustmentPatch(publication, changedFamily, ["name"], {
      fontWeight: 700,
    });
    expect(weight.editorOverrides).toEqual({ "name.bold": true });
    const model = editorAdjustmentModel(
      publication,
      editorAdjustedUsage(changedFamily, weight),
    );
    expect(model.error).toBe("");
    expect(
      model.document?.elements.find((node) => node.id === "name"),
    ).toMatchObject({ fontFamily: "gowun", fontWeight: 700, bold: true });
    expect({ publication, item }).toEqual(before);
  });

  it.each([
    { fontFamily: "gowun", fontWeight: 700 },
    { fontWeight: 700, fontFamily: "gowun" },
  ])(
    "uses the same patch's family without relying on property order: %j",
    (patch) => {
      const { publication, item } = booleanBlackFixture();
      const before = structuredClone({ publication, item });
      const delta = editorAdjustmentPatch(publication, item, ["name"], patch);
      expect(delta.editorOverrides).toEqual({
        "name.fontFamily": "gowun",
        "name.bold": true,
      });
      const model = editorAdjustmentModel(
        publication,
        editorAdjustedUsage(item, delta),
      );
      expect(model.error).toBe("");
      expect(
        model.document?.elements.find((node) => node.id === "name"),
      ).toMatchObject({ fontFamily: "gowun", fontWeight: 700 });
      expect({ publication, item }).toEqual(before);
    },
  );

  it("respects a same-patch family reset and restores the fixed original family/weight", () => {
    const { publication, item } = booleanBlackFixture();
    const changed = editorAdjustedUsage(item, {
      editorOverrides: { "name.fontFamily": "gowun", "name.bold": true },
    });
    expect(() =>
      editorAdjustmentPatch(publication, changed, ["name"], {
        fontFamily: undefined,
        fontWeight: 700,
      }),
    ).toThrow("font_weight");
    const delta = editorAdjustmentPatch(publication, changed, ["name"], {
      fontFamily: undefined,
      fontWeight: 400,
    });
    expect(delta.editorOverrides).toEqual({
      "name.fontFamily": undefined,
      "name.bold": undefined,
    });
    expect(
      editorAdjustedUsage(changed, delta).instance.editorOverrides,
    ).toEqual({});
    expect(
      editorAdjustmentModel(
        publication,
        editorAdjustedUsage(changed, delta),
      ).document?.elements.find((node) => node.id === "name"),
    ).toMatchObject({ fontFamily: "black", fontWeight: 400, bold: false });
  });

  it("rejects conflicting explicit bold and numeric corrections in either order", () => {
    const { publication, item } = fixture();
    for (const patch of [
      { bold: false, fontWeight: 700 },
      { fontWeight: 700, bold: false },
    ])
      expect(() =>
        editorAdjustmentPatch(publication, item, ["name"], patch),
      ).toThrow("font_weight");
  });

  it.each([{ fontWeight: 400 }, { bold: false }])(
    "keeps an explicit regular choice after a family-only medium correction: %j",
    (patch) => {
      const { publication, item } = booleanMediumFixture();
      const before = structuredClone({ publication, item });
      const medium = editorAdjustedUsage(item, {
        editorOverrides: { "name.fontFamily": "pretendard" },
      });
      expect(
        editorAdjustmentModel(publication, medium).document?.elements.find(
          (node) => node.id === "name",
        ),
      ).toMatchObject({ fontFamily: "pretendard", fontWeight: 500 });
      const delta = editorAdjustmentPatch(publication, medium, ["name"], patch);
      expect(delta.editorOverrides).toEqual({ "name.bold": false });
      const regular = editorAdjustedUsage(medium, delta);
      expect(
        editorAdjustmentModel(publication, regular).document?.elements.find(
          (node) => node.id === "name",
        ),
      ).toMatchObject({ fontFamily: "pretendard", fontWeight: 400 });
      const restored = editorAdjustedUsage(regular, {
        editorOverrides: { "name.bold": undefined },
      });
      expect(
        editorAdjustmentModel(publication, restored).document?.elements.find(
          (node) => node.id === "name",
        ),
      ).toMatchObject({ fontFamily: "pretendard", fontWeight: 500 });
      expect({ publication, item }).toEqual(before);
    },
  );

  it.each([
    { fontFamily: "pretendard", fontWeight: 400 },
    { fontWeight: 400, fontFamily: "pretendard" },
  ])(
    "keeps regular intent across a same-patch medium family change: %j",
    (patch) => {
      const { publication, item } = booleanMediumFixture();
      const delta = editorAdjustmentPatch(publication, item, ["name"], patch);
      expect(delta.editorOverrides).toEqual({
        "name.fontFamily": "pretendard",
        "name.bold": false,
      });
      expect(
        editorAdjustmentModel(
          publication,
          editorAdjustedUsage(item, delta),
        ).document?.elements.find((node) => node.id === "name"),
      ).toMatchObject({ fontFamily: "pretendard", fontWeight: 400 });
    },
  );

  it("does not discard default-valued boolean intent against an existing numeric correction", () => {
    const { publication, item } = fixture((v) => {
      const node = required(
        v.source.document.elements.find((node) => node.id === "name"),
      );
      node.fontWeight = 400;
      node.bold = false;
    });
    const heavy = editorAdjustedUsage(item, {
      editorOverrides: { "name.fontWeight": 700 },
    });
    expect(() =>
      editorAdjustmentPatch(publication, heavy, ["name"], { bold: false }),
    ).toThrow("font_weight");
    const delta = editorAdjustmentPatch(publication, heavy, ["name"], {
      bold: false,
      fontWeight: undefined,
    });
    expect(delta.editorOverrides).toEqual({ "name.fontWeight": undefined });
    expect(editorAdjustedUsage(heavy, delta).instance.editorOverrides).toEqual(
      {},
    );
  });

  it("does not hide conflicting numeric intent behind a single-face family", () => {
    const { publication, item } = fixture((v) => {
      const seed = required(
        v.draft.scene.fonts.find((font) => font.weight === 400),
      );
      const face = {
        ...seed,
        id: "single-black-400",
        url: "/BlackHanSans-Regular.woff2",
      };
      v.draft.scene.fonts.push(face);
      v.source.fonts.push({
        family: "black",
        weight: 400,
        font: { id: face.id, revision: face.revision },
      });
      const node = required(
        v.source.document.elements.find((node) => node.id === "name"),
      );
      node.fontFamily = "black";
      node.fontWeight = 400;
      node.bold = false;
    });
    const numeric = editorAdjustedUsage(item, {
      editorOverrides: { "name.fontWeight": 700 },
    });
    expect(() =>
      editorAdjustmentPatch(publication, numeric, ["name"], { bold: false }),
    ).toThrow("font_weight");
  });

  it("offers only frozen faces at the current preferred weight", () => {
    const { publication, item } = fixture((v) => {
      v.source.fonts = v.source.fonts.filter(
        (f) => f.family !== "gowun" || f.weight !== 700,
      );
    });
    expect(editorAdjustmentFontOptions(publication, item, "name")).toEqual({
      families: ["suit"],
      weights: [400, 700],
    });
    const changed = editorAdjustedUsage(
      item,
      editorAdjustmentPatch(publication, item, ["name"], { fontWeight: 400 }),
    );
    expect(
      editorAdjustmentFontOptions(publication, changed, "name").families,
    ).toEqual(["suit", "gowun"]);
    expect(() =>
      editorAdjustmentPatch(publication, item, ["name"], {
        fontFamily: "gowun",
      }),
    ).toThrow("font_unresolved");
  });

  it("projects actual field text and photos for display without changing canonical source or usage", () => {
    const { publication, item, source } = fixture();
    const text = required(
      source.document.elements.find((n) => n.id === "name"),
    );
    const photo = required(
      source.document.elements.find((n) => n.type === "image"),
    );
    const textField = required(text.fieldId),
      photoField = required(photo.fieldId);
    item.data.values = Object.fromEntries([
      [textField, "실제 이번 방송 문구"],
      [
        photoField,
        { type: "asset", asset: { id: "entered-photo", revision: 2 } },
      ],
    ]);
    const before = structuredClone({ publication, item });
    const asset = {
      ...required(publication.definition.base.assets[0]),
      id: "entered-photo",
      revision: 2,
      url: "/api/v2/workspaces/workspace-a/assets/entered-photo/revisions/2/content",
    };
    const dataAssets = {
      schemaVersion: 1 as const,
      workspaceId: item.workspaceId,
      assets: [asset],
      assetFamilies: [],
    };
    const model = editorAdjustmentModel(publication, item, dataAssets);
    expect(model.error).toBe("");
    expect(model.document?.elements.find((n) => n.id === text.id)?.text).toBe(
      "실제 이번 방송 문구",
    );
    expect(
      model.document?.elements.find((n) => n.id === photo.id)?.source,
    ).toBe(asset.url);
    expect({ publication, item }).toEqual(before);
    expect(editorAdjustmentModel(publication, item).error).toContain(
      "data_asset",
    );
    expect(
      editorAdjustmentModel(publication, item, {
        ...dataAssets,
        workspaceId: "other",
      }).error,
    ).toContain("workspace");
  });

  it("validates pinned workspace and revision without mutating source", () => {
    const { publication, item } = fixture();
    const other = { ...item, workspaceId: "other" };
    expect(editorAdjustmentModel(publication, other).error).toContain(
      "workspace",
    );
    expect(() =>
      editorAdjustmentPatch(publication, other, ["name"], { opacity: 50 }),
    ).toThrow("workspace");
    const revision = {
      ...item,
      instance: {
        ...item.instance,
        definitionRef: { ...item.instance.definitionRef, revision: 2 },
      },
    };
    expect(() => editorAdjustmentReset(publication, revision)).toThrow(
      "reference_mismatch",
    );
  });

  it("resolves another real data family by output geometry rather than first-member order", () => {
    const { publication, item, source } = fixture();
    const photo = required(
      source.document.elements.find((n) => n.type === "image"),
    );
    const seed = required(publication.definition.base.assets[0]);
    const assets = [
      { ...seed, id: "family-low", url: "/assets/family-low/content" },
      { ...seed, id: "family-high", url: "/assets/family-high/content" },
    ];
    const family = {
      id: "input-family",
      revision: 1,
      compositionId: "actual-composition",
      canonicalWidth: 3840,
      canonicalHeight: 2160,
      variants: [
        {
          id: "too-small",
          asset: { id: "family-low", revision: seed.revision },
          pixelWidth: 32,
          pixelHeight: 18,
          sha256: "1".repeat(64),
          compositionId: "actual-composition",
          orientation: "normalized" as const,
        },
        {
          id: "ready",
          asset: { id: "family-high", revision: seed.revision },
          pixelWidth: 3840,
          pixelHeight: 2160,
          sha256: "2".repeat(64),
          compositionId: "actual-composition",
          orientation: "normalized" as const,
        },
      ],
    };
    item.data.values = {
      [required(photo.fieldId)]: {
        type: "family",
        family: { id: family.id, revision: 1 },
      },
    };
    const model = editorAdjustmentModel(publication, item, {
      schemaVersion: 1,
      workspaceId: item.workspaceId,
      assets,
      assetFamilies: [family],
    });
    expect(model.error).toBe("");
    expect(
      model.document?.elements.find((n) => n.id === photo.id)?.source,
    ).toBe(assets[1]?.url);
    expect(
      publication.definition.editorSource?.document.elements.find(
        (n) => n.id === photo.id,
      )?.source,
    ).toBe(photo.source);
  });

  it("describes typed complex values rather than showing object placeholders", () => {
    for (const key of [
      "fill",
      "stroke",
      "shadow",
      "imageCrop",
      "imageAdjust",
    ] as const) {
      const text = displayEditorAdjustment(staticOverrideValues[key]);
      expect(text).not.toContain("[object Object]");
      expect(text.length).toBeGreaterThan(8);
    }
    expect(displayEditorAdjustment(undefined)).toBe("게시본 기본값");
    expect(displayEditorAdjustment(null)).toBe("없음");
    expect(displayEditorAdjustment(false)).toBe("보통");
    expect(displayEditorAdjustment(true)).toBe("굵게");
    const disabledStroke: EditorOverrideValue = {
      enabled: false,
      color: "#010203",
      opacity: 50,
      width: 4,
    };
    expect(displayEditorAdjustment(disabledStroke)).toContain("꺼짐");
  });
});
