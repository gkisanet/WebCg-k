import {
  type ManagedResourceKind,
  RESOURCE_ARCHIVE_RETENTION_DAYS,
  resourceLifecycleStatusSchema,
} from "@webcg/contracts";

export function checkedLifecycleStatus(
  value: unknown,
  kind: ManagedResourceKind,
  id?: string,
  action?: "archive" | "trash" | "restore" | "purge",
) {
  const parsed = resourceLifecycleStatusSchema.safeParse(value);
  if (!parsed.success) throw Error("resource_lifecycle_integrity");
  const state = parsed.data;
  if (state.kind !== kind || (id !== undefined && state.id !== id))
    throw Error("resource_lifecycle_identity");
  // Old immutable receipts used the archive date; new states explicitly distinguish deletion.
  const deadlineStart =
    state.deletionRequestedAt === undefined
      ? state.archivedAt
      : state.deletionRequestedAt;
  const invalidDeadline =
    deadlineStart === null
      ? state.purgeAfter !== null
      : state.purgeAfter === null ||
        Date.parse(state.purgeAfter) - Date.parse(deadlineStart) !==
          RESOURCE_ARCHIVE_RETENTION_DAYS * 86400000;
  if (
    state.archivedAt === null
      ? state.deletionRequestedAt != null ||
        state.purgeAfter !== null ||
        state.purgedAt !== null
      : state.lifecycleRevision === 0 || invalidDeadline
  )
    throw Error("resource_lifecycle_state");
  if (
    (action === "archive" && (!state.archivedAt || state.purgedAt)) ||
    (action === "trash" && (!state.deletionRequestedAt || state.purgedAt)) ||
    (action === "restore" && (state.archivedAt || state.purgedAt)) ||
    (action === "purge" && !state.purgedAt)
  )
    throw Error("resource_lifecycle_result_action");
  return state;
}
