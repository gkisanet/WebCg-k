import {
  canonicalJson,
  compileStaticEditor,
  editorFontWeight,
  type GraphicDraft,
  imageCropWithinRegion,
  type ProgramSlotField,
  parseGraphicDraft,
  RUNTIME_VERSION,
  type SceneDocument,
  type StaticEditorSource,
  staticEditorAssetFace,
  staticEditorFontFamilies,
  staticEditorNodeLocked,
  staticEditorSourceSchema,
  walkElements,
} from "@webcg/contracts";
import { imageGeometry, imageOutputScales } from "@webcg/scene";
import type { GraphicEditorDraft } from "../../features/graphic-editor/GraphicWorkbenchSurface";
import { withLinkedCueEditing } from "../../features/graphic-editor/graphic-cue-editing";
import { previousGraphicFieldId } from "../../features/graphic-editor/graphic-fields";
import { graphicImageAssetPath } from "../../features/graphic-editor/graphic-image-source";
import {
  type GraphicApi,
  type Page,
  type RegisteredFont,
  RequestError,
  type ResourceScope,
  type StoredAsset,
} from "../../services/api";
import {
  staticEditorLegacyProperty,
  staticEditorSourceForDraft,
  type TrustedStaticEditorFont,
} from "./static-editor-document";

type ImageRecord = Extract<StoredAsset, { kind: "image" }>;
type Ref = { id: string; revision: number };
const refKey = (ref: Ref) =>
  canonicalJson({ id: ref.id, revision: ref.revision });
const fullRegion = { x: 0, y: 0, width: 1, height: 1 };
// A real, transparent 1×1 PNG; never a reference portrait or a guessed image URL.
const emptyPng =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==";

type EditorFace = Pick<
  StaticEditorSource["fonts"][number],
  "family" | "weight"
>;

/** Freeze only faces reachable through the public selectors. Boolean legacy
 * weight corrections mean 400/700; a family still renders its nearest real
 * weight. Fixed partial formatting and the uncorrected face remain intact. */
export function staticEditorRequiredFaces(
  document: StaticEditorSource["document"],
): EditorFace[] {
  const faces = new Map<string, EditorFace>();
  const add = (face: EditorFace) =>
    faces.set(`${face.family}:${face.weight}`, face);
  for (const node of document.elements) {
    if (node.type !== "text") continue;
    add({
      family: node.fontFamily ?? "suit",
      weight: editorFontWeight(node) as EditorFace["weight"],
    });
    for (const run of node.textFormatting?.runs ?? [])
      if (run.style.font) add(run.style.font);
    if (staticEditorNodeLocked(document, node)) continue;
    const familyPublic = node.exposed?.includes("fontFamily");
    const weightPublic = node.exposed?.includes("fontWeight");
    const boldPublic = node.exposed?.includes("bold");
    if (!familyPublic && !weightPublic && !boldPublic) continue;
    const families = familyPublic
      ? staticEditorFontFamilies
      : [node.fontFamily ?? "suit"];
    // A public boolean need not be applied. A family-only correction or bold
    // reset still renders the source's original preferred numeric weight.
    const originalPreferred = node.fontWeight ?? (node.bold ? 700 : 400);
    const preferredWeights = weightPublic
      ? [400, 500, 700]
      : boldPublic
        ? [originalPreferred, 400, 700]
        : [originalPreferred];
    for (const family of families)
      for (const fontWeight of preferredWeights)
        add({
          family,
          weight: editorFontWeight({
            ...node,
            fontFamily: family,
            fontWeight,
          }) as EditorFace["weight"],
        });
  }
  return [...faces.values()];
}

/** Preserves the original public IDs and their Scene units. New editor controls
 * use their separate namespace, so cue adjustments never change units on save. */
export function projectStaticEditorDraft(
  before: GraphicDraft,
  source: StaticEditorSource,
  scene: SceneDocument,
  title: string,
): GraphicDraft {
  const nodes = new Set<string>();
  for (const { node } of walkElements(scene.elements)) nodes.add(node.id);
  const legacy = before.exposedProperties.filter((property) => {
    if (!nodes.has(property.nodeId)) return false;
    const node = source.document.elements.find(
      (node) => node.id === property.nodeId,
    );
    if (!node) return false; // Group corrections are not connected inputs.
    const key = staticEditorLegacyProperty(node, property.property);
    return !!key && !!node.exposed?.includes(key);
  });
  const editor = source.document.elements.flatMap((node) =>
    (node.exposed ?? []).flatMap((property) => {
      const old = before.editorExposedProperties?.find(
        (p) => p.nodeId === node.id && p.property === property,
      );

      // Existing native fields remain addressable through their original IDs.
      if (
        legacy.some(
          (p) =>
            p.nodeId === node.id &&
            staticEditorLegacyProperty(node, p.property) === property,
        )
      )
        return [];
      return [
        { id: old?.id ?? crypto.randomUUID(), nodeId: node.id, property },
      ];
    }),
  );
  const previousDocument = before.editorSource?.document ?? {
    fields: before.scene.fields.map((field) => ({
      id: field.id,
      type: field.type === "string" ? "text" : "image",
    })),
    elements: [...walkElements(before.scene.elements)].map(({ node }) => ({
      id: node.id,
      fieldId: "fieldId" in node ? (node.fieldId ?? undefined) : undefined,
    })),
  };
  return parseGraphicDraft({
    ...before,
    metadata: { ...before.metadata, title: title.trim() },
    editorSource: source,
    scene,
    form: scene.fields.map((field) => {
      const previousId = previousGraphicFieldId(
        previousDocument,
        source.document,
        field.id,
      );
      const previous = before.form.find((f) => f.fieldId === previousId);
      return {
        ...(previous ?? { help: "", semanticId: null }),
        fieldId: field.id,
      };
    }),
    elementMetadata: source.document.elements.map((node) => ({
      nodeId: node.id,
      label: node.name || node.id,
      locked: staticEditorNodeLocked(source.document, node),
    })),
    exposedProperties: legacy,
    editorExposedProperties: editor,
  });
}

/** Resources belong to one verified actor/workspace. Preparatory uploads retain
 * their own keys; an identical retry cannot create a different output binding. */
export class StaticEditorResources {
  private records = new Map<string, StoredAsset>();
  private commands = new Map<string, string>();
  private registered?: RegisteredFont[];
  constructor(
    private readonly api: GraphicApi,
    private readonly origin: string,
  ) {}
  private key(action: string, body: unknown) {
    const identity = canonicalJson({ action, body });
    let key = this.commands.get(identity);
    if (!key) {
      key = crypto.randomUUID();
      this.commands.set(identity, key);
    }
    return key;
  }
  private accept(value: StoredAsset, expected?: Ref) {
    const record = this.api.asset(value);
    if (
      !record.descriptor ||
      record.descriptor.id !== record.id ||
      record.descriptor.revision !== record.revision ||
      !/^[0-9a-f]{64}$/.test(record.sha256 ?? "")
    )
      throw new Error("invalid_asset_response");
    if (
      expected &&
      (record.id !== expected.id || record.revision !== expected.revision)
    )
      throw new Error("asset_identity_mismatch");
    this.records.set(refKey(record), record);
    return record;
  }
  async asset(ref: Ref) {
    if (!this.api.allowed("asset.use"))
      throw new RequestError(403, "forbidden");
    const previous = this.records.get(refKey(ref));
    if (previous) return previous;
    const value = this.accept(
      await this.api.request<StoredAsset>(
        `/assets/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
      ),
      ref,
    );
    return value;
  }
  async trustedFonts(scene: SceneDocument): Promise<TrustedStaticEditorFont[]> {
    return Promise.all(
      scene.fonts.map(async (descriptor) => {
        const asset = await this.asset(descriptor);
        if (
          asset.kind !== "font" ||
          canonicalJson(asset.descriptor) !== canonicalJson(descriptor) ||
          !asset.sha256
        )
          throw new Error(`서체 원본을 확인할 수 없습니다: ${descriptor.id}`);
        return { descriptor, sha256: asset.sha256 };
      }),
    );
  }
  private async listFonts() {
    let after: string | null = null;
    const cursors = new Set<string>();
    do {
      const page: Page<StoredAsset> = await this.api.request(
        `/assets?kind=font&scope=all&limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
      );
      for (const value of page.items) {
        if (this.accept(value).kind !== "font")
          throw new Error("invalid_font_response");
      }
      after = page.nextCursor;
      if (after && cursors.has(after)) throw new Error("invalid_cursor");
      if (after) cursors.add(after);
    } while (after);
  }
  private async font(family: string, weight: number, scope: ResourceScope) {
    const matches = (value: StoredAsset) => {
      const face =
        value.kind === "font" && value.sha256
          ? staticEditorAssetFace({
              ...value.descriptor,
              sha256: value.sha256,
            })
          : null;
      return (
        face &&
        face.family === family &&
        face.weight === weight &&
        (scope === "private" || value.access.workspaceUsable)
      );
    };
    let existing = [...this.records.values()].find(matches);
    if (!existing) {
      await this.listFonts();
      existing = [...this.records.values()].find(matches);
    }
    if (existing?.kind === "font") return existing;
    if (!this.api.allowed("font.register"))
      throw new Error(
        `선택한 서체를 등록할 권한이 없습니다: ${family} ${weight}`,
      );
    this.registered ??= (
      await this.api.request<{ items: RegisteredFont[] }>("/registered-fonts")
    ).items;
    if (!Array.isArray(this.registered))
      throw new Error("invalid_registered_font_response");
    const item = this.registered.find((entry) => {
      const face = entry.sha256
        ? staticEditorAssetFace({ ...entry, sha256: entry.sha256 })
        : null;
      return face && face.family === family && face.weight === weight;
    });
    if (!item)
      throw new Error(
        `서버에 등록된 서체를 찾을 수 없습니다: ${family} ${weight}`,
      );
    const body = { registeredKey: item.key };
    const value = this.accept(
      await this.api.json<StoredAsset>(
        "/assets/fonts",
        "POST",
        body,
        this.key("font", body),
      ),
    );
    if (value.kind !== "font" || !matches(value))
      throw new Error("font_face_mismatch");
    return value;
  }
  private async emptyImage(scope: ResourceScope) {
    const bytes = Uint8Array.from(atob(emptyPng), (value) =>
      value.charCodeAt(0),
    );
    const value = this.accept(
      await this.api.request<StoredAsset>(
        `/assets/images?scope=${scope}&name=${encodeURIComponent("빈 이미지")}&fileName=empty.png`,
        {
          method: "POST",
          body: bytes,
          headers: {
            "Content-Type": "image/png",
            "Idempotency-Key": this.key("empty-image", scope),
          },
        },
      ),
    );
    if (value.kind !== "image" || value.width !== 1 || value.height !== 1)
      throw new Error("empty_image_mismatch");
    return value;
  }
  async prepare(
    before: GraphicDraft,
    value: GraphicEditorDraft,
    scope: ResourceScope,
  ): Promise<GraphicDraft> {
    if (!this.api.allowed("draft.edit"))
      throw new RequestError(403, "forbidden");
    if (before.workspaceId !== this.api.workspace)
      throw new Error("graphic_workspace_mismatch");
    const source: StaticEditorSource = before.editorSource
      ? structuredClone(before.editorSource)
      : staticEditorSourceForDraft(before, {
          fonts: await this.trustedFonts(before.scene),
        });
    // The UI source remains editable; output bindings are stored beside it.
    source.document = staticEditorSourceSchema.shape.document.parse(
      withLinkedCueEditing(value.document),
    );
    const alive = new Set(
      source.document.elements
        .filter((node) => node.type === "image")
        .map((node) => node.id),
    );
    source.imageOutputs = source.imageOutputs?.filter((binding) =>
      alive.has(binding.nodeId),
    );
    const fonts = [...before.scene.fonts],
      assets = [...before.scene.assets];
    const addImage = (record: ImageRecord) => {
      if (
        !assets.some(
          (item) => item.id === record.id && item.revision === record.revision,
        )
      )
        assets.push(record.descriptor);
    };
    for (const face of staticEditorRequiredFaces(source.document)) {
      if (
        source.fonts.some(
          (font) => font.family === face.family && font.weight === face.weight,
        )
      )
        continue;
      const record = await this.font(face.family, face.weight, scope);
      if (
        !fonts.some(
          (font) => font.id === record.id && font.revision === record.revision,
        )
      )
        fonts.push(record.descriptor);
      source.fonts.push({
        ...face,
        font: { id: record.id, revision: record.revision },
      } as StaticEditorSource["fonts"][number]);
    }
    if (
      source.document.elements.some((node) => node.type === "image") ||
      source.document.fields?.some((field) => field.type === "image")
    ) {
      if (!source.emptyImage) {
        if (!this.api.allowed("asset.upload"))
          throw new Error("빈 사진 출력을 위한 자산 등록 권한이 필요합니다.");
        const empty = await this.emptyImage(scope);
        addImage(empty);
        source.emptyImage = { id: empty.id, revision: empty.revision };
      }
    }
    const pictures = new Map<string, ImageRecord>();
    for (const node of source.document.elements) {
      if (node.type !== "image" || !node.source) continue;
      const ref = graphicImageAssetPath(
        node.source,
        this.api.base,
        this.origin,
      );
      const asset = await this.asset(ref);
      if (
        asset.kind !== "image" ||
        asset.descriptor.url !== node.source ||
        (scope === "workspace" && !asset.access.workspaceUsable)
      )
        throw new Error("사진의 워크스페이스·공유 범위를 확인하세요.");
      addImage(asset);
      pictures.set(node.id, asset);
    }
    let scene = compileStaticEditor(source, { ...before.scene, fonts, assets });
    const scales = imageOutputScales({
      document: scene,
      data: { revision: 1, values: {} },
      runtimeVersion: RUNTIME_VERSION,
      output: { width: 3840, height: 2160, imageQuality: "allow-upscale" },
      timeMs: 0,
    });
    const sceneImages = new Map<
      string,
      Extract<SceneDocument["elements"][number], { type: "image" }>
    >();
    for (const { node } of walkElements(scene.elements))
      if (node.type === "image") sceneImages.set(node.id, node);
    for (const node of source.document.elements) {
      const asset = pictures.get(node.id),
        leaf = sceneImages.get(node.id);
      if (!asset?.original || !leaf || !this.api.allowed("asset.upload"))
        continue;
      const crop = node.imageCrop ?? fullRegion;
      const geometry = imageGeometry(
        asset.original,
        { ...leaf, crop },
        scales.get(node.id) ?? { width: 1, height: 1 },
      );
      const wanted =
        asset.original.mimeType === "image/svg+xml"
          ? geometry.requiredPixels
          : imagePreparationPixels(
              crop,
              asset.original,
              geometry.requiredPixels,
            );
      const binding = source.imageOutputs?.find(
        (binding) =>
          binding.nodeId === node.id &&
          binding.source.id === asset.id &&
          binding.source.revision === asset.revision &&
          imageCropWithinRegion(crop, binding.sourceRegion),
      );
      if (binding) {
        const output = await this.asset(binding.output);
        if (
          output.kind === "image" &&
          (output.width * crop.width) / binding.sourceRegion.width >=
            geometry.requiredPixels.width &&
          (output.height * crop.height) / binding.sourceRegion.height >=
            geometry.requiredPixels.height
        )
          continue;
      } else if (
        crop.x === 0 &&
        crop.y === 0 &&
        crop.width === 1 &&
        crop.height === 1 &&
        asset.width >= geometry.requiredPixels.width &&
        asset.height >= geometry.requiredPixels.height
      )
        continue;
      const body = { sourceRegion: crop, pixels: wanted };
      const result = await this.api.json<{
        asset: StoredAsset;
        sourceRegion: typeof crop;
        originalPixels: { width: number; height: number };
        pixels: { width: number; height: number };
      }>(
        `/assets/${encodeURIComponent(asset.id)}/revisions/${asset.revision}/derivatives`,
        "POST",
        body,
        this.key("image-output", {
          asset: { id: asset.id, revision: asset.revision },
          ...body,
        }),
      );
      const output = this.accept(result.asset);
      if (
        output.kind !== "image" ||
        result.originalPixels.width !== asset.original.width ||
        result.originalPixels.height !== asset.original.height ||
        output.width !== result.pixels.width ||
        output.height !== result.pixels.height ||
        !imageCropWithinRegion(crop, result.sourceRegion)
      )
        throw new Error("image_output_response_mismatch");
      addImage(output);
      source.imageOutputs = [
        ...(source.imageOutputs ?? []).filter(
          (binding) => binding.nodeId !== node.id,
        ),
        {
          nodeId: node.id,
          source: { id: asset.id, revision: asset.revision },
          output: { id: output.id, revision: output.revision },
          sourceRegion: result.sourceRegion,
          originalPixels: result.originalPixels,
        },
      ];
    }
    if (!this.api.allowed("draft.edit"))
      throw new RequestError(403, "forbidden");
    scene = compileStaticEditor(source, { ...before.scene, fonts, assets });
    return projectStaticEditorDraft(before, source, scene, value.title);
  }
}

/** The derivative API encloses the requested crop in whole original pixels and
 * resizes that larger ROI. Include both that margin and resize rounding rather
 * than claiming a fractional crop has as many pixels as the whole bitmap. */
export function imagePreparationPixels(
  crop: { x: number; y: number; width: number; height: number },
  original: { width: number; height: number },
  required: { width: number; height: number },
) {
  const left = Math.floor(crop.x * original.width),
    top = Math.floor(crop.y * original.height),
    right = Math.min(
      original.width,
      Math.ceil((crop.x + crop.width) * original.width),
    ),
    bottom = Math.min(
      original.height,
      Math.ceil((crop.y + crop.height) * original.height),
    );
  const width = right - left,
    height = bottom - top;
  const scale = Math.max(
    Math.ceil((required.width * width) / (crop.width * original.width)) / width,
    Math.ceil((required.height * height) / (crop.height * original.height)) /
      height,
  );
  return boundedImagePixels({
    width: Math.ceil(width * scale) + 1,
    height: Math.ceil(height * scale) + 1,
  });
}

export function boundedImagePixels(size: { width: number; height: number }) {
  const scale = Math.min(
    1,
    16384 / size.width,
    16384 / size.height,
    Math.sqrt(16777216 / (size.width * size.height)),
  );
  return {
    width: Math.max(1, Math.floor(size.width * scale)),
    height: Math.max(1, Math.floor(size.height * scale)),
  };
}

export function emptyStaticEditorDraft(
  workspaceId: string,
  title: string,
  programId = "",
  slot?: { id: string; fields?: readonly ProgramSlotField[] },
): GraphicDraft {
  const id = crypto.randomUUID(),
    graphicId = crypto.randomUUID();
  const fields = (slot?.fields ?? []).map((f) => ({
    id: f.key,
    label: f.label,
    type: f.type,
    required: Boolean(f.required),
  }));
  const editorSource: StaticEditorSource = {
    schemaVersion: 1,
    document: {
      width: 1920,
      height: 1080,
      elements: [],
      groups: [],
      fields,
    },
    fonts: [],
  };
  const scene = compileStaticEditor(editorSource, {
    id: graphicId,
    revision: 1,
    fonts: [],
    assets: [],
  });
  return parseGraphicDraft({
    schemaVersion: 1,
    workspaceId,
    id,
    graphicId,
    revision: 1,
    basePublication: null,
    metadata: {
      title: title.trim(),
      programIds: programId ? [programId] : [],
      purposeRef: programId && slot ? { programId, id: slot.id } : null,
    },
    scene,
    editorSource,
    form: fields.map((f) => ({
      fieldId: f.id,
      help: "",
      semanticId: f.id,
    })),
    elementMetadata: [],
    exposedProperties: [],
    editorExposedProperties: [],
  });
}

/** New resource identities; internal layer/field IDs stay local to the copy. */
export function copyStaticEditorDraft(before: GraphicDraft): GraphicDraft {
  const graphicId = crypto.randomUUID();
  return parseGraphicDraft({
    ...structuredClone(before),
    id: crypto.randomUUID(),
    graphicId,
    revision: 1,
    basePublication: null,
    scene: { ...structuredClone(before.scene), id: graphicId, revision: 1 },
  });
}
