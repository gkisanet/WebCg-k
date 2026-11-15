import { z } from "zod";
import { isCuesheetHtml } from "./authoring";
import { outputAutomationPinSchema } from "./automation-output-grant";
import { applyHtmlControl } from "./html-controls";
import { resolveHtmlCuesheetDocument } from "./html-cuesheet";
import type { PlayoutExecute } from "./playout-execution";
import {
  playoutLayoutSection,
  readPlayoutSourceOrigin,
} from "./playout-origin";
import {
  type PlayoutOutputAsset,
  type PlayoutOutputProfile,
  parsePlayoutOutputPreparation,
  playoutAlertPinSchema,
  playoutOutputAssetSchema,
  playoutOutputBlockSchema,
  playoutOutputProfileSchema,
  playoutOutputSettings,
} from "./playout-output";
import {
  htmlAssetsMatchManifest,
  isHtmlPlayoutInput,
  isNativeMotionPlayoutInput,
  playoutExecutionInstanceId,
  playoutInputAssetDescriptors,
  playoutRenderInputKey,
  playoutRenderInputSchema,
  validatePlayoutRenderLayer,
} from "./playout-render-input";
import { playoutUsageReference } from "./playout-usage";
import { canonicalJson, graphicReferenceSchema, id, revision } from "./values";
import { whiteboardOutputSchema } from "./whiteboard";

export const playoutOutputSnapshotLayerSchema = z.strictObject({
  blockId: id,
  executionId: id.optional(),
  parentBlockId: id.nullable(),
  projectRevision: revision.min(1),
  sequenceRef: graphicReferenceSchema.extend({ revision: revision.min(1) }),
  preparationId: id,
  preparationDigest: z.string().regex(/^[0-9a-f]{64}$/),
  inputKey: z.string().min(1),
  alert: playoutAlertPinSchema.optional(),
  automation: outputAutomationPinSchema.optional(),
  block: playoutOutputBlockSchema,
  input: playoutRenderInputSchema,
});
export type PlayoutOutputSnapshotLayer = z.infer<
  typeof playoutOutputSnapshotLayerSchema
>;

/** Frozen active output, including unrelated roots/cards. Not an authorization,
 * command receipt or observation of the renderer/physical output. Preparation
 * digests must be verified by the trusted caller before accepting a snapshot. */
export const playoutOutputSnapshotSchema = z
  .strictObject({
    workspaceId: id,
    projectId: id,
    profile: playoutOutputProfileSchema,
    paintOrder: z.array(id).max(16),
    layers: z.array(playoutOutputSnapshotLayerSchema).max(16),
    whiteboard: whiteboardOutputSchema.optional(),
    assets: z.array(playoutOutputAssetSchema).max(16 * (128 + 32)),
  })
  .superRefine((snapshot, context) => {
    const fail = (path: (string | number)[], message: string) =>
      context.addIssue({ code: "custom", path, message });
    const layers = new Map(
      snapshot.layers.map((layer) => [layer.blockId, layer]),
    );
    if (layers.size !== snapshot.layers.length)
      fail(["layers"], "활성 출력 블록 ID가 중복됩니다.");
    if (
      snapshot.paintOrder.length !== snapshot.layers.length ||
      new Set(snapshot.paintOrder).size !== snapshot.paintOrder.length ||
      snapshot.paintOrder.some((blockId) => !layers.has(blockId))
    )
      fail(["paintOrder"], "활성 출력의 전체 합성 순서를 확인하세요.");

    const output = canonicalJson(playoutOutputSettings(snapshot.profile));
    const preparations = new Map<string, string>();
    const instances = new Set<string>();
    const siblingTracks = new Set<string>();
    for (const [index, layer] of snapshot.layers.entries()) {
      if (
        layer.blockId !== layer.block.id ||
        layer.blockId !== layer.block.usage.id ||
        layer.parentBlockId !== layer.block.parentBlockId ||
        layer.parentBlockId !== layer.block.usage.parentId
      )
        fail(["layers", index], "활성 출력 블록의 관계가 다릅니다.");
      if (layer.block.usage.workspaceId !== snapshot.workspaceId)
        fail(["layers", index, "block"], "활성 출력 작업공간이 다릅니다.");
      if (instances.has(playoutExecutionInstanceId(layer.block)))
        fail(
          ["layers", index, "block", "usage", "instance", "id"],
          "활성 출력 인스턴스 ID가 중복됩니다.",
        );
      instances.add(playoutExecutionInstanceId(layer.block));
      if (
        canonicalJson(layer.input.output) !== output ||
        layer.inputKey !== playoutRenderInputKey(layer.input)
      )
        fail(
          ["layers", index, "input"],
          "고정 출력 프로필과 입력 key가 다릅니다.",
        );
      try {
        validatePlayoutRenderLayer(layer.block, layer.input);
      } catch {
        fail(
          ["layers", index, "input"],
          "고정 출력 형식·입력·단계가 다릅니다.",
        );
      }
      const preparationIdentity = canonicalJson([
        layer.preparationDigest,
        layer.projectRevision,
        layer.sequenceRef,
      ]);
      const previous = preparations.get(layer.preparationId);
      if (previous !== undefined && previous !== preparationIdentity)
        fail(["layers", index], "같은 출력 후보의 출처가 다릅니다.");
      preparations.set(layer.preparationId, preparationIdentity);

      if (layer.parentBlockId) {
        const parent = layers.get(layer.parentBlockId);
        if (
          !parent ||
          playoutLayoutSection(parent.block) !==
            playoutLayoutSection(layer.block) ||
          parent.sequenceRef.id !== layer.sequenceRef.id
        )
          fail(
            ["layers", index, "parentBlockId"],
            "활성 출력의 유지 부모가 다릅니다.",
          );
        // Different tracks may contain independent cards under the same parent.
        // A timeline track has only one active replacement branch at this level.
        const slot = canonicalJson([layer.parentBlockId, layer.block.trackId]);
        if (siblingTracks.has(slot))
          fail(["layers", index], "같은 부모·트랙의 교체 항목이 중복됩니다.");
        siblingTracks.add(slot);
      }
      const seen = new Set<string>();
      let cursor: PlayoutOutputSnapshotLayer | undefined = layer;
      while (cursor) {
        if (seen.has(cursor.blockId)) {
          fail(
            ["layers", index, "parentBlockId"],
            "활성 출력의 부모 관계가 순환합니다.",
          );
          break;
        }
        seen.add(cursor.blockId);
        cursor = cursor.parentBlockId
          ? layers.get(cursor.parentBlockId)
          : undefined;
      }
    }
    const expected = assetDescriptors(snapshot.layers);
    const assets = new Map<string, PlayoutOutputAsset>();
    for (const [index, asset] of snapshot.assets.entries()) {
      const key = assetKey(asset);
      const descriptor = expected.get(key);
      if (
        assets.has(key) ||
        !descriptor ||
        descriptor.kind !== asset.kind ||
        canonicalJson(descriptor.descriptor) !==
          canonicalJson(asset.descriptor) ||
        asset.id !== asset.descriptor.id ||
        asset.revision !== asset.descriptor.revision
      )
        fail(["assets", index], "활성 출력의 고정 자산 manifest가 다릅니다.");
      assets.set(key, asset);
    }
    if (
      snapshot.layers.some(
        (layer) => !htmlAssetsMatchManifest(layer.input, snapshot.assets),
      )
    )
      fail(["assets"], "HTML 고정 서체와 manifest 해시/길이가 다릅니다.");
    if (expected.size !== assets.size)
      fail(["assets"], "활성 출력의 필수 자산 manifest가 없습니다.");
    for (const [layerIndex, layer] of snapshot.layers.entries()) {
      if (isHtmlPlayoutInput(layer.input)) continue;
      for (const [
        familyIndex,
        family,
      ] of layer.input.document.assetFamilies.entries())
        for (const [variantIndex, variant] of family.variants.entries()) {
          const asset = assets.get(assetKey(variant.asset));
          if (asset?.kind !== "image" || asset.sha256 !== variant.sha256)
            fail(
              [
                "layers",
                layerIndex,
                "input",
                "document",
                "assetFamilies",
                familyIndex,
                "variants",
                variantIndex,
              ],
              "사진 변형본의 고정 자산 hash가 manifest와 다릅니다.",
            );
        }
    }
    for (const [key, descriptor] of expected)
      if (descriptor.conflict)
        fail(["assets"], `활성 출력 자산 descriptor가 충돌합니다: ${key}`);
  });
export type PlayoutOutputSnapshot = z.infer<typeof playoutOutputSnapshotSchema>;

/** HTML operators may change one HTML layer without moving the timeline or
 * replacing any other layer. The server checks materialized snapshots, not a
 * client-supplied permission flag. */
export function isIndependentHtmlPlayoutChange(
  before: PlayoutOutputSnapshot,
  after: PlayoutOutputSnapshot,
  action: PlayoutExecute["command"],
): boolean {
  const blockId =
    action.kind === "take" || action.kind === "update"
      ? action.targetBlockId
      : action.kind === "out" ||
          action.kind === "next" ||
          action.kind === "html-control"
        ? action.blockId
        : undefined;
  if (!blockId) return false;
  const target = (action.kind === "out" ? before : after).layers.find(
    (layer) => layer.blockId === blockId,
  );
  if (!target || !isHtmlPlayoutInput(target.input)) return false;
  const others = (snapshot: PlayoutOutputSnapshot) => ({
    workspaceId: snapshot.workspaceId,
    projectId: snapshot.projectId,
    profile: snapshot.profile,
    whiteboard: snapshot.whiteboard ?? null,
    order: snapshot.paintOrder.filter((id) => id !== blockId),
    layers: snapshot.layers
      .filter((layer) => layer.blockId !== blockId)
      .sort((a, b) => a.blockId.localeCompare(b.blockId)),
  });
  return canonicalJson(others(before)) === canonicalJson(others(after));
}

export function parsePlayoutOutputSnapshot(
  value: unknown,
): PlayoutOutputSnapshot {
  return playoutOutputSnapshotSchema.parse(value);
}

export function createPlayoutOutputSnapshot(scope: {
  workspaceId: string;
  projectId: string;
  profile: PlayoutOutputProfile;
}): PlayoutOutputSnapshot {
  return parsePlayoutOutputSnapshot({
    ...scope,
    paintOrder: [],
    layers: [],
    assets: [],
  });
}

export interface TakePlayoutOutputSnapshotOptions {
  /** Explicitly retire unrelated roots/branches, including their descendants. */
  retireBlockIds?: string[];
  /** Exact final permutation when the caller explicitly changes composition. */
  paintOrder?: string[];
}

/** TAKE only computes a desired frozen state. It never grants a lease or commits
 * pixels. The caller must verify the preparation digest and current authority.
 * Active ancestors retain their exact old input, assets and audit provenance;
 * only the selected item and same-track diverging branches are replaced. */
export function takePlayoutOutputSnapshot(
  currentValue: unknown,
  preparationValue: unknown,
  options: TakePlayoutOutputSnapshotOptions = {},
): PlayoutOutputSnapshot {
  const current = parsePlayoutOutputSnapshot(currentValue);
  const preparation = parsePlayoutOutputPreparation(preparationValue);
  const candidate = preparation.candidate;
  if (candidate.positionGu !== undefined)
    throw new Error("playout_position_action_required");
  if (
    current.workspaceId !== candidate.workspaceId ||
    current.projectId !== candidate.project.id ||
    current.profile !== candidate.profile
  )
    throw new Error("playout_output_scope_mismatch");
  const parsedOptions = z
    .strictObject({
      retireBlockIds: z.array(id).max(16).optional(),
      paintOrder: z.array(id).max(16).optional(),
    })
    .parse(options);
  const existing = new Map(
    current.layers.map((layer) => [layer.blockId, layer]),
  );
  const candidateIds = new Set(candidate.layers.map(({ block }) => block.id));
  const explicit = parsedOptions.retireBlockIds ?? [];
  if (
    new Set(explicit).size !== explicit.length ||
    explicit.some((blockId) => !existing.has(blockId))
  )
    throw new Error("playout_output_retire_invalid");
  const retired = descendants(current.layers, explicit);
  if ([...retired].some((blockId) => candidateIds.has(blockId)))
    throw new Error("playout_output_retire_candidate_conflict");

  const replacements: PlayoutOutputSnapshotLayer[] = [];
  const replacementRoots: string[] = [];
  for (const { block, input, alert } of candidate.layers) {
    const previous = existing.get(block.id);
    if (previous && block.id !== candidate.targetBlockId) {
      if (
        previous.parentBlockId !== block.parentBlockId ||
        previous.sequenceRef.id !== candidate.sequence.id ||
        previous.block.sourceItemId !== block.sourceItemId ||
        playoutLayoutSection(previous.block) !== playoutLayoutSection(block) ||
        canonicalJson(readPlayoutSourceOrigin(previous.block)) !==
          canonicalJson(readPlayoutSourceOrigin(block)) ||
        playoutExecutionInstanceId(previous.block) !==
          playoutExecutionInstanceId(block)
      )
        throw new Error("playout_output_parent_conflict");
      replacements.push(previous);
      continue;
    }
    if (previous && block.id === candidate.targetBlockId)
      replacementRoots.push(block.id);
    if (block.parentBlockId)
      for (const sibling of current.layers)
        if (
          sibling.parentBlockId === block.parentBlockId &&
          sibling.block.trackId === block.trackId &&
          sibling.blockId !== block.id &&
          !candidateIds.has(sibling.blockId)
        )
          replacementRoots.push(sibling.blockId);
    replacements.push({
      ...(alert ? { alert } : {}),
      blockId: block.id,
      parentBlockId: block.parentBlockId,
      projectRevision: candidate.project.revision,
      sequenceRef: candidate.sequence,
      preparationId: preparation.id,
      preparationDigest: preparation.digest,
      inputKey: playoutRenderInputKey(input),
      block,
      input,
    });
  }
  for (const blockId of descendants(current.layers, replacementRoots))
    retired.add(blockId);
  const retainedParents = replacements.filter(
    (layer) =>
      layer.blockId !== candidate.targetBlockId && existing.has(layer.blockId),
  );
  if (retainedParents.some((layer) => retired.has(layer.blockId)))
    throw new Error("playout_output_parent_conflict");
  const combined = new Map(
    current.layers
      .filter((layer) => !retired.has(layer.blockId))
      .map((layer) => [layer.blockId, layer]),
  );
  for (const layer of replacements) combined.set(layer.blockId, layer);
  const layers = [...combined.values()];
  const paintOrder =
    parsedOptions.paintOrder ??
    mergePaintOrder(current, candidate.paintOrder, retired);
  const assets = mergeAssets(layers, current.assets, preparation.assets);
  return parsePlayoutOutputSnapshot({
    workspaceId: current.workspaceId,
    projectId: current.projectId,
    profile: current.profile,
    paintOrder,
    layers,
    assets,
  });
}

/** OUT removes the specified active item and descendants, preserving ancestors
 * and independent branches. An unknown target is never treated as success. */
export function outPlayoutOutputSnapshot(
  currentValue: unknown,
  blockId: string,
): PlayoutOutputSnapshot {
  const current = parsePlayoutOutputSnapshot(currentValue);
  id.parse(blockId);
  if (!current.layers.some((layer) => layer.blockId === blockId))
    throw new Error("playout_output_block_missing");
  const removed = descendants(current.layers, [blockId]);
  const layers = current.layers.filter((layer) => !removed.has(layer.blockId));
  return parsePlayoutOutputSnapshot({
    ...current,
    layers,
    paintOrder: current.paintOrder.filter((item) => !removed.has(item)),
    assets: mergeAssets(layers, current.assets),
  });
}

/** Replace only the reviewed active instance's input. No composition, publication,
 * step reset, ancestor refresh, retirement, IN/OUT or current cue read. */
export function updatePlayoutOutputSnapshot(
  currentValue: unknown,
  preparationValue: unknown,
  options: { applyHtmlStep?: boolean } = {},
): PlayoutOutputSnapshot {
  const current = parsePlayoutOutputSnapshot(currentValue);
  const preparation = parsePlayoutOutputPreparation(preparationValue);
  const candidate = preparation.candidate;
  const previous = current.layers.find(
    (l) => l.blockId === candidate.targetBlockId,
  );
  const replacement = candidate.layers.find(
    (l) => l.block.id === candidate.targetBlockId,
  );
  if (!previous || !replacement)
    throw new Error("playout_update_active_required");
  if (
    current.workspaceId !== candidate.workspaceId ||
    current.projectId !== candidate.project.id ||
    current.profile !== candidate.profile
  )
    throw new Error("playout_output_scope_mismatch");
  for (const { block } of candidate.layers) {
    const active = current.layers.find((l) => l.blockId === block.id);
    if (
      !active ||
      active.sequenceRef.id !== candidate.sequence.id ||
      active.parentBlockId !== block.parentBlockId ||
      active.block.trackId !== block.trackId ||
      playoutLayoutSection(active.block) !== playoutLayoutSection(block) ||
      canonicalJson(readPlayoutSourceOrigin(active.block)) !==
        canonicalJson(readPlayoutSourceOrigin(block)) ||
      playoutExecutionInstanceId(active.block) !==
        playoutExecutionInstanceId(block)
    )
      throw new Error("playout_update_structure_changed");
  }
  const oldInput = previous.input,
    nextInput = replacement.input;
  const oldUsage = previous.block.usage,
    nextUsage = replacement.block.usage;
  if (
    canonicalJson(playoutUsageReference(oldUsage)) !==
      canonicalJson(playoutUsageReference(nextUsage)) ||
    isHtmlPlayoutInput(oldInput) !== isHtmlPlayoutInput(nextInput) ||
    isNativeMotionPlayoutInput(oldInput) !==
      isNativeMotionPlayoutInput(nextInput) ||
    ("instance" in oldUsage &&
      "instance" in nextUsage &&
      oldUsage.instance.variantId !== nextUsage.instance.variantId)
  )
    throw new Error("playout_update_design_changed");
  if (isHtmlPlayoutInput(oldInput) && isHtmlPlayoutInput(nextInput)) {
    if (canonicalJson(oldInput.document) !== canonicalJson(nextInput.document))
      throw new Error("playout_update_design_changed");
    if (!options.applyHtmlStep) nextInput.step = oldInput.step;
  }
  if (
    isNativeMotionPlayoutInput(oldInput) &&
    isNativeMotionPlayoutInput(nextInput)
  ) {
    if (canonicalJson(oldInput.program) !== canonicalJson(nextInput.program))
      throw new Error("playout_update_design_changed");
    nextInput.step = oldInput.step;
  }
  // Timeline/transition edits apply to future TAKE, not this retained instance.
  const block = {
    ...replacement.block,
    startGu: previous.block.startGu,
    widthGu: previous.block.widthGu,
    ...(previous.block.transitions
      ? { transitions: previous.block.transitions }
      : {}),
  };
  if (!previous.block.transitions) delete block.transitions;
  const updated: PlayoutOutputSnapshotLayer = {
    ...previous,
    projectRevision: candidate.project.revision,
    sequenceRef: candidate.sequence,
    preparationId: preparation.id,
    preparationDigest: preparation.digest,
    inputKey: playoutRenderInputKey(nextInput),
    block,
    input: nextInput,
  };
  if (replacement.alert) updated.alert = replacement.alert;
  else delete updated.alert;
  const layers = current.layers.map((l) =>
    l.blockId === updated.blockId ? updated : l,
  );
  return parsePlayoutOutputSnapshot({
    ...current,
    layers,
    assets: mergeAssets(layers, current.assets, preparation.assets),
  });
}

/** Exactly one step from fixed active material; no project/current cue read.
 * Native motion's final NEXT plans OUT, retaining parents and other branches.
 * This reducer does not start a clock or attest renderer application. */
export function nextPlayoutOutputSnapshot(
  currentValue: unknown,
  blockId: string,
  expectedStep: string,
): PlayoutOutputSnapshot {
  const current = parsePlayoutOutputSnapshot(currentValue);
  const layer = current.layers.find((l) => l.blockId === blockId);
  if (
    !layer ||
    (!isHtmlPlayoutInput(layer.input) &&
      !isNativeMotionPlayoutInput(layer.input))
  )
    throw new Error("playout_next_html_required");
  if (layer.input.step !== expectedStep)
    throw new Error("playout_next_step_conflict");
  const steps = isHtmlPlayoutInput(layer.input)
    ? layer.input.document.steps
    : layer.input.program.motion.steps;
  const index = steps.findIndex((s) => s.id === expectedStep);
  const next = steps[index + 1];
  if (index < 0) throw new Error("playout_next_step_missing");
  if (!next) {
    if (isNativeMotionPlayoutInput(layer.input))
      return outPlayoutOutputSnapshot(current, blockId);
    throw new Error("playout_next_step_missing");
  }
  layer.input.step = next.id;
  layer.inputKey = playoutRenderInputKey(layer.input);
  return parsePlayoutOutputSnapshot(current);
}

export function cutPlayoutOutputSnapshot(
  currentValue: unknown,
): PlayoutOutputSnapshot {
  const current = parsePlayoutOutputSnapshot(currentValue);
  return createPlayoutOutputSnapshot({
    workspaceId: current.workspaceId,
    projectId: current.projectId,
    profile: current.profile,
  });
}

/** Canonical execution content for a caller-owned state hash. Layout GU,
 * preparation timestamps/digests and project/sequence audit revisions are omitted.
 * Frozen input, instance/sequence identity, pinned publication references,
 * composition and exact asset bytes determine execution state. */
export function playoutOutputSnapshotKey(value: unknown): string {
  return playoutOutputSnapshotKeyFromParsed(parsePlayoutOutputSnapshot(value));
}

/** Only for a snapshot returned by the full snapshot/session/command schema.
 * Does not validate unknown input; keeps hashing from re-parsing that same value.
 */
export function playoutOutputSnapshotKeyFromParsed(
  snapshot: PlayoutOutputSnapshot,
): string {
  const layers = new Map(
    snapshot.layers.map((layer) => [layer.blockId, layer]),
  );
  return canonicalJson({
    workspaceId: snapshot.workspaceId,
    projectId: snapshot.projectId,
    profile: snapshot.profile,
    paintOrder: snapshot.paintOrder,
    ...(snapshot.whiteboard ? { whiteboard: snapshot.whiteboard } : {}),
    layers: snapshot.paintOrder.map((blockId) => {
      const layer = layers.get(blockId) as PlayoutOutputSnapshotLayer;
      return {
        blockId,
        ...(layer.executionId ? { executionId: layer.executionId } : {}),
        parentBlockId: layer.parentBlockId,
        instanceId: playoutExecutionInstanceId(layer.block),
        definitionRef: playoutUsageReference(layer.block.usage),
        sequenceId: layer.sequenceRef.id,
        ...(layer.block.transitions
          ? { transitions: layer.block.transitions }
          : {}),
        inputKey: layer.inputKey,
      };
    }),
    assets: [...snapshot.assets].sort((a, b) => {
      const left = assetKey(a),
        right = assetKey(b);
      return left < right ? -1 : left > right ? 1 : 0;
    }),
  });
}

function descendants(
  layers: PlayoutOutputSnapshotLayer[],
  roots: string[],
): Set<string> {
  const removed = new Set(roots);
  let changed = true;
  while (changed) {
    changed = false;
    for (const layer of layers)
      if (
        layer.parentBlockId &&
        removed.has(layer.parentBlockId) &&
        !removed.has(layer.blockId)
      ) {
        removed.add(layer.blockId);
        changed = true;
      }
  }
  return removed;
}

/** Insert candidate branches into the retired branch's old slot where possible;
 * existing unrelated order and shared-ancestor order remain unchanged. Candidate
 * track order constrains insertion on either side of preserved ancestors. */
function mergePaintOrder(
  current: PlayoutOutputSnapshot,
  candidateOrder: string[],
  retired: Set<string>,
): string[] {
  const base = current.paintOrder.filter((blockId) => !retired.has(blockId));
  const kept = new Set(base);
  const anchors = candidateOrder.filter((blockId) => kept.has(blockId));
  if (
    canonicalJson(anchors) !==
    canonicalJson(base.filter((blockId) => anchors.includes(blockId)))
  )
    throw new Error("playout_output_paint_order_required");
  const firstRetired = current.paintOrder.findIndex((blockId) =>
    retired.has(blockId),
  );
  const preferred =
    firstRetired < 0
      ? null
      : current.paintOrder
          .slice(0, firstRetired)
          .filter((blockId) => kept.has(blockId)).length;
  const insertions = new Map<number, string[]>();
  let lower = 0;
  let pending: string[] = [];
  const flush = (upper: number, hasPrevious: boolean) => {
    if (!pending.length) return;
    const fallback = hasPrevious ? lower : upper;
    const position = Math.max(lower, Math.min(upper, preferred ?? fallback));
    insertions.set(position, [...(insertions.get(position) ?? []), ...pending]);
    pending = [];
  };
  for (const blockId of candidateOrder) {
    if (!kept.has(blockId)) pending.push(blockId);
    else {
      const position = base.indexOf(blockId);
      flush(position, lower > 0);
      lower = position + 1;
    }
  }
  flush(base.length, anchors.length > 0);
  const result: string[] = [];
  for (let index = 0; index <= base.length; index++) {
    result.push(...(insertions.get(index) ?? []));
    const blockId = base[index];
    if (blockId) result.push(blockId);
  }
  return result;
}

const assetKey = (asset: { id: string; revision: number }) =>
  canonicalJson([asset.id, asset.revision]);
type ExpectedAsset = {
  kind: "image" | "font";
  descriptor: unknown;
  conflict: boolean;
};
function assetDescriptors(
  layers: PlayoutOutputSnapshotLayer[],
): Map<string, ExpectedAsset> {
  const expected = new Map<string, ExpectedAsset>();
  for (const layer of layers) {
    for (const kind of ["image", "font"] as const)
      for (const descriptor of playoutInputAssetDescriptors(
        layer.input,
        kind,
      )) {
        const key = assetKey(descriptor);
        const previous = expected.get(key);
        expected.set(key, {
          kind,
          descriptor,
          conflict:
            previous?.conflict === true ||
            (previous !== undefined &&
              (previous.kind !== kind ||
                canonicalJson(previous.descriptor) !==
                  canonicalJson(descriptor))),
        });
      }
  }
  return expected;
}

function mergeAssets(
  layers: PlayoutOutputSnapshotLayer[],
  ...sources: PlayoutOutputAsset[][]
): PlayoutOutputAsset[] {
  const expected = assetDescriptors(layers);
  const result = new Map<string, PlayoutOutputAsset>();
  for (const assets of sources)
    for (const asset of assets) {
      const key = assetKey(asset);
      const descriptor = expected.get(key);
      if (!descriptor) continue;
      const previous = result.get(key);
      if (
        descriptor.conflict ||
        descriptor.kind !== asset.kind ||
        canonicalJson(descriptor.descriptor) !==
          canonicalJson(asset.descriptor) ||
        (previous !== undefined &&
          canonicalJson(previous) !== canonicalJson(asset))
      )
        throw new Error("playout_output_asset_conflict");
      if (!previous) result.set(key, asset);
    }
  return [...result.values()];
}

/** Replace this project's composition at one GU position. Exact retained layers
 * keep their provenance and runtime; changed steps never imply a fresh TAKE. */
export function positionPlayoutOutputSnapshot(
  currentValue: unknown,
  preparationValue: unknown,
  activation?: { sessionId: string; sequence: number },
): PlayoutOutputSnapshot {
  const current = parsePlayoutOutputSnapshot(currentValue);
  const preparation = parsePlayoutOutputPreparation(preparationValue);
  if (activation) {
    id.parse(activation.sessionId);
    revision.parse(activation.sequence);
    if (activation.sequence < 1) throw new Error("invalid_activation_sequence");
  }
  const candidate = preparation.candidate;
  if (
    candidate.positionGu === undefined ||
    current.workspaceId !== candidate.workspaceId ||
    current.projectId !== candidate.project.id ||
    current.profile !== candidate.profile
  )
    throw new Error("playout_output_scope_mismatch");
  const layers = candidate.layers.map(
    ({ block, input, alert }, index): PlayoutOutputSnapshotLayer => {
      const previous = current.layers.find(
        (layer) => layer.blockId === block.id,
      );
      const inputKey = playoutRenderInputKey(input);
      if (
        previous &&
        (!activation || !isHtmlPlayoutInput(input) || !!previous.executionId) &&
        previous.sequenceRef.id === candidate.sequence.id &&
        previous.parentBlockId === block.parentBlockId &&
        previous.inputKey === inputKey &&
        canonicalJson(previous.alert) === canonicalJson(alert) &&
        canonicalJson(previous.block.transitions) ===
          canonicalJson(block.transitions)
      )
        return previous;
      return {
        ...(activation && isHtmlPlayoutInput(input)
          ? {
              executionId: `${activation.sessionId}:${activation.sequence}:${index}`,
            }
          : {}),
        ...(alert ? { alert } : {}),
        blockId: block.id,
        parentBlockId: block.parentBlockId,
        projectRevision: candidate.project.revision,
        sequenceRef: candidate.sequence,
        preparationId: preparation.id,
        preparationDigest: preparation.digest,
        inputKey,
        block,
        input,
      };
    },
  );
  const manual = current.layers.filter(
    (layer) =>
      layer.block.schedulingMode === "manual" &&
      !layers.some((next) => next.blockId === layer.blockId),
  );
  const combined = [...layers, ...manual];
  return parsePlayoutOutputSnapshot({
    workspaceId: current.workspaceId,
    projectId: current.projectId,
    profile: current.profile,
    ...(current.whiteboard ? { whiteboard: current.whiteboard } : {}),
    paintOrder: [
      ...candidate.paintOrder,
      ...current.paintOrder.filter((id) =>
        manual.some((layer) => layer.blockId === id),
      ),
    ],
    layers: combined,
    assets: mergeAssets(combined, current.assets, preparation.assets),
  });
}

/** Atomic runtime-only edit against the server's confirmed active instance. */
export function controlHtmlPlayoutSnapshot(
  currentValue: unknown,
  action: Extract<PlayoutExecute["command"], { kind: "html-control" }>,
  nowMs: number,
): PlayoutOutputSnapshot {
  const current = parsePlayoutOutputSnapshot(currentValue);
  const layer = current.layers.find((item) => item.blockId === action.blockId);
  if (
    !layer ||
    layer.executionId !== action.executionId ||
    !isHtmlPlayoutInput(layer.input) ||
    !isCuesheetHtml(layer.block.usage)
  )
    throw Error("playout_html_target_changed");
  const input = layer.input;
  const operation = action.operation;
  if (operation.kind === "step") {
    if (!input.document.steps.some((step) => step.id === operation.step))
      throw Error("playout_html_control_invalid");
    input.step = operation.step;
  } else {
    let patch: Record<string, string | number | boolean>;
    if (operation.kind === "control") {
      const control = input.document.controls?.find(
        (control) => control.id === operation.controlId,
      );
      if (!control) throw Error("playout_html_control_invalid");
      patch = applyHtmlControl(
        control,
        input.document.fields,
        input.data,
        operation.choice,
        nowMs,
      );
    } else {
      const field = input.document.fields.find(
        (field) => field.id === operation.fieldId,
      );
      if (!field || field.type === "image")
        throw Error("playout_html_control_invalid");
      patch = { [field.id]: operation.value };
    }
    layer.block.usage.htmlInputs = {
      ...layer.block.usage.htmlInputs,
      ...patch,
    };
    input.data = resolveHtmlCuesheetDocument(
      input.document,
      layer.block.usage,
    ).values;
  }
  layer.inputKey = playoutRenderInputKey(input);
  return parsePlayoutOutputSnapshot(current);
}
