import {
  cueWorkflowActionSchema,
  type SectionWorkflow,
  sectionWorkflowSchema,
  type WorkflowCatalog,
  workflowCatalogSchema,
  workflowStages,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { authorize, type WorkspaceScope } from "./workspaces";

export function checkedWorkflowSection(
  value: unknown,
  workspaceId: string,
  cueId: string | undefined,
  sectionId: string,
): SectionWorkflow {
  const parsed = sectionWorkflowSchema.safeParse(value);
  if (!parsed.success || parsed.data.sectionId !== sectionId)
    throw Error("workflow_section_integrity");
  const items = parsed.data.handoff?.submission?.items ?? [];
  if (
    new Set(items.map((item) => item.id)).size !== items.length ||
    items.some(
      (item) =>
        item.workspaceId !== workspaceId ||
        (cueId !== undefined && item.cuesheetId !== cueId),
    )
  )
    throw Error("handoff_submission_integrity");
  return value as SectionWorkflow;
}
export function checkedWorkflowCatalog(
  value: unknown,
  workspaceId: string,
  cueId?: string,
): WorkflowCatalog {
  const parsed = workflowCatalogSchema.safeParse(value);
  if (
    !parsed.success ||
    new Set(parsed.data.sections.map((s) => s.sectionId)).size !==
      parsed.data.sections.length
  )
    throw Error("workflow_result_integrity");
  for (const section of parsed.data.sections)
    checkedWorkflowSection(section, workspaceId, cueId, section.sectionId);
  return value as WorkflowCatalog;
}
const storedReceiptSchema = z.strictObject({
  kind: z.literal("cue-workflow-receipt"),
  version: z.literal(1),
  workspaceId: z.string().min(1).max(160),
  cuesheetId: z.string().min(1).max(160),
  sectionId: z.string().min(1).max(160),
  action: cueWorkflowActionSchema,
  step: z.enum([...workflowStages, "claim", "submit"]),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  result: workflowCatalogSchema,
});
export function packWorkflowReceipt(
  scope: WorkspaceScope,
  action: "cuesheet.workflow" | "cuesheet.handoff",
  cueId: string,
  sectionId: string,
  step: string,
  revision: number,
  result: WorkflowCatalog,
) {
  const envelope = {
    kind: "cue-workflow-receipt",
    version: 1,
    workspaceId: scope.workspaceId,
    cuesheetId: cueId,
    sectionId,
    action,
    step,
    revision,
    result,
  };
  const changed = `sections.${sectionId}.${action === "cuesheet.handoff" ? "handoff" : "workflow"}.${step}`;
  checkedWorkflowReceipt(
    {
      request_hash: "",
      result: envelope,
      target_id: cueId,
      after_revision: revision,
      changed_sections: [changed],
    },
    scope,
    action,
    { cueId, sectionId, step, revision },
  );
  return envelope;
}
export type WorkflowReceiptRow = {
  request_hash: string;
  result: unknown;
  target_id: string | null;
  after_revision: string | number | null;
  changed_sections: string[] | null;
};
export async function workflowReceipt(
  client: PoolClient,
  scope: WorkspaceScope,
  action: string,
  key: string,
) {
  return (
    await client.query<WorkflowReceiptRow>(
      `SELECT o.request_hash,o.result,a.target_id,a.after_revision,a.changed_sections FROM v2_authoring.operations o
     LEFT JOIN v2_authoring.audit a ON a.workspace_id=o.workspace_id AND a.actor_id=o.actor_id AND a.action=o.action AND a.key=o.key
     WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4`,
      [scope.workspaceId, scope.actorId, action, key],
    )
  ).rows[0];
}
export function checkedWorkflowReceipt(
  row: WorkflowReceiptRow,
  scope: WorkspaceScope,
  action: string,
  expected?: {
    cueId: string;
    sectionId: string;
    revision: number;
    step: string;
  },
) {
  let value = row.result;
  if (value && typeof value === "object" && "kind" in value) {
    const p = storedReceiptSchema.safeParse(value);
    if (
      !p.success ||
      p.data.workspaceId !== scope.workspaceId ||
      p.data.action !== action ||
      p.data.cuesheetId !== row.target_id ||
      p.data.revision !== Number(row.after_revision)
    )
      throw Error("workflow_receipt_identity");
    const data = p.data,
      changed = `sections.${data.sectionId}.${action === "cuesheet.handoff" ? "handoff" : "workflow"}.${data.step}`;
    if (
      row.changed_sections?.length !== 1 ||
      row.changed_sections[0] !== changed ||
      (action === "cuesheet.handoff"
        ? !["request", "claim", "submit", "review"].includes(data.step)
        : !workflowStages.includes(
            data.step as (typeof workflowStages)[number],
          )) ||
      (expected &&
        (data.cuesheetId !== expected.cueId ||
          data.sectionId !== expected.sectionId ||
          data.step !== expected.step ||
          data.revision !== expected.revision))
    )
      throw Error("workflow_receipt_target");
    value = Reflect.get(value, "result");
    expected = {
      cueId: data.cuesheetId,
      sectionId: data.sectionId,
      step: data.step,
      revision: data.revision,
    };
  }
  // Old workflow writes did not create audit rows. Preserve those actor-owned
  // receipts with structural validation; new writes bind target/stage/revision.
  if (action === "cuesheet.handoff" && !row.target_id)
    throw Error("handoff_audit_integrity");
  if (expected && row.target_id && row.target_id !== expected.cueId)
    throw Error("workflow_target_integrity");
  const result = checkedWorkflowCatalog(
    value,
    scope.workspaceId,
    row.target_id ?? expected?.cueId,
  );
  if (row.target_id) {
    const revision = Number(row.after_revision),
      changes = row.changed_sections;
    if (
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      !changes ||
      changes.length !== 1
    )
      throw Error("workflow_audit_integrity");
    const match = result.sections.some((section) =>
      action === "cuesheet.handoff"
        ? ["request", "claim", "submit", "review"].some(
            (step) =>
              changes[0] === `sections.${section.sectionId}.handoff.${step}` &&
              section.handoff?.revision === revision,
          )
        : Object.entries(section.steps).some(
            ([stage, step]) =>
              changes[0] ===
                `sections.${section.sectionId}.workflow.${stage}` &&
              step.revision === revision,
          ),
    );
    if (!match) throw Error("workflow_audit_result_integrity");
  }
  if (expected) {
    const section = result.sections.find(
      (s) => s.sectionId === expected.sectionId,
    );
    const revision =
      action === "cuesheet.handoff"
        ? section?.handoff?.revision
        : section?.steps[
            expected.step as keyof NonNullable<typeof section>["steps"]
          ]?.revision;
    if (revision !== expected.revision)
      throw Error("workflow_replay_integrity");
  }
  return result;
}
export function readWorkflowOperation(
  pool: Pool,
  scope: WorkspaceScope,
  action: string,
  key: string,
) {
  return transaction(pool, async (client) => {
    await authorize(client, scope, ["draft.read", "cuesheet.edit"]);
    const row = await workflowReceipt(client, scope, action, key);
    return row
      ? {
          status: "committed" as const,
          action,
          key,
          result: checkedWorkflowReceipt(row, scope, action),
        }
      : { status: "unknown" as const };
  });
}
