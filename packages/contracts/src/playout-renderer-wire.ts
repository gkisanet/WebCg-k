import { z } from "zod";
import {
  type PlayoutRendererSync,
  playoutExecutionCommandSchema,
  playoutExecutionSessionSchema,
  playoutRendererSyncSchema,
} from "./playout-execution";
import type { PlayoutOutputSnapshot } from "./playout-session-state";

const session = playoutExecutionSessionSchema.shape;
const sessionMetadata = z.strictObject({
  ...session,
  desired: session.desired.omit({ snapshot: true }),
  observed: session.observed.omit({ snapshot: true }),
});
const commandMetadata = playoutExecutionCommandSchema.omit({ snapshot: true });
const sync = playoutRendererSyncSchema.shape;

/** Only an explicitly negotiated wire response may omit immutable snapshots. */
export const preparedRendererSyncSchema = z.strictObject({
  format: z.literal("prepared-v1"),
  serverNowMs: sync.serverNowMs,
  cursor: sync.cursor,
  waitedMs: sync.waitedMs,
  credentialExpiresAtMs: sync.credentialExpiresAtMs,
  stage: z.null().optional(),
  session: sessionMetadata,
  directive: z.strictObject({
    kind: z.literal("command"),
    command: commandMetadata,
    permit: playoutRendererSyncSchema.shape.directive.options[2].shape.permit,
  }),
});
export const playoutRendererWireSchema = z.union([
  preparedRendererSyncSchema,
  playoutRendererSyncSchema,
]);
export type PlayoutRendererWire = z.infer<typeof playoutRendererWireSchema>;
export type KnownPlayoutSnapshot = {
  hash: string;
  snapshot: PlayoutOutputSnapshot;
};

export class PreparedSnapshotMissing extends Error {
  constructor() {
    super("prepared_snapshot_missing");
  }
}

/** Projection is after current authority/lease checks and command commit.
 * Knowledge of a hash is never authorization and never changes a permit.
 */
export function encodePreparedRendererSync(
  value: PlayoutRendererSync,
  known: readonly string[],
): PlayoutRendererWire {
  if (
    value.directive.kind !== "command" ||
    !value.directive.permit ||
    value.stage
  )
    return value;
  const hashes = [
    value.session.desired.hash,
    value.session.observed.hash,
    value.directive.command.snapshotHash,
  ];
  if (hashes.some((hash) => !known.includes(hash))) return value;
  // Preserve the full response integrity boundary before projecting its data.
  const checked = playoutRendererSyncSchema.parse(value);
  if (checked.directive.kind !== "command") return checked;
  const { snapshot: desiredSnapshot, ...desired } = checked.session.desired;
  const { snapshot: observedSnapshot, ...observed } = checked.session.observed;
  const { snapshot: commandSnapshot, ...command } = checked.directive.command;
  void desiredSnapshot;
  void observedSnapshot;
  void commandSnapshot;
  return {
    ...checked,
    format: "prepared-v1",
    stage: null,
    session: { ...checked.session, desired, observed },
    directive: { ...checked.directive, command },
  };
}

/** A missing/replaced local candidate requests a full sync; never guess a frame.
 * Reconstruct then run the existing complete semantic/schema checks unchanged.
 */
export function decodePreparedRendererSync(
  value: unknown,
  known: readonly KnownPlayoutSnapshot[],
): PlayoutRendererSync {
  if (!value || typeof value !== "object" || !("format" in value))
    return playoutRendererSyncSchema.parse(value);
  const wire = preparedRendererSyncSchema.parse(value);
  const find = (hash: string) => {
    const entry = known.find((item) => item.hash === hash);
    if (!entry) throw new PreparedSnapshotMissing();
    return entry.snapshot;
  };
  const { format: _, ...body } = wire;
  return playoutRendererSyncSchema.parse({
    ...body,
    session: {
      ...wire.session,
      desired: {
        ...wire.session.desired,
        snapshot: find(wire.session.desired.hash),
      },
      observed: {
        ...wire.session.observed,
        snapshot: find(wire.session.observed.hash),
      },
    },
    directive: {
      ...wire.directive,
      command: {
        ...wire.directive.command,
        snapshot: find(wire.directive.command.snapshotHash),
      },
    },
  });
}
