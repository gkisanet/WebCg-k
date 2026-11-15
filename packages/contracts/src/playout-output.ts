import { z } from "zod";
import {
  type GraphicPublication,
  graphicPublicationSchema,
  isCuesheetHtml,
} from "./authoring";
import {
  type GraphicDataAssets,
  graphicDataAssetsSchema,
  materializeGraphicUsage,
} from "./authoring-render";
import { htmlValuesSchema } from "./html-assets";
import {
  type HtmlGraphicPublication,
  htmlPublicationSchema,
} from "./html-cuesheet";
import {
  type PlayoutBlock,
  playoutBlockSchema,
  playoutBlocksAtPosition,
  playoutGuSchema,
  playoutProjectSchema,
  previewPlayoutBlocks,
  validatePlayoutSequence,
  validatePlayoutStepBoundaries,
} from "./playout";
import {
  playoutLayoutSection,
  readPlayoutSourceOrigin,
  validatePlayoutEntrySource,
} from "./playout-origin";
import {
  htmlAssetsMatchManifest,
  materializeHtmlPlayoutInput,
  materializeNativeMotionPlayoutInput,
  playoutInputAssetDescriptors,
  playoutRenderInputSchema,
  validatePlayoutRenderLayer,
} from "./playout-render-input";
import { RUNTIME_VERSION, renderInputSchema } from "./scene";
import { sceneDocumentStructureSchema } from "./scene-v3";
import { canonicalJson, graphicReferenceSchema, id, revision } from "./values";

export const playoutOutputProfileSchema = z.enum(["hd", "uhd"]);
export type PlayoutOutputProfile = z.infer<typeof playoutOutputProfileSchema>;

/** An output profile is fixed independently of monitor size, browser DPR or GU. */
export function playoutOutputSettings(profile: PlayoutOutputProfile) {
  playoutOutputProfileSchema.parse(profile);
  return {
    width: profile === "hd" ? 1920 : 3840,
    height: profile === "hd" ? 1080 : 2160,
    imageQuality: "strict" as const,
  };
}

export const preparePlayoutOutputSchema = z
  .strictObject({
    automationRunId: id.optional(),
    expectedRevision: revision.min(1),
    sequenceId: id,
    blockId: id.optional(),
    htmlPreview: z
      .strictObject({ inputs: htmlValuesSchema, step: id })
      .optional(),
    positionGu: playoutGuSchema.optional(),
    profile: playoutOutputProfileSchema,
  })
  .refine(
    (request) =>
      (request.blockId !== undefined) !== (request.positionGu !== undefined),
    "Select a block or a playhead position.",
  )
  .refine(
    (request) => !request.htmlPreview || !!request.blockId,
    "HTML preview requires a block.",
  );
export type PreparePlayoutOutput = z.infer<typeof preparePlayoutOutputSchema>;

/** Personal working inputs are frozen into a preparation, never written over the project. */
export function playoutOutputPreviewProject(
  projectValue: unknown,
  requestValue: unknown,
) {
  const project = playoutProjectSchema.parse(projectValue);
  const request = preparePlayoutOutputSchema.parse(requestValue);
  if (request.htmlPreview) {
    const block = project.sequences
      .find((s) => s.id === request.sequenceId)
      ?.blocks.find((b) => b.id === request.blockId);
    if (!block || !isCuesheetHtml(block.usage))
      throw Error("html_preview_target_required");
    block.usage.htmlInputs = request.htmlPreview.inputs;
    block.usage.htmlStep = request.htmlPreview.step;
  }
  return project;
}

/** Source review history is controller-only and must not enter output payloads. */
const {
  sourceCheckpoint: _checkpointSchema,
  sourceSeed: _seedSchema,
  sourceDeletedRevision: _deletedSchema,
  ...outputBlockFields
} = playoutBlockSchema.shape;
export const playoutOutputBlockSchema = z
  .strictObject(outputBlockFields)
  .superRefine((block, context) => {
    try {
      validatePlayoutEntrySource(block);
      validatePlayoutStepBoundaries(block);
    } catch {
      context.addIssue({
        code: "custom",
        message: "출력 블록의 원천 출처가 일치하지 않습니다.",
      });
    }
  });

export function playoutOutputBlock(block: PlayoutBlock) {
  const {
    sourceCheckpoint: _checkpoint,
    sourceSeed: _seed,
    sourceDeletedRevision: _deleted,
    ...outputBlock
  } = block;
  return playoutOutputBlockSchema.parse(outputBlock);
}

/** Server-owned event provenance, included in preparation and snapshot digests. */
export const playoutAlertPinSchema = z.strictObject({
  actorId: id,
  runId: id,
  version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  expiresAt: z.string().datetime(),
});

/** A fixed candidate is neither renderer-ready nor accepted/applied/on-air state. */
export const playoutOutputCandidateSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    workspaceId: id,
    project: graphicReferenceSchema,
    sequence: graphicReferenceSchema,
    targetBlockId: id.nullable(),
    positionGu: playoutGuSchema.optional(),
    profile: playoutOutputProfileSchema,
    output: renderInputSchema.shape.output,
    layers: z
      .array(
        z.strictObject({
          block: playoutOutputBlockSchema,
          alert: playoutAlertPinSchema.optional(),
          input: playoutRenderInputSchema,
        }),
      )
      .max(16),
    paintOrder: z.array(id).max(16),
  })
  .superRefine((candidate, context) => {
    const fail = (path: (string | number)[], message: string) =>
      context.addIssue({ code: "custom", path, message });
    if (
      canonicalJson(candidate.output) !==
      canonicalJson(playoutOutputSettings(candidate.profile))
    )
      fail(
        ["output"],
        "출력 후보는 고정된 HD/UHD strict 프로필을 사용해야 합니다.",
      );
    const byId = new Map(
      candidate.layers.map((layer) => [layer.block.id, layer]),
    );
    if (byId.size !== candidate.layers.length)
      fail(["layers"], "출력 후보 블록 ID 중복");
    if (
      candidate.paintOrder.length !== candidate.layers.length ||
      new Set(candidate.paintOrder).size !== candidate.paintOrder.length ||
      candidate.paintOrder.some((blockId) => !byId.has(blockId))
    )
      fail(["paintOrder"], "출력 후보의 명시적 합성 순서를 확인하세요.");
    for (const [index, layer] of candidate.layers.entries()) {
      if (layer.block.usage.workspaceId !== candidate.workspaceId)
        fail(["layers", index, "block"], "출력 후보 작업공간이 다릅니다.");
      if (
        layer.block.usage.id !== layer.block.id ||
        layer.block.usage.parentId !== layer.block.parentBlockId
      )
        fail(["layers", index, "block"], "출력 후보 블록의 관계가 다릅니다.");
      if (canonicalJson(layer.input.output) !== canonicalJson(candidate.output))
        fail(
          ["layers", index, "input", "output"],
          "레이어 출력 프로필이 다릅니다.",
        );
      try {
        validatePlayoutRenderLayer(layer.block, layer.input, true);
      } catch {
        fail(
          ["layers", index, "input"],
          "고정 블록과 출력 형식·입력·단계가 다릅니다.",
        );
      }
    }
    if (candidate.positionGu !== undefined) {
      if (candidate.targetBlockId !== null)
        fail(
          ["targetBlockId"],
          "위치 송출은 개별 대상 블록을 사용하지 않습니다.",
        );
      for (const { block } of candidate.layers) {
        if (
          !(
            block.startGu <= candidate.positionGu &&
            candidate.positionGu < block.startGu + block.widthGu
          )
        )
          fail(["layers"], "플레이헤드 위치 밖의 그래픽입니다.");
        if (block.parentBlockId && !byId.has(block.parentBlockId))
          fail(["layers"], "위치 송출의 부모 그래픽이 없습니다.");
      }
      return;
    }
    if (!candidate.targetBlockId || !candidate.layers.length)
      fail(["targetBlockId"], "선택 블록이 필요합니다.");
    const seen = new Set<string>();
    let blockId: string | null = candidate.targetBlockId;
    while (blockId) {
      const layer = byId.get(blockId);
      if (!layer || seen.has(blockId)) {
        fail(["targetBlockId"], "선택 블록의 부모 관계가 없거나 순환합니다.");
        break;
      }
      seen.add(blockId);
      const parent = layer.block.parentBlockId
        ? byId.get(layer.block.parentBlockId)
        : null;
      if (
        parent &&
        (playoutLayoutSection(parent.block) !==
          playoutLayoutSection(layer.block) ||
          parent.block.startGu > layer.block.startGu ||
          parent.block.startGu + parent.block.widthGu <
            layer.block.startGu + layer.block.widthGu)
      )
        fail(["layers"], "출력 후보의 부모 유지 범위가 다릅니다.");
      blockId = layer.block.parentBlockId;
    }
    if (seen.size !== candidate.layers.length)
      fail(
        ["layers"],
        "선택 블록과 부모 외의 그래픽은 후보에 포함할 수 없습니다.",
      );
  });
export type PlayoutOutputCandidate = z.infer<
  typeof playoutOutputCandidateSchema
>;

export function parsePlayoutOutputCandidate(
  value: unknown,
): PlayoutOutputCandidate {
  return playoutOutputCandidateSchema.parse(value);
}

export function playoutOutputCandidateKey(value: unknown): string {
  return canonicalJson(parsePlayoutOutputCandidate(value));
}

/** Only a service that authorized publications and data manifests may call this.
 * No current cuesheet read, mutation, display-size inference or runtime command. */
export function buildPlayoutOutputCandidate(
  projectValue: unknown,
  requestValue: unknown,
  materials: {
    publications: readonly GraphicPublication[];
    htmlPublications?: readonly HtmlGraphicPublication[];
    dataAssets: GraphicDataAssets;
    /** Called before retaining each layer. Services may reject a budget overflow
     * without materializing the remaining layers; this is not a request field. */
    acceptLayer?: (layer: PlayoutOutputCandidate["layers"][number]) => void;
  },
): PlayoutOutputCandidate {
  const project = playoutOutputPreviewProject(projectValue, requestValue);
  const request = preparePlayoutOutputSchema.parse(requestValue);
  if (project.revision !== request.expectedRevision)
    throw new Error("revision_conflict");
  const sequence = project.sequences.find((s) => s.id === request.sequenceId);
  if (!sequence) throw new Error("timeline_invalid");
  validatePlayoutSequence(sequence);
  if (
    request.blockId !== undefined &&
    !sequence.blocks.some((b) => b.id === request.blockId)
  )
    throw new Error("timeline_invalid");
  const dataAssets = graphicDataAssetsSchema.parse(materials.dataAssets);
  if (dataAssets.workspaceId !== project.workspaceId)
    throw new Error("workspace_mismatch");
  const publications = new Map<string, GraphicPublication>();
  for (const value of materials.publications) {
    const publication = graphicPublicationSchema.parse(value);
    const key = canonicalJson([
      publication.definition.id,
      publication.definition.revision,
    ]);
    if (publications.has(key)) throw new Error("publication_ambiguous");
    if (publication.workspaceId !== project.workspaceId)
      throw new Error("workspace_mismatch");
    publications.set(key, publication);
  }
  const htmlPublications = new Map<string, HtmlGraphicPublication>();
  for (const value of materials.htmlPublications ?? []) {
    const publication = htmlPublicationSchema.parse(value);
    const key = canonicalJson([publication.id, publication.revision]);
    if (htmlPublications.has(key)) throw new Error("publication_ambiguous");
    if (publication.workspaceId !== project.workspaceId)
      throw new Error("workspace_mismatch");
    htmlPublications.set(key, publication);
  }
  const output = playoutOutputSettings(request.profile);
  const blocks =
    request.positionGu !== undefined
      ? playoutBlocksAtPosition(sequence, request.positionGu)
      : previewPlayoutBlocks(sequence, request.blockId as string);
  const layers = blocks.map((block) => {
    if (!isCuesheetHtml(block.usage) && block.steps.length)
      throw new Error("playout_output_static_only");
    const origin = readPlayoutSourceOrigin(block);
    if (
      block.usage.workspaceId !== project.workspaceId ||
      (origin.kind === "cue" && origin.cuesheetId !== project.source.cuesheetId)
    )
      throw new Error("workspace_mismatch");
    if (isCuesheetHtml(block.usage)) {
      const publication = htmlPublications.get(
        canonicalJson([block.usage.ref.id, block.usage.ref.revision]),
      );
      if (!publication) throw new Error("publication_missing");
      const layer = {
        block: playoutOutputBlock(block),
        input: materializeHtmlPlayoutInput(publication, block, output),
      };
      materials.acceptLayer?.(layer);
      return layer;
    }
    const ref = block.usage.instance.definitionRef;
    const publication = publications.get(canonicalJson([ref.id, ref.revision]));
    if (!publication) throw new Error("publication_missing");
    const material = {
      schemaVersion: 1,
      publication,
      usage: block.usage,
      dataAssets,
      output,
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    };
    const input = publication.definition.editorSource?.document.motion?.steps
      .length
      ? materializeNativeMotionPlayoutInput(material)
      : materializeGraphicUsage(material).input;
    // Review acknowledgements may contain earlier source values that are not
    // on air. They belong to the controller project, not the output material.
    const outputBlock = playoutOutputBlock(block);
    const layer = { block: outputBlock, input };
    materials.acceptLayer?.(layer);
    return layer;
  });
  return parsePlayoutOutputCandidate({
    schemaVersion: 1,
    workspaceId: project.workspaceId,
    project: { id: project.id, revision: project.revision },
    sequence: { id: sequence.id, revision: sequence.revision },
    targetBlockId: request.blockId ?? null,
    ...(request.positionGu !== undefined
      ? { positionGu: request.positionGu }
      : {}),
    profile: request.profile,
    output,
    layers,
    paintOrder: layers.map((layer) => layer.block.id),
  });
}

const manifestBase = {
  id,
  revision,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  byteLength: z
    .number()
    .int()
    .positive()
    .max(68 * 1024 * 1024),
};
export const playoutOutputAssetSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...manifestBase,
    kind: z.literal("image"),
    descriptor: sceneDocumentStructureSchema.shape.assets.element,
  }),
  z.strictObject({
    ...manifestBase,
    kind: z.literal("font"),
    descriptor: sceneDocumentStructureSchema.shape.fonts.element,
  }),
]);
export type PlayoutOutputAsset = z.infer<typeof playoutOutputAssetSchema>;

export const playoutOutputPreparationSchema = z
  .strictObject({
    id,
    createdAt: z.iso.datetime(),
    status: z.literal("candidate"),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    candidate: playoutOutputCandidateSchema,
    assets: z.array(playoutOutputAssetSchema).max(16 * (128 + 32)),
  })
  .superRefine((preparation, context) => {
    const byId = new Map<string, PlayoutOutputAsset>();
    const expected = new Map<
      string,
      { kind: "image" | "font"; descriptor: unknown }
    >();
    for (const { input } of preparation.candidate.layers) {
      for (const kind of ["image", "font"] as const) {
        for (const descriptor of playoutInputAssetDescriptors(input, kind)) {
          const key = canonicalJson([descriptor.id, descriptor.revision]);
          const prev = expected.get(key);
          if (
            prev &&
            (prev.kind !== kind ||
              canonicalJson(prev.descriptor) !== canonicalJson(descriptor))
          )
            context.addIssue({
              code: "custom",
              path: ["candidate", "layers"],
              message: "고정 자산 descriptor가 충돌합니다.",
            });
          expected.set(key, { kind, descriptor });
        }
      }
    }
    for (const [index, asset] of preparation.assets.entries()) {
      const key = canonicalJson([asset.id, asset.revision]);
      const entry = expected.get(key);
      if (
        byId.has(key) ||
        !entry ||
        entry.kind !== asset.kind ||
        canonicalJson(entry.descriptor) !== canonicalJson(asset.descriptor) ||
        asset.id !== asset.descriptor.id ||
        asset.revision !== asset.descriptor.revision
      )
        context.addIssue({
          code: "custom",
          path: ["assets", index],
          message: "출력 후보와 자산 manifest가 다릅니다.",
        });
      byId.set(key, asset);
    }
    if (
      preparation.candidate.layers.some(
        (layer) => !htmlAssetsMatchManifest(layer.input, preparation.assets),
      )
    )
      context.addIssue({
        code: "custom",
        path: ["assets"],
        message: "HTML 고정 서체와 manifest 해시/길이가 다릅니다.",
      });
    if (expected.size !== byId.size)
      context.addIssue({
        code: "custom",
        path: ["assets"],
        message: "출력 후보의 필수 자산 manifest가 없습니다.",
      });
  });
export type PlayoutOutputPreparation = z.infer<
  typeof playoutOutputPreparationSchema
>;

export function parsePlayoutOutputPreparation(
  value: unknown,
): PlayoutOutputPreparation {
  return playoutOutputPreparationSchema.parse(value);
}

/** The service hashes this payload; its committed receipt only proves storage. */
export function playoutOutputPreparationPayload(
  value: Pick<PlayoutOutputPreparation, "candidate" | "assets">,
): string {
  return canonicalJson({ candidate: value.candidate, assets: value.assets });
}
