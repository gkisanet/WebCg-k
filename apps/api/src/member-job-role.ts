import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { jobRoleSchema } from "@webcg/contracts";
import { z } from "zod";
import { createPool, transaction } from "./db";
import { resourceId } from "./drafts";

// Operator-only provisioning, with an expected old role to avoid overwriting concurrent changes.
const [file, mode] = process.argv.slice(2);
if (
  !file ||
  !isAbsolute(file) ||
  ![undefined, "--apply"].includes(mode) ||
  process.argv.length > 4
)
  throw Error("Usage: member-job-role /absolute/path/member.json [--apply]");
const input = z
  .strictObject({
    workspaceId: resourceId,
    actorId: z.uuid(),
    expectedRole: jobRoleSchema,
    jobRole: jobRoleSchema,
  })
  .parse(JSON.parse(await readFile(file, "utf8")));
if (mode !== "--apply") console.info(JSON.stringify(input));
else {
  const pool = createPool(process.env.WEBCG_V2_DATABASE_URL ?? "");
  try {
    await transaction(pool, async (client) => {
      const changed = await client.query(
        "UPDATE v2_authoring.memberships SET job_role=$4, job_revision=job_revision+1 WHERE workspace_id=$1 AND actor_id=$2 AND job_role=$3 RETURNING actor_id",
        [input.workspaceId, input.actorId, input.expectedRole, input.jobRole],
      );
      if (!changed.rowCount)
        throw Error(
          "Membership missing or role changed. Refresh the expected role.",
        );
      await client.query(
        "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,'system:operator','membership.job-role',$2,'operator-cli',$3::jsonb)",
        [input.workspaceId, randomUUID(), JSON.stringify(input)],
      );
    });
    console.info("Workspace job role updated. Editing capabilities unchanged.");
  } finally {
    await pool.end();
  }
}
