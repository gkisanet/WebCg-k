import {
  canonicalJson,
  compileStaticEditor,
  cropInsideImageRegion,
  findElement,
  imageCropWithinRegion,
  parseGraphicDraft,
  parseRenderInput,
  prepareGraphicPublication,
  RUNTIME_VERSION,
  resolveGraphicInstanceDocument,
  resolveSceneData,
  resolveStaticEditorImage,
  resolveStaticImageOutput,
  type StaticEditorSource,
  sceneDocumentSchema,
  staticEditorProjectionError,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { imageGeometry } from "@webcg/scene";
import { describe, expect, it } from "vitest";
import { staticEditorFixture } from "./fixtures/static-editor";

function present<T>(value: T | undefined | null): T {
  if (value == null) throw Error("missing fixture");
  return value;
}
function fixture() {
  const { draft, source } = staticEditorFixture();
  const photo = present(
    source.document.elements.find((n) => n.type === "image"),
  );
  const original = present(
    draft.scene.assets.find((a) => a.url === photo.source),
  );
  const output = {
    id: "prepared-crop",
    revision: 1,
    url: "/prepared-crop.png",
  };
  const other = {
    id: "replacement-photo",
    revision: 1,
    url: "/replacement-photo.png",
  };
  draft.scene.assets.push(output, other);
  photo.imageCrop = { x: 0.1001, y: 0.2002, width: 0.2498, height: 0.1995 };
  source.imageOutputs = [
    {
      nodeId: photo.id,
      source: { id: original.id, revision: original.revision },
      output: { id: output.id, revision: output.revision },
      sourceRegion: { x: 0.1, y: 0.2, width: 0.25, height: 0.2 },
      originalPixels: { width: 8000, height: 5000 },
    },
  ];
  const scene = compileStaticEditor(source, draft.scene);
  const saved = parseGraphicDraft({ ...draft, editorSource: source, scene });
  return { source, photo, original, output, other, scene, saved };
}
function render(
  scene: ReturnType<typeof fixture>["scene"],
  values: Record<string, unknown> = {},
) {
  return {
    document: scene,
    data: { revision: 1, values },
    output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
    runtimeVersion: RUNTIME_VERSION,
    timeMs: 0,
  };
}
function photoNode(scene: ReturnType<typeof fixture>["scene"], id: string) {
  const node = present(findElement(scene.elements, id));
  if (node.type !== "image") throw Error("image");
  return node;
}

describe("immutable original crop to prepared output projection", () => {
  it("saves the original editor URL/crop while projecting exact ROI-local output coordinates", () => {
    const { source, photo, output, scene, saved } = fixture(),
      before = canonicalJson(source);
    expect(scene.schemaVersion).toBe(8);
    const node = photoNode(scene, photo.id);
    expect(node.source).toEqual({
      type: "asset",
      asset: { id: output.id, revision: output.revision },
    });
    expect(node.crop).toEqual(
      cropInsideImageRegion(
        present(photo.imageCrop),
        present(source.imageOutputs?.[0]).sourceRegion,
      ),
    );
    expect(node.appearance?.imageOutput).toMatchObject({
      crop: photo.imageCrop,
      originalPixels: { width: 8000, height: 5000 },
    });
    const reopened = parseGraphicDraft(JSON.parse(canonicalJson(saved)));
    expect(reopened.editorSource).toEqual(source);
    expect(staticEditorProjectionError(source, scene)).toBeNull();
    expect(canonicalJson(source)).toBe(before);
  });
  it("leaves a changed crop or photo on its original source when the prepared region no longer covers it", () => {
    const { source, photo, original, other, scene } = fixture();
    const outside = { x: 0.5, y: 0.2, width: 0.2, height: 0.2 };
    const projected = resolveStaticEditorImage(source, scene, photo, outside);
    expect(projected).toEqual({
      source: {
        type: "asset",
        asset: { id: original.id, revision: original.revision },
      },
      crop: outside,
    });
    photo.source = other.url;
    const next = compileStaticEditor(source, scene),
      node = photoNode(next, photo.id);
    expect(node.source).toEqual({
      type: "asset",
      asset: { id: other.id, revision: other.revision },
    });
    expect(node.crop).toEqual(photo.imageCrop);
    expect(node.appearance?.imageOutput).toBeUndefined();
    expect(next.schemaVersion).toBe(6);
  });
  it("cannot silently use a missing active output descriptor", () => {
    const { source, photo, scene, output } = fixture();
    scene.assets = scene.assets.filter((a) => a.id !== output.id);
    expect(() => resolveStaticEditorImage(source, scene, photo)).toThrow(
      "editor_image_output_unresolved",
    );
  });
  it("restores original-coordinate crops on a different explicit field image", () => {
    const { photo, output, other, scene } = fixture(),
      node = photoNode(scene, photo.id);
    const entered = {
      type: "asset" as const,
      asset: { id: other.id, revision: other.revision },
    };
    const data = resolveSceneData(
      render(scene, { [present(photo.fieldId)]: entered }),
    );
    const resolved = present(data.images.get(photo.id));
    expect(resolved).toEqual(entered);
    const geometry = resolveStaticImageOutput(node, resolved, scene);
    expect(geometry.crop).toEqual(photo.imageCrop);
    expect(geometry.logicalSize).toBeUndefined();
    const original = present(node.appearance?.imageOutput).source;
    const originalData = resolveSceneData(
      render(scene, { [present(photo.fieldId)]: original }),
    );
    expect(originalData.images.get(photo.id)).toEqual({
      type: "asset",
      asset: { id: output.id, revision: output.revision },
    });
  });
  it("uses the prepared output for a legacy image field default while preserving its original ref", () => {
    const { source, photo, original, output, scene } = fixture();
    photo.contentDefault = "field";
    const field = present(
      source.document.fields?.find((f) => f.id === photo.fieldId),
    );
    field.required = false;
    field.default = {
      type: "asset",
      asset: { id: original.id, revision: original.revision },
    };
    field.defaultPreviewSource = original.url;
    const compiled = compileStaticEditor(source, scene);
    expect(compiled.fields.find((f) => f.id === field.id)?.default).toEqual(
      field.default,
    );
    expect(resolveSceneData(render(compiled)).images.get(photo.id)).toEqual({
      type: "asset",
      asset: { id: output.id, revision: output.revision },
    });
  });
  it.each(["cover", "contain"] as const)(
    "keeps %s fit geometry exact despite one-pixel resize aspect rounding",
    (fit) => {
      const { source, photo, scene } = fixture();
      photo.fit = fit;
      const compiled = compileStaticEditor(source, scene),
        node = photoNode(compiled, photo.id);
      const projected = resolveStaticImageOutput(
        node,
        present(resolveSceneData(render(compiled)).images.get(photo.id)),
        compiled,
      );
      const prepared = imageGeometry(
        { width: 1199, height: 599 },
        { ...node, crop: projected.crop },
        1,
        "image",
        projected.logicalSize,
      );
      const original = imageGeometry(
        { width: 8000, height: 5000 },
        { ...node, crop: present(photo.imageCrop) },
        1,
      );
      expect(prepared.destinationRect).toEqual(original.destinationRect);
      expect(prepared.requiredPixels).toEqual(original.requiredPixels);
      expect(prepared.sourceRect.width).toBeCloseTo(1199 * node.crop.width, 9);
      expect(prepared.sourceRect.height).toBeCloseTo(599 * node.crop.height, 9);
    },
  );
  it("keeps native legacy crop IDs in original units, including sub-0.01 corrections and other overrides", () => {
    const { source, photo, saved, scene, original, output } = fixture();
    saved.exposedProperties = [
      { id: "old-crop-id", nodeId: photo.id, property: "crop" },
      { id: "old-opacity-id", nodeId: photo.id, property: "opacity" },
    ];
    const definition = prepareGraphicPublication(saved, 1, 1).definition;
    const instance = {
      id: "item",
      revision: 1,
      definitionRef: { id: definition.id, revision: definition.revision },
      variantId: null,
      overrides: {
        "old-crop-id": { x: 0.11, y: 0.22, width: 0.001, height: 0.002 },
        "old-opacity-id": 0.7,
      },
    };
    const inside = resolveGraphicInstanceDocument(definition, instance),
      node = photoNode(inside, photo.id);
    expect(node.source).toEqual({
      type: "asset",
      asset: { id: output.id, revision: output.revision },
    });
    expect(node.crop.width).toBeCloseTo(0.004, 12);
    expect(node.crop.height).toBeCloseTo(0.01, 12);
    expect(node.opacity).toBe(0.7);
    expect(node.appearance?.imageOutput?.crop).toEqual(
      instance.overrides["old-crop-id"],
    );
    instance.overrides["old-crop-id"] = {
      x: 0.5,
      y: 0.2,
      width: 0.2,
      height: 0.2,
    };
    const outside = photoNode(
      resolveGraphicInstanceDocument(definition, instance),
      photo.id,
    );
    expect(outside.source).toEqual({
      type: "asset",
      asset: { id: original.id, revision: original.revision },
    });
    expect(outside.crop).toEqual(instance.overrides["old-crop-id"]);
    expect(outside.appearance?.imageOutput).toBeUndefined();
    expect(outside.opacity).toBe(0.7);
    expect(staticEditorProjectionError(source, scene)).toBeNull();
  });
  it("recompiles an editor imageCrop correction while retaining other native overrides", () => {
    const { source, photo, saved } = fixture();
    photo.exposed = ["imageCrop"];
    const next = compileStaticEditor(source, saved.scene);
    saved.scene = next;
    saved.editorSource = source;
    saved.exposedProperties = [
      { id: "native-opacity", nodeId: photo.id, property: "opacity" },
    ];
    saved.editorExposedProperties = [
      { id: "editor-crop", nodeId: photo.id, property: "imageCrop" },
    ];
    const definition = prepareGraphicPublication(saved, 1, 1).definition;
    const output = resolveGraphicInstanceDocument(definition, {
      id: "item",
      revision: 1,
      definitionRef: { id: definition.id, revision: definition.revision },
      variantId: null,
      editorOverrides: {
        "editor-crop": { x: 0.11, y: 0.22, width: 0.04, height: 0.06 },
      },
      overrides: {
        "native-opacity": 0.4,
      },
    });
    const node = photoNode(output, photo.id);
    expect(node.appearance?.imageOutput?.crop).toEqual({
      x: 0.11,
      y: 0.22,
      width: 0.04,
      height: 0.06,
    });
    expect(node.crop).toMatchObject({ width: 0.16, height: 0.3 });
    expect(node.opacity).toBe(0.4);
  });
  it("matches a source family and its exact catalog members, while another family keeps its own crop", () => {
    const { source, photo, scene, original, other, output } = fixture();
    const family = {
      id: "photo-family",
      revision: 1,
      compositionId: "composition",
      canonicalWidth: 8000,
      canonicalHeight: 5000,
      variants: [
        {
          id: "original",
          asset: { id: original.id, revision: original.revision },
          pixelWidth: 1600,
          pixelHeight: 1000,
          sha256: "1".repeat(64),
          compositionId: "composition",
          orientation: "normalized" as const,
        },
        {
          id: "other-size",
          asset: { id: other.id, revision: other.revision },
          pixelWidth: 800,
          pixelHeight: 500,
          sha256: "2".repeat(64),
          compositionId: "composition",
          orientation: "normalized" as const,
        },
      ],
    };
    source.assetFamilies = [family];
    scene.assetFamilies = [family];
    photo.imageFamily = {
      id: family.id,
      revision: family.revision,
      previewSource: photo.source,
    };
    const compiled = compileStaticEditor(source, scene),
      node = photoNode(compiled, photo.id);
    for (const value of [
      {
        type: "family" as const,
        family: { id: family.id, revision: family.revision },
      },
      {
        type: "asset" as const,
        asset: { id: other.id, revision: other.revision },
      },
    ])
      expect(resolveStaticImageOutput(node, value, compiled).source).toEqual({
        type: "asset",
        asset: { id: output.id, revision: output.revision },
      });
    const otherFamily = {
      type: "family" as const,
      family: { id: "another-family", revision: 1 },
    };
    expect(resolveStaticImageOutput(node, otherFamily, compiled)).toEqual({
      source: otherFamily,
      crop: photo.imageCrop,
    });
  });
  it("requires new output semantics to declare Scene8 and rejects older render runtimes", () => {
    const { scene } = fixture();
    expect(parseRenderInput(render(scene)).document.schemaVersion).toBe(8);
    for (const runtimeVersion of ["scene/0.7.0", "scene/0.8.0", "scene/0.9.0"])
      expect(() =>
        parseRenderInput({ ...render(scene), runtimeVersion }),
      ).toThrow("scene/0.10.0");
    expect(
      sceneDocumentSchema.safeParse({ ...scene, schemaVersion: 7 }).success,
    ).toBe(false);
    expect(
      sceneDocumentSchema.safeParse({ ...scene, schemaVersion: 6 }).success,
    ).toBe(false);
  });
  it("retains existing Scene6/0.8 and Scene7/0.9 acceptance and upgrades native text metric fitting only when used", () => {
    const { source, draft } = staticEditorFixture();
    expect(
      parseRenderInput({
        ...render(draft.scene),
        runtimeVersion: "scene/0.8.0",
      }).document.schemaVersion,
    ).toBe(6);
    const group = present(source.document.groups[0]);
    group.hidden = false;
    const grouped = compileStaticEditor(source, draft.scene);
    expect(grouped.schemaVersion).toBe(7);
    expect(
      parseRenderInput({ ...render(grouped), runtimeVersion: "scene/0.9.0" })
        .document.schemaVersion,
    ).toBe(7);
    const text = present(
      source.document.elements.find((n) => n.type === "text"),
    );
    text.textMetrics = "scene";
    text.textFit = "shrink";
    const upgraded = compileStaticEditor(source, draft.scene);
    expect(upgraded.schemaVersion).toBe(8);
    expect(() =>
      parseRenderInput({ ...render(upgraded), runtimeVersion: "scene/0.9.0" }),
    ).toThrow("scene/0.10.0");
  });
  it("rejects unrelated stamp coordinates rather than painting a plausible different crop", () => {
    const { scene, photo } = fixture();
    const malformed = structuredClone(scene),
      node = photoNode(malformed, photo.id);
    node.crop.x += 0.01;
    expect(sceneDocumentSchema.safeParse(malformed).success).toBe(false);
  });
  it("requires unique existing picture bindings and a genuine separate output asset", () => {
    const { source } = fixture();
    const binding = present(source.imageOutputs?.[0]);
    expect(
      staticEditorSourceSchema.safeParse({
        ...source,
        imageOutputs: [binding, binding],
      }).success,
    ).toBe(false);
    expect(
      staticEditorSourceSchema.safeParse({
        ...source,
        imageOutputs: [{ ...binding, output: binding.source }],
      }).success,
    ).toBe(false);
    expect(
      staticEditorSourceSchema.safeParse({
        ...source,
        imageOutputs: [{ ...binding, nodeId: "missing" }],
      }).success,
    ).toBe(false);
  });
  it("uses the exact floor/ceil ROI returned by preparation rather than substituting the requested crop", () => {
    const source: StaticEditorSource = fixture().source,
      binding = present(source.imageOutputs?.[0]);
    const crop = { x: 0.10001, y: 0.20001, width: 0.2499, height: 0.1999 };
    expect(imageCropWithinRegion(crop, binding.sourceRegion)).toBe(true);
    const mapped = cropInsideImageRegion(crop, binding.sourceRegion);
    expect(mapped.x).toBeCloseTo(0.00004, 12);
    expect(mapped.y).toBeCloseTo(0.00005, 12);
    expect(mapped.width).toBeCloseTo(0.9996, 12);
    expect(mapped.height).toBeCloseTo(0.9995, 12);
  });
});
