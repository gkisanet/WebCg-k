import {
  applyEditorOverrides,
  applyGraphicFields,
  canonicalJson,
  compileStaticEditor,
  findElement,
  type GraphicUsage,
  graphicFieldEdit,
  materializeGraphicInstance,
  parseGraphicDefinition,
  prepareGraphicPublication,
  rebindGraphicInstance,
  staticEditorProperties,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  mergeGraphicFields,
  persistedFieldVersions,
} from "../../apps/api/src/cuesheet-fields";
import { content, fingerprints } from "../../apps/api/src/cuesheet-workflow";
import { combineGraphicElements } from "../../apps/studio/src/features/graphic-editor/graphic-boolean";
import { newGraphicElement } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import { authoringFixture } from "./fixtures/authoring";
import {
  staticEditorOverrideFixture,
  staticOverrideValues,
} from "./fixtures/static-editor-overrides";

describe("all reviewed static properties as independent item corrections", () => {
  it("public boolean weight overrides a fixed numeric source weight and resets to the frozen source", () => {
    const { request } = staticEditorOverrideFixture();
    const source = request.definition.editorSource;
    if (!source) throw Error("source");
    const node = source.document.elements.find((n) => n.id === "name");
    if (!node) throw Error("node");
    node.fontWeight = 700;
    const catalog = request.definition.editorExposedProperties ?? [];
    const frozen = canonicalJson(source);
    const adjusted = applyEditorOverrides(source, catalog, {
      "name.bold": false,
    });
    const rendered = compileStaticEditor(adjusted, request.definition.base);
    expect(findElement(rendered.elements, "name")).toMatchObject({
      font: source.fonts.find((f) => f.family === "suit" && f.weight === 400)
        ?.font,
    });
    expect(
      applyEditorOverrides(source, catalog, {}).document.elements.find(
        (n) => n.id === "name",
      )?.fontWeight,
    ).toBe(700);
    expect(canonicalJson(source)).toBe(frozen);
  });

  it("conflicting boolean and numeric public weights are rejected regardless of public ID order", () => {
    const { request } = staticEditorOverrideFixture();
    const source = request.definition.editorSource;
    if (!source) throw Error("source");
    const catalog = request.definition.editorExposedProperties ?? [];
    for (const values of [
      { "name.bold": false, "name.fontWeight": 700 },
      { "name.fontWeight": 700, "name.bold": false },
    ])
      expect(() => applyEditorOverrides(source, catalog, values)).toThrow(
        /editor_override_font_weight/,
      );
    expect(() =>
      applyEditorOverrides(source, catalog, {
        "name.bold": false,
        "name.fontWeight": 400,
      }),
    ).not.toThrow();
  });
  it.each(staticEditorProperties)(
    "%s projects the reviewed units and preserves the frozen source",
    (key) => {
      const { request } = staticEditorOverrideFixture();
      const type = ["fit", "imageCrop", "imageAdjust"].includes(key)
        ? "image"
        : [
              "fontSize",
              "textFormatting",
              "bold",
              "fontFamily",
              "fontWeight",
              "letterSpacing",
              "lineHeight",
              "align",
              "textFit",
              "minFontSize",
              "maxLines",
            ].includes(key)
          ? "text"
          : "rect";
      const target = request.definition.editorExposedProperties?.find(
        (p) =>
          p.property === key &&
          findElement(request.definition.base.elements, p.nodeId)?.type ===
            type,
      );
      if (!target) throw Error(`target: ${key}`);
      const before = canonicalJson(request);
      request.instance.editorOverrides = {
        [target.id]: staticOverrideValues[key],
      };
      const frozen = canonicalJson(request.definition);
      const result = materializeGraphicInstance(request);
      const node = findElement(result.input.document.elements, target.nodeId);
      if (!node || node.type === "group") throw Error("node");
      const actual = {
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        rotation: node.rotationDeg,
        opacity: node.opacity * 100,
        color: node.type === "rect" ? node.fill : undefined,
        fill: node.appearance?.gradient?.stops.map((s) => [
          s.offset,
          s.color,
          s.opacity,
        ]),
        stroke: node.appearance?.stroke,
        shadow: node.effects[0],
        radius: node.appearance?.radius,
        ...(node.type === "text"
          ? {
              fontSize: node.fontSize,
              textFormatting: node.textFormatting,
              bold: node.font,
              fontFamily: node.font,
              fontWeight: node.font,
              letterSpacing: node.appearance?.text?.trackingPercent,
              lineHeight: node.appearance?.text?.leadingPercent,
              align: node.align,
              textFit: node.appearance?.text?.mode,
              minFontSize: node.appearance?.text?.minimum,
              maxLines: node.appearance?.text?.maxLines,
            }
          : {}),
        ...(node.type === "image"
          ? {
              fit: node.fit,
              imageCrop: node.crop,
              imageAdjust: node.appearance?.imageAdjust,
            }
          : {}),
      };
      let expected: unknown = staticOverrideValues[key];
      if (key === "fill")
        expected = [
          [0, "#ff0000", 1],
          [1, "#0000ff", 0.6],
        ];
      if (key === "stroke")
        expected = { width: 4, color: "#010203", opacity: 0.5 };
      if (key === "shadow")
        expected = {
          id: "editor-shadow",
          type: "dropShadow",
          enabled: true,
          sigma: 6,
          offsetX: 5,
          offsetY: 7,
          color: "#10203066",
        };
      if (key === "bold" || key === "fontWeight")
        expected = request.definition.editorSource?.fonts.find(
          (f) => f.family === "suit" && f.weight === 400,
        )?.font;
      if (key === "fontFamily") expected = { id: "gowun-700", revision: 1 };
      expect(actual[key as keyof typeof actual]).toEqual(expected);
      expect(canonicalJson(request.definition)).toBe(frozen);
      delete request.instance.editorOverrides;
      expect(canonicalJson(request)).toBe(before);
    },
  );

  it("rejects malformed, undeclared, locked, wrong-kind and ambiguous properties without discarding them", () => {
    const { request } = staticEditorOverrideFixture();
    for (const bad of [
      { unknown: 20 },
      { "name.opacity": 150 },
      {
        "name.fill": { ...(staticOverrideValues.fill as object), script: "x" },
      },
      { "name.fontFamily": "unknown" },
      {
        "photo.imageAdjust": {
          brightness: 0,
          contrast: 0,
          saturation: 0,
          gamma: 1,
        },
      },
    ]) {
      expect(() =>
        materializeGraphicInstance({
          ...request,
          instance: { ...request.instance, editorOverrides: bad },
        }),
      ).toThrow();
    }
    const locked = structuredClone(request);
    const sourceNode = locked.definition.editorSource?.document.elements.find(
      (n) => n.id === "name",
    );
    if (!sourceNode || !locked.definition.editorSource) throw Error("source");
    sourceNode.locked = true;
    locked.definition.base = compileStaticEditor(
      locked.definition.editorSource,
      locked.definition.base,
    );
    locked.instance.editorOverrides = { "name.fontSize": 92 };
    expect(() => materializeGraphicInstance(locked)).toThrow(/locked/);
    const wrong = structuredClone(request.definition);
    wrong.editorExposedProperties?.push({
      id: "wrong",
      nodeId: "photo",
      property: "fontSize",
    });
    expect(() => parseGraphicDefinition(wrong)).toThrow(/허용하지 않은/);
    const ambiguous = structuredClone(request.definition);
    ambiguous.exposedProperties.push({
      id: "legacy-size",
      nodeId: "name",
      property: "fontSize",
    });
    expect(() => parseGraphicDefinition(ambiguous)).toThrow(/함께 공개/);
  });

  it("preserves own reserved IDs through parsing, rendering and per-property CAS", () => {
    const { request } = staticEditorOverrideFixture();
    const target = request.definition.editorExposedProperties?.find(
      (p) => p.id === "name.fontSize",
    );
    if (!target) throw Error("target");
    target.id = "__proto__";
    request.instance.editorOverrides = JSON.parse('{"__proto__":92}');
    expect(
      findElement(
        materializeGraphicInstance(request).input.document.elements,
        "name",
      ),
    ).toMatchObject({ fontSize: 92 });
    const { usage } = authoringFixture();
    const local = { ...structuredClone(usage), instance: request.instance };
    usage.instance = { ...request.instance, editorOverrides: {} };
    const versions = { baseline: 1, context: 1, data: {}, overrides: {} };
    const fields = graphicFieldEdit(usage, local, versions);
    if (!fields) throw Error("fields");
    const saved = {
      ...mergeGraphicFields(usage, local, fields, {}),
      revision: 2,
    };
    expect(
      Object.hasOwn(saved.instance.editorOverrides ?? {}, "__proto__"),
    ).toBe(true);
    const tokens = persistedFieldVersions({}, [usage], [saved]);
    expect(Object.entries(tokens[usage.id]?.editorOverrides ?? {})).toEqual([
      ["__proto__", 2],
    ]);
    expect(() => mergeGraphicFields(saved, local, fields, tokens)).toThrow(
      /revision_conflict/,
    );
    target.id = "name.fontSize";
    expect(() => materializeGraphicInstance(request)).toThrow(
      /editor_override_unknown/,
    );
  });

  it("validates the final text-fit combination atomically and restores the published default on reset", () => {
    const { request } = staticEditorOverrideFixture();
    request.instance.editorOverrides = { "name.fontSize": 24 };
    expect(() => materializeGraphicInstance(request)).toThrow(/text_fit/);
    request.instance.editorOverrides["name.minFontSize"] = 18;
    expect(
      findElement(
        materializeGraphicInstance(request).input.document.elements,
        "name",
      ),
    ).toMatchObject({ fontSize: 24, appearance: { text: { minimum: 18 } } });
    request.instance.editorOverrides = {};
    expect(materializeGraphicInstance(request).input.document).toEqual(
      request.definition.base,
    );
  });

  it("scales compound source geometry only with both permitted dimensions and a preserved ratio", () => {
    const { request } = staticEditorOverrideFixture();
    const source = request.definition.editorSource;
    if (!source) throw Error("source");
    const a = {
      ...newGraphicElement("rect"),
      id: "a",
      x: 40,
      y: 40,
      width: 120,
      height: 80,
    };
    const b = {
      ...newGraphicElement("rect"),
      id: "b",
      x: 80,
      y: 70,
      width: 90,
      height: 80,
    };
    const combined = combineGraphicElements(
      { ...source.document, elements: [...source.document.elements, a, b] },
      [a.id, b.id],
      "subtract",
      a.id,
    );
    source.document = combined.doc as typeof source.document;
    const shape = source.document.elements.find((n) => n.id === combined.id);
    if (!shape) throw Error("shape");
    shape.exposed = ["width", "height", "radius"];
    request.definition.editorExposedProperties = [
      { id: "w", nodeId: shape.id, property: "width" },
      { id: "h", nodeId: shape.id, property: "height" },
      { id: "r", nodeId: shape.id, property: "radius" },
    ];
    request.definition.base = compileStaticEditor(
      source,
      request.definition.base,
    );
    request.instance.editorOverrides = { w: shape.width * 2 };
    expect(() => materializeGraphicInstance(request)).toThrow(/compound/);
    request.instance.editorOverrides.h = shape.height * 2;
    expect(
      findElement(
        materializeGraphicInstance(request).input.document.elements,
        shape.id,
      ),
    ).toMatchObject({ width: shape.width * 2, height: shape.height * 2 });
    request.instance.editorOverrides.r = 8;
    expect(() => materializeGraphicInstance(request)).toThrow(/compound/);
  });

  it("freezes the public editor catalog and refuses adoption that drops a correction", () => {
    const { draft, request } = staticEditorOverrideFixture();
    expect(
      prepareGraphicPublication(draft, 1, 1).definition.editorExposedProperties,
    ).toEqual(draft.editorExposedProperties);
    request.instance.editorOverrides = { "name.letterSpacing": 20 };
    const next = structuredClone(request.definition);
    next.revision++;
    next.editorExposedProperties = next.editorExposedProperties?.filter(
      (p) => p.id !== "name.letterSpacing",
    );
    expect(() => rebindGraphicInstance(request, next)).toThrow(
      /rebind_incompatible/,
    );
  });

  it("keeps the full reviewed 100-element exposure range independent of the legacy 64-property limit", () => {
    const { request } = staticEditorOverrideFixture();
    const source = request.definition.editorSource;
    const rect = source?.document.elements.find(
      (n) => n.type === "rect" && !n.locked,
    );
    if (!source || !rect) throw Error("rect");
    source.document.groups = [];
    source.document.fields = [];
    source.document.elements = Array.from({ length: 100 }, (_, index) => ({
      ...structuredClone(rect),
      id: `shape-${index}`,
      fieldId: undefined,
      groupId: undefined,
    }));
    request.definition.base = compileStaticEditor(
      source,
      request.definition.base,
    );
    request.definition.editorExposedProperties =
      source.document.elements.flatMap((n) =>
        (n.exposed ?? []).map((property) => ({
          id: `${n.id}.${property}`,
          nodeId: n.id,
          property,
        })),
      );
    expect(request.definition.editorExposedProperties).toHaveLength(1100);
    request.instance.editorOverrides = Object.fromEntries(
      source.document.elements.map((n) => [`${n.id}.opacity`, 70]),
    );
    expect(
      materializeGraphicInstance(request).input.document.elements.every(
        (n) => n.opacity === 0.7,
      ),
    ).toBe(true);
  });

  it("merges different editor keys and text independently, detects same-key/reset conflicts and changes review fingerprints", () => {
    const { request } = staticEditorOverrideFixture();
    const { usage } = authoringFixture();
    usage.instance = request.instance;
    usage.data = request.data;
    const original = canonicalJson(usage);
    const local = (key: string, value: number): GraphicUsage => ({
      ...structuredClone(usage),
      instance: {
        ...structuredClone(usage.instance),
        editorOverrides: { [key]: value },
      },
    });
    const a = local("name.letterSpacing", 20),
      b = local("name.fontSize", 92);
    const versions = { baseline: 1, context: 1, data: {}, overrides: {} };
    const editA = graphicFieldEdit(usage, a, versions),
      editB = graphicFieldEdit(usage, b, versions);
    if (!editA || !editB) throw Error("edit");
    const afterA = { ...mergeGraphicFields(usage, a, editA, {}), revision: 2 };
    const saved = persistedFieldVersions({}, [usage], [afterA]);
    const both = mergeGraphicFields(afterA, b, editB, saved);
    expect(both.instance.editorOverrides).toEqual({
      "name.letterSpacing": 20,
      "name.fontSize": 92,
    });
    expect(both.instance.revision).toBe(3);
    expect(() =>
      mergeGraphicFields(afterA, local("name.letterSpacing", 30), editA, saved),
    ).toThrow(/revision_conflict/);
    const reset = {
      ...structuredClone(afterA),
      instance: { ...afterA.instance, editorOverrides: {} },
    };
    const resetEdit = graphicFieldEdit(
      afterA,
      reset,
      saved[usage.id] ?? versions,
    );
    if (!resetEdit) throw Error("reset");
    expect(
      applyGraphicFields(afterA, reset, resetEdit).instance.editorOverrides,
    ).toEqual({});
    expect(content([usage])).not.toEqual(content([both]));
    expect(fingerprints([usage]).review).not.toBe(fingerprints([both]).review);
    expect(canonicalJson(usage)).toBe(original);
  });
});
