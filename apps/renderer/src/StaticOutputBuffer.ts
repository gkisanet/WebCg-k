import {
  isHtmlPlayoutInput,
  isNativeMotionPlayoutInput,
  type PlayoutOutputPreparation,
  parsePlayoutOutputPreparation,
  playoutOutputPreparationPayload,
} from "@webcg/contracts";
import {
  type FrozenOutputAssetReceipt,
  FrozenOutputBuffer,
  type FrozenOutputCommitReceipt,
  type FrozenOutputCommitResult,
  type FrozenOutputLayerReceipt,
  type FrozenOutputPreparationResult,
  type FrozenOutputReadyReceipt,
  type FrozenOutputState,
} from "./FrozenOutputBuffer";

export type StaticOutputAssetReceipt = FrozenOutputAssetReceipt;
export type StaticOutputLayerReceipt = FrozenOutputLayerReceipt;
type StaticOutputMetadata = {
  preparationId: string;
  project: PlayoutOutputPreparation["candidate"]["project"];
  sequence: PlayoutOutputPreparation["candidate"]["sequence"];
  targetBlockId: string | null;
};
export type StaticOutputReadyReceipt =
  FrozenOutputReadyReceipt<StaticOutputMetadata>;
export type StaticOutputCommitReceipt =
  FrozenOutputCommitReceipt<StaticOutputMetadata>;
export type StaticOutputState = FrozenOutputState<StaticOutputMetadata>;
export type StaticOutputPreparationResult =
  FrozenOutputPreparationResult<StaticOutputMetadata>;
export type StaticOutputCommitResult =
  FrozenOutputCommitResult<StaticOutputMetadata>;

/** Candidate API remains separate from full session snapshots. Preparing never changes PGM. */
export class StaticOutputBuffer extends FrozenOutputBuffer<StaticOutputMetadata> {
  prepare(value: unknown): Promise<StaticOutputPreparationResult> {
    return this.prepareRequest(() => {
      const preparation = parsePlayoutOutputPreparation(value);
      const { candidate } = preparation;
      return {
        digest: preparation.digest,
        canonicalPayload: playoutOutputPreparationPayload(preparation),
        digestMismatchReason: "output_preparation_digest_mismatch",
        profile: candidate.profile,
        assets: preparation.assets,
        paintOrder: candidate.paintOrder,
        layers: candidate.layers.map(({ block, input }) => {
          if (isHtmlPlayoutInput(input) || isNativeMotionPlayoutInput(input))
            throw new Error("native_output_buffer_required");
          return { blockId: block.id, input };
        }),
        metadata: {
          preparationId: preparation.id,
          project: candidate.project,
          sequence: candidate.sequence,
          targetBlockId: candidate.targetBlockId,
        },
      };
    });
  }
}
