import { randomUUID } from "node:crypto";
import { capabilitySchema, jobRoleSchema } from "@webcg/contracts";
import type { Pool } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { resourceId } from "./drafts";

export const bootstrapSchema = z
  .strictObject({
    workspaceId: resourceId,
    actorId: z.uuid(),
    jobRole: jobRoleSchema.default("other"),
    capabilities: z
      .array(capabilitySchema)
      .min(1)
      .refine((items) => new Set(items).size === items.length),
  })
  .refine(
    (value) =>
      !value.capabilities.includes("draft.edit") ||
      value.capabilities.includes("draft.read"),
  )
  .refine(
    (value) =>
      !value.capabilities.includes("graphic.publish") ||
      value.capabilities.includes("draft.read"),
  )
  .refine(
    (value) =>
      !value.capabilities.includes("cuesheet.edit") ||
      value.capabilities.includes("draft.read"),
  )
  .refine(
    (value) =>
      !value.capabilities.includes("playout.edit") ||
      value.capabilities.includes("draft.read"),
  )
  .refine(
    (value) =>
      !value.capabilities.includes("playout.rehearse") ||
      value.capabilities.includes("draft.read"),
  )
  .refine(
    (value) =>
      !value.capabilities.includes("graphic.share") ||
      value.capabilities.includes("draft.read"),
  )
  .refine(
    (value) =>
      !value.capabilities.includes("graphic.fork") ||
      ["draft.read", "draft.edit", "asset.use"].every((cap) =>
        value.capabilities.some((item) => item === cap),
      ),
  )
  .refine(
    (value) =>
      !(
        value.capabilities.includes("asset.upload") ||
        value.capabilities.includes("font.register")
      ) || value.capabilities.includes("asset.use"),
  );

/** Trusted operator only. Grants are explicit, including rehearsal; no all/default expansion. */
/** Creates a NEW workspace; never overwrites an existing grant. */
export async function bootstrapWorkspace(
  pool: Pool,
  input: unknown,
  additionalInputs: unknown[] = [],
) {
  const value = bootstrapSchema.parse(input);
  const members = [
    value,
    ...additionalInputs.map((item) => bootstrapSchema.parse(item)),
  ];
  if (
    members.some((member) => member.workspaceId !== value.workspaceId) ||
    new Set(members.map((member) => member.actorId)).size !== members.length
  )
    throw new Error(
      "Initial memberships must have distinct actors in the same new workspace",
    );
  await transaction(pool, async (client) => {
    await client.query("INSERT INTO v2_authoring.workspaces(id) VALUES ($1)", [
      value.workspaceId,
    ]);
    for (const member of members)
      await client.query(
        "INSERT INTO v2_authoring.memberships(workspace_id, actor_id, capabilities, job_role) VALUES ($1, $2, $3, $4)",
        [
          member.workspaceId,
          member.actorId,
          member.capabilities,
          member.jobRole,
        ],
      );
    const key = randomUUID();
    // Operator action, not an authenticated action by the newly admitted account.
    await client.query(
      `INSERT INTO v2_authoring.operations(workspace_id, actor_id, action, key, request_hash, result)
      VALUES ($1, 'system:bootstrap', 'workspace.bootstrap', $2, 'operator-cli', $3::jsonb)`,
      [value.workspaceId, key, JSON.stringify({ ...value, members })],
    );
    await client.query(
      `INSERT INTO v2_authoring.audit(workspace_id, actor_id, action, key, target_id, after_revision, changed_sections)
      VALUES ($1, 'system:bootstrap', 'workspace.bootstrap', $2, $1, 1, ARRAY['workspace','membership'])`,
      [value.workspaceId, key],
    );
  });
  return value;
}
