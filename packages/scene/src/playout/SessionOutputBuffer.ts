import {
  isHtmlPlayoutInput,
  isNativeMotionPlayoutInput,
  parsePlayoutOutputSnapshot,
  playoutOutputSnapshotKey,
} from "@webcg/contracts";
import {
  FrozenOutputBuffer,
  type FrozenOutputCommitReceipt,
  type FrozenOutputCommitResult,
  type FrozenOutputPreparationResult,
  type FrozenOutputReadyReceipt,
  type FrozenOutputState,
} from "./FrozenOutputBuffer";

type SessionOutputMetadata = {
  workspaceId: string;
  projectId: string;
  forestKey: string;
};
export type SessionOutputReadyReceipt =
  FrozenOutputReadyReceipt<SessionOutputMetadata>;
export type SessionOutputCommitReceipt =
  FrozenOutputCommitReceipt<SessionOutputMetadata>;
export type SessionOutputState = FrozenOutputState<SessionOutputMetadata>;
export type SessionOutputPreparationResult =
  FrozenOutputPreparationResult<SessionOutputMetadata>;
export type SessionOutputCommitResult =
  FrozenOutputCommitResult<SessionOutputMetadata>;

/** Renders the exact frozen forest, including empty output and retained branches.
 * The host supplies the authoritative SHA256 of playoutOutputSnapshotKey, then
 * explicitly commits. No candidate/project/chain is synthesized to restore it. */
export class SessionOutputBuffer extends FrozenOutputBuffer<SessionOutputMetadata> {
  prepare(
    value: unknown,
    expectedForestKey: string,
  ): Promise<SessionOutputPreparationResult> {
    return this.prepareRequest(() => {
      const snapshot = parsePlayoutOutputSnapshot(value);
      return {
        digest: expectedForestKey,
        canonicalPayload: playoutOutputSnapshotKey(snapshot),
        digestMismatchReason: "output_snapshot_digest_mismatch",
        profile: snapshot.profile,
        assets: snapshot.assets,
        paintOrder: snapshot.paintOrder,
        layers: snapshot.layers.map(({ blockId, input }) => {
          if (isHtmlPlayoutInput(input) || isNativeMotionPlayoutInput(input))
            throw new Error("native_output_buffer_required");
          return { blockId, input };
        }),
        metadata: {
          workspaceId: snapshot.workspaceId,
          projectId: snapshot.projectId,
          forestKey: expectedForestKey,
        },
      };
    });
  }
}
