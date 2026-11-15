import {
  communicationReceiptSchemas,
  designTaskSchema,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import type { z } from "zod";
import type { WorkspaceScope } from "./workspaces";

export function checkedCommunicationValue<T>(
  schema: z.ZodType<T>,
  value: unknown,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw Error("communication_stored_value_integrity");
  return parsed.data;
}
export function checkedTaskRow(row: {
  id: string;
  cuesheet_id: string;
  document: unknown;
}) {
  const task = checkedCommunicationValue(designTaskSchema, row.document);
  if (task.id !== row.id || task.cuesheetId !== row.cuesheet_id)
    throw Error("design_task_identity_integrity");
  return task;
}
type Action = keyof typeof communicationReceiptSchemas;
type Result<A extends Action> = z.infer<
  (typeof communicationReceiptSchemas)[A]
>;
const commands = {
  "communication.write": ["create", "reply", "status"],
  "communication.notice.write": ["create", "pin"],
  "design.task.write": [
    "create",
    "start",
    "cancel",
    "comment",
    "submit",
    "revise",
    "apply",
    "recheck",
    "prepare",
  ],
};
/** Check persisted outcome before using its target for a current-authority lookup. */
export async function readCommunicationOperation<A extends Action>(
  client: PoolClient,
  scope: WorkspaceScope,
  action: A,
  key: string,
): Promise<{ result: Result<A>; request_hash: string } | undefined> {
  const row = (
    await client.query<{
      result: unknown;
      request_hash: string;
      target_id: string | null;
      before_revision: string | null;
      after_revision: string | null;
      changed_sections: string[] | null;
    }>(
      `SELECT o.result,o.request_hash,a.target_id,a.before_revision,a.after_revision,a.changed_sections
    FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a
    ON a.workspace_id=o.workspace_id AND a.actor_id=o.actor_id AND a.action=o.action AND a.key=o.key
    WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4`,
      [scope.workspaceId, scope.actorId, action, key],
    )
  ).rows[0];
  if (!row) return undefined;
  const parsed = communicationReceiptSchemas[action].safeParse(row.result);
  if (!parsed.success) throw Error("communication_receipt_integrity");
  const value = parsed.data;
  const target =
    "threadId" in value
      ? value.threadId
      : "noticeId" in value
        ? value.noticeId
        : value.taskId;
  const command = row.changed_sections?.[0];
  if (
    !command ||
    !commands[action].includes(command) ||
    row.changed_sections?.length !== 1 ||
    target !== row.target_id ||
    value.revision !== Number(row.after_revision) ||
    (command === "create"
      ? row.before_revision !== null || value.revision !== 1
      : row.before_revision === null ||
        !Number.isSafeInteger(Number(row.before_revision)) ||
        Number(row.before_revision) < 1 ||
        value.revision !== Number(row.before_revision) + 1)
  )
    throw Error("communication_receipt_audit_integrity");
  return { result: row.result as Result<A>, request_hash: row.request_hash };
}
