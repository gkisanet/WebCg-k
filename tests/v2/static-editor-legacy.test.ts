import {
  canonicalJson,
  compileStaticEditor,
  type GraphicDraft,
  parseGraphicDraft,
  prepareGraphicPublication,
  RUNTIME_VERSION,
  resolveGraphicInstanceDocument,
  resolveSceneData,
  staticEditorFontFiles,
  staticEditorNodeLocked,
  staticEditorProjectionError,
  staticEditorSourceSchema,
  walkElements,
} from "@webcg/contracts";
import { layoutText, localMatrix } from "@webcg/scene";
import { describe, expect, it } from "vitest";
import {
  inspectStaticEditorImport,
  staticEditorSceneEquivalent,
  staticEditorSourceForDraft,
  type TrustedStaticEditorFont,
} from "../../apps/studio/src/connected/graphic-editor/static-editor-document";
import { duplicateGraphicElements } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import { resolveGraphic } from "../../apps/studio/src/features/graphic-editor/graphic-input";
import {
  layoutGraphicRichText,
  layoutGraphicText,
} from "../../apps/studio/src/features/graphic-editor/graphic-text";
import { staticEditorFixture } from "./fixtures/static-editor";
import legacy from "./fixtures/static-editor-legacy.json";

function present<T>(value: T | undefined | null): T {
  if (value == null) throw new Error("fixture missing");
  return value;
}
function fixture(key: string) {
  return parseGraphicDraft(
    structuredClone(present(legacy.find((row) => row.key === key)).draft),
  );
}
const hashes = {
  "font-black-han-sans-regular": present(
    staticEditorFontFiles.find(([family]) => family === "black"),
  )[3],
  "font-suit-regular": present(
    staticEditorFontFiles.find(
      ([family, weight]) => family === "suit" && weight === 400,
    ),
  )[3],
  "font-suit-bold": present(
    staticEditorFontFiles.find(
      ([family, weight]) => family === "suit" && weight === 700,
    ),
  )[3],
};
function fonts(draft: GraphicDraft): TrustedStaticEditorFont[] {
  return draft.scene.fonts.flatMap((descriptor) => {
    const hash = hashes[descriptor.id as keyof typeof hashes];
    return hash
      ? [{ descriptor: structuredClone(descriptor), sha256: hash }]
      : [];
  });
}
function importDraft(draft: GraphicDraft) {
  return staticEditorSourceForDraft(draft, { fonts: fonts(draft) });
}
function validGroupFixture() {
  const draft = fixture("group-family-damaged");
  const original = present(draft.scene.fonts[0]);
  const descriptor = {
    ...original,
    id: "registered-suit-test",
    url: "/registered-suit-test.woff2",
  };
  draft.scene.fonts = [descriptor];
  for (const { node } of walkElements(draft.scene.elements))
    if (node.type === "text")
      node.font = { id: descriptor.id, revision: descriptor.revision };
  const trusted = [{ descriptor, sha256: hashes["font-suit-regular"] }];
  return { draft, trusted };
}
function savedDraft(
  draft: GraphicDraft,
  source: ReturnType<typeof importDraft>,
) {
  return parseGraphicDraft({
    ...draft,
    editorSource: source,
    scene: compileStaticEditor(source, draft.scene),
    elementMetadata: source.document.elements.map((n) => ({
      nodeId: n.id,
      label: n.name,
      locked: staticEditorNodeLocked(source.document, n),
    })),
  });
}

describe("lossless import of persisted static originals", () => {
  it("clones an existing editorSource without depending on font fetching", () => {
    const { draft, source } = staticEditorFixture();
    const imported = staticEditorSourceForDraft(draft, { fonts: [] });
    expect(imported).toEqual(source);
    present(imported.document.elements[0]).name = "local edit";
    expect(draft.editorSource).toEqual(source);
  });
  it.each(["required", "rich", "field-default", "required-default-authoring"])(
    "imports %s preserving output, defaults, names and public IDs through save/reopen",
    (key) => {
      const draft = fixture(key),
        before = canonicalJson(draft),
        source = importDraft(draft),
        output = compileStaticEditor(source, draft.scene);
      expect(staticEditorSceneEquivalent(draft.scene, output)).toBe(true);
      expect(output.fields).toEqual(draft.scene.fields);
      expect(
        present(
          source.document.elements.find(
            (n) => n.id === present(draft.elementMetadata[0]).nodeId,
          ),
        ).name,
      ).toBe(present(draft.elementMetadata[0]).label);
      const saved = savedDraft(draft, source),
        reopened = parseGraphicDraft(JSON.parse(canonicalJson(saved)));
      expect(reopened.exposedProperties).toEqual(draft.exposedProperties);
      expect(reopened.form).toEqual(draft.form);
      expect(reopened.editorSource).toEqual(source);
      expect(staticEditorProjectionError(source, output)).toBeNull();
      expect(canonicalJson(draft)).toBe(before);
      const node = present(
        source.document.elements.find((n) => n.type === "text"),
      );
      node.color = "#123456";
      const edited = compileStaticEditor(source, draft.scene);
      const text = present(
        Array.from(walkElements(edited.elements)).find(
          ({ node: n }) => n.id === node.id,
        ),
      ).node;
      expect(text.type === "text" && text.color).toBe("#123456");
      expect(edited.fields).toEqual(draft.scene.fields);
    },
  );
  it("uses exact trusted face bytes, preserving unavailable metadata as a diagnostic", () => {
    const draft = fixture("required"),
      font = present(fonts(draft)[0]);
    const custom = inspectStaticEditorImport(draft, {
      fonts: [{ ...font, sha256: "a".repeat(64) }],
    });
    expect(custom.source?.fonts[0]?.family).toBe(
      `asset-font-${"a".repeat(64)}-${font.descriptor.weight}-${font.descriptor.style}`,
    );
    expect(custom.source?.fonts[0]?.font).toEqual({
      id: font.descriptor.id,
      revision: font.descriptor.revision,
    });
    const descriptor = { ...font.descriptor, url: "/another-font.woff2" };
    expect(
      inspectStaticEditorImport(draft, {
        fonts: [{ ...font, descriptor }],
      }).issues.some((i) => i.code === "font-metadata-unavailable"),
    ).toBe(true);
    const damaged = fixture("group-family-damaged");
    expect(
      inspectStaticEditorImport(damaged, { fonts: fonts(damaged) }).source,
    ).toBeNull();
    expect(
      inspectStaticEditorImport(damaged, {
        fonts: fonts(damaged),
      }).issues.every((i) => i.code === "font-metadata-unavailable"),
    ).toBe(true);
  });
  it("retains legacy pixel spacing, wrap and middle baseline for plain and partially formatted text", () => {
    const draft = fixture("rich"),
      source = importDraft(draft);
    for (const { node } of walkElements(draft.scene.elements))
      if (node.type === "text") {
        const imported = present(
          source.document.elements.find((n) => n.id === node.id),
        );
        const width = (value: string) => Array.from(value).length * 17;
        const expected = layoutText(node, node.text, width);
        const actual = imported.textFormatting?.runs.length
          ? layoutGraphicRichText(
              { ...imported, textFormatting: imported.textFormatting },
              (text) => ({ width: width(text), ascent: 24, descent: 6 }),
            )
          : layoutGraphicText(imported, (text) => ({
              width: width(text),
              ascent: 24,
              descent: 6,
            }));
        expect(
          actual.lines.map((l) => ({
            text: l.text,
            x: l.x,
            y: l.y,
            width: l.width,
          })),
        ).toEqual(
          expected.lines.map((l) => ({
            text: l.text,
            x: l.x,
            y: l.y,
            width: l.width,
          })),
        );
        expect(actual.overflow).toBe(expected.overflow);
        expect(imported.textMetrics).toBe("scene");
        expect(imported.verticalAlign).toBe("middle");
        expect(imported.wrap).toBe("grapheme");
      }
  });
  it("keeps nested affine groups, inherited locks, family refs and original pivot transforms editable", () => {
    const { draft, trusted } = validGroupFixture();
    const group = present(draft.scene.elements.find((n) => n.type === "group"));
    if (group.type !== "group") throw Error("group");
    draft.scene.schemaVersion = 7;
    group.rotationDeg = 23;
    group.affineTransform = [1, 0.2, -0.1, 1, 18, 22];
    draft.elementMetadata.push({
      nodeId: group.id,
      label: "상위 그룹",
      locked: true,
    });
    const nested = {
      ...structuredClone(group),
      id: "nested-group",
      x: 13,
      y: 17,
      width: 500,
      height: 500,
      rotationDeg: -11,
      children: group.children,
      affineTransform: [1, 0, 0, 1, 4, 6] as [
        number,
        number,
        number,
        number,
        number,
        number,
      ],
    };
    group.children = [nested];
    const child = present(nested.children.find((n) => n.type === "text"));
    child.rotationDeg = 19;
    child.origin = { x: 0, y: 1 };
    const source = staticEditorSourceForDraft(draft, { fonts: trusted }),
      output = compileStaticEditor(source, draft.scene);
    expect(staticEditorSceneEquivalent(draft.scene, output)).toBe(true);
    expect(source.document.groups).toHaveLength(2);
    expect(
      present(source.document.groups.find((g) => g.id === "nested-group"))
        .groupId,
    ).toBe(group.id);
    expect(
      present(source.document.groups.find((g) => g.id === group.id)).frame
        ?.origin,
    ).toEqual(group.origin);
    const imported = present(
      source.document.elements.find((n) => n.id === child.id),
    );
    expect(imported.groupId).toBe(nested.id);
    expect(staticEditorNodeLocked(source.document, imported)).toBe(true);
    const projected = present(
      Array.from(walkElements(output.elements)).find(
        ({ node }) => node.id === child.id,
      ),
    ).node;
    localMatrix(child).forEach((n, i) => {
      expect(present(localMatrix(projected)[i])).toBeCloseTo(n, 9);
    });
    expect(output.assetFamilies).toEqual(draft.scene.assetFamilies);
    const image = present(
      Array.from(walkElements(output.elements)).find(
        ({ node }) => node.type === "image",
      ),
    ).node;
    expect(image.type === "image" && image.source.type).toBe("family");
    const saved = savedDraft(draft, source);
    expect(saved.exposedProperties).toEqual(draft.exposedProperties);
    expect(
      prepareGraphicPublication(saved, 1, 1).definition.editorSource,
    ).toEqual(source);
  });
  it("preserves native public IDs and pixel units when old item overrides combine", () => {
    const { draft, trusted } = validGroupFixture();
    const source = staticEditorSourceForDraft(draft, { fonts: trusted });
    const node = present(
      source.document.elements.find((n) => n.type === "text"),
    );
    draft.exposedProperties.push(
      {
        id: "legacy-pixel-tracking",
        nodeId: node.id,
        property: "letterSpacing",
      },
      { id: "legacy-wrap-mode", nodeId: node.id, property: "wrap" },
    );
    const saved = savedDraft(draft, source),
      definition = prepareGraphicPublication(saved, 1, 1).definition;
    const size = present(
      definition.exposedProperties.find(
        (p) => p.nodeId === node.id && p.property === "fontSize",
      ),
    );
    const result = resolveGraphicInstanceDocument(definition, {
      id: "legacy-usage",
      revision: 1,
      definitionRef: { id: definition.id, revision: definition.revision },
      variantId: null,
      overrides: {
        [size.id]: 96,
        "legacy-pixel-tracking": -2,
        "legacy-wrap-mode": "none",
      },
    });
    const text = present(
      Array.from(walkElements(result.elements)).find(
        ({ node: n }) => n.id === node.id,
      ),
    ).node;
    if (text.type !== "text") throw Error("text");
    expect(text.fontSize).toBe(96);
    expect(text.letterSpacing).toBe(-2);
    expect(text.wrap).toBe("none");
    expect(text.lineHeight).toBe(
      (node.fontSize * (node.lineHeight ?? 125)) / 100,
    );
    expect(text.appearance?.text).toBeUndefined();
  });
  it("marks the original pixel metrics when an imported node adopts modern text fitting", () => {
    const { draft, trusted } = validGroupFixture(),
      source = staticEditorSourceForDraft(draft, { fonts: trusted });
    const node = present(
      source.document.elements.find((n) => n.type === "text"),
    );
    node.textFit = "shrink";
    node.minFontSize = 24;
    node.maxLines = 1;
    const projected = present(
      Array.from(
        walkElements(compileStaticEditor(source, draft.scene).elements),
      ).find(({ node: n }) => n.id === node.id),
    ).node;
    if (projected.type !== "text") throw Error("text");
    expect(projected.appearance?.text).toMatchObject({
      mode: "shrink",
      metrics: "node",
    });
    expect(projected.letterSpacing).toBe(-1);
    const original = present(
      Array.from(walkElements(draft.scene.elements)).find(
        ({ node: n }) => n.id === node.id,
      ),
    ).node;
    expect(original.type === "text" && projected.lineHeight).toBe(
      original.type === "text" && original.lineHeight,
    );
  });
  it("prevents an editor source from injecting or altering immutable family descriptors", () => {
    const { draft, trusted } = validGroupFixture(),
      source = staticEditorSourceForDraft(draft, { fonts: trusted });
    const family = present(present(source.assetFamilies)[0]);
    family.compositionId = "untrusted-family";
    for (const variant of family.variants)
      variant.compositionId = family.compositionId;
    expect(() => compileStaticEditor(source, draft.scene)).toThrow(
      "editor_family_catalog_mismatch",
    );
  });
  it("preserves family preview binding until an explicit photo replacement", () => {
    const { draft, trusted } = validGroupFixture(),
      source = staticEditorSourceForDraft(draft, { fonts: trusted }),
      photo = present(source.document.elements.find((n) => n.type === "image"));
    const before = photo.imageFamily;
    expect(before).toBeDefined();
    photo.imageFamily = undefined;
    const output = compileStaticEditor(source, draft.scene),
      image = present(
        Array.from(walkElements(output.elements)).find(
          ({ node }) => node.id === photo.id,
        ),
      ).node;
    expect(image.type === "image" && image.source.type).toBe("asset");
    expect(output.assetFamilies).toEqual(draft.scene.assetFamilies);
  });
  it("keeps Scene trial defaults separate from design seeds, including an explicit cleared input", () => {
    const { draft, trusted } = validGroupFixture(),
      source = staticEditorSourceForDraft(draft, { fonts: trusted }),
      doc = source.document;
    const node = present(doc.elements.find((n) => n.type === "text")),
      field = present(doc.fields?.find((f) => f.id === node.fieldId));
    expect(field.default).not.toBe(node.text);
    expect(
      present(
        resolveGraphic(doc, {}, {}, { mode: "design" }).elements.find(
          (n) => n.id === node.id,
        ),
      ).text,
    ).toBe(node.text);
    expect(
      present(resolveGraphic(doc).elements.find((n) => n.id === node.id)).text,
    ).toBe(field.default);
    expect(
      present(
        resolveGraphic(doc, { [field.id]: "" }).elements.find(
          (n) => n.id === node.id,
        ),
      ).text,
    ).toBe("");
    const scene = compileStaticEditor(source, draft.scene),
      data = resolveSceneData({
        document: scene,
        data: { revision: 1, values: {} },
        output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
        runtimeVersion: RUNTIME_VERSION,
        timeMs: 0,
      });
    expect(data.text.get(node.id)).toBe(field.default);
    const photo = present(doc.elements.find((n) => n.type === "image")),
      imageField = present(doc.fields?.find((f) => f.id === photo.fieldId));
    expect(
      present(resolveGraphic(doc).elements.find((n) => n.id === photo.id))
        .source,
    ).toBe(imageField.defaultPreviewSource);
    const entered = present(
      resolveGraphic(doc, {
        [imageField.id]: { name: "교체", source: photo.source },
      }).elements.find((n) => n.id === photo.id),
    );
    expect(entered.imageFamily).toBeUndefined();
  });
  it("validates the canonical default preview against its actual persisted asset", () => {
    const { draft, trusted } = validGroupFixture(),
      source = staticEditorSourceForDraft(draft, { fonts: trusted });
    present(
      source.document.fields?.find((f) => f.type === "image"),
    ).defaultPreviewSource = "/unrelated.png";
    expect(() => compileStaticEditor(source, draft.scene)).toThrow(
      "editor_field_image_catalog_mismatch",
    );
  });
  it("preserves imported internal semantics during a normal duplicate operation", () => {
    const draft = fixture("rich"),
      source = importDraft(draft),
      node = present(source.document.elements.find((n) => n.type === "text"));
    const duplicated = duplicateGraphicElements(source.document, [node.id]);
    expect(present(duplicated.doc.elements.at(-1))).toMatchObject({
      textMetrics: "scene",
      verticalAlign: "middle",
      wrap: "grapheme",
      contentDefault: "field",
    });
  });
  it("diagnoses unsupported rendering properties rather than silently flattening them", () => {
    const draft = fixture("required");
    present(draft.scene.elements[0]).blendMode = "multiply";
    const result = inspectStaticEditorImport(draft, { fonts: fonts(draft) });
    expect(result.source).toBeNull();
    expect(result.issues[0]).toMatchObject({
      code: "scene-effects-unsupported",
    });
  });
  it("preserves unfinished authoring defaults while rejecting mismatched field kinds", () => {
    const { source } = staticEditorFixture();
    const field = present(
      source.document.fields?.find((f) => f.type === "text"),
    );
    expect(staticEditorSourceSchema.safeParse(source).success).toBe(true);
    field.required = true;
    field.default = "wrong";
    expect(staticEditorSourceSchema.safeParse(source).success).toBe(true);
    field.required = false;
    field.default = { type: "asset", asset: { id: "other", revision: 1 } };
    expect(staticEditorSourceSchema.safeParse(source).success).toBe(false);
  });
});
