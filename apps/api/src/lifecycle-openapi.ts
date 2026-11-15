import {
  automationOperationKeySchema,
  lifecycleApiOperations,
  lifecycleApiSchemas,
  RESOURCE_ARCHIVE_RETENTION_DAYS,
} from "@webcg/contracts";
import type { z } from "zod";
import { resourceId } from "./drafts";
import { lifecycleCapabilities } from "./resource-lifecycle";
import { jsonSchema } from "./wire-json-schema";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const content = (name: string) => ({
  "application/json": { schema: ref(name) },
});
export function lifecycleOpenApi() {
  const schemas = Object.fromEntries(
    Object.entries(lifecycleApiSchemas).map(([name, schema]) => [
      name,
      jsonSchema(schema, name === "Change" ? "input" : "output"),
    ]),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of lifecycleApiOperations) {
    const parameters: object[] = [...op.path.matchAll(/\{(\w+)\}/g)].map(
      (m) => ({
        name: m[1],
        in: "path",
        required: true,
        schema: jsonSchema(op.parameters?.[m[1] as string] ?? resourceId),
      }),
    );
    if (op.query)
      for (const [name, field] of Object.entries(op.query.shape)) {
        const schema = field as z.ZodType;
        parameters.push({
          name,
          in: "query",
          required: !schema.isOptional(),
          schema: jsonSchema(schema),
        });
      }
    if (op.idempotencyKey)
      parameters.push({
        name: "Idempotency-Key",
        in: "header",
        required: true,
        schema: jsonSchema(automationOperationKeySchema),
      });
    const errors = Object.fromEntries(
      [
        [400, "Invalid request/schema or lifecycle action."],
        [401, "Missing/invalid user token."],
        [
          403,
          "Current kind-specific capability or membership is insufficient.",
        ],
        [
          404,
          "Missing/inaccessible/purged source; a historical receipt may still be recovered.",
        ],
        [
          409,
          "Revision/idempotency/state conflict or resource_in_use. Preserve local intent and inspect current state.",
        ],
        [413, "JSON body exceeds 2 MiB."],
        [415, "Unsupported content type; writes require application/json."],
        [
          503,
          "Service/integrity/response outcome uncertain; query original receipt before retry.",
        ],
      ].map(([status, description]) => [
        status,
        { description, content: content("ApiError") },
      ]),
    );
    const operations = paths[op.path] ?? {};
    paths[op.path] = operations;
    operations[op.method.toLowerCase()] = {
      operationId: op.operationId,
      summary: op.summary,
      description: op.recovery,
      security: [{ UserBearer: [] }],
      parameters,
      ...(op.body
        ? { requestBody: { required: true, content: content(op.body) } }
        : {}),
      responses: {
        [op.status]: {
          description:
            "Lifecycle state or historical operation receipt. Purge success does not imply physical deletion of retained referenced data.",
          headers: {
            "Cache-Control": { schema: { type: "string", const: "no-store" } },
          },
          content: content(op.response),
        },
        ...errors,
      },
      "x-body-limit-bytes": 2 * 1024 * 1024,
      "x-authority": op.authority,
      "x-recovery": op.recovery,
    };
  }
  const kinds = [
    "graphic",
    "image",
    "font",
    "grid",
    "html",
    "bundle",
    "cuesheet",
    "program",
    "project",
  ] as const;
  return {
    openapi: "3.1.0",
    info: {
      title: "WebCG managed resource lifecycle API",
      version: "2.0.0",
      description:
        "Seven operations across nine managed kinds. Long-term archive, explicit deletion scheduling, restore, logical purge, inspection and actor-owned recovery. Maintenance is internal. See resource-lifecycle-api.md.",
    },
    servers: [{ url: "/api/v2" }],
    paths,
    components: {
      securitySchemes: {
        UserBearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      },
      schemas,
    },
    "x-capabilities-by-kind": Object.fromEntries(
      kinds.map((kind) => [kind, lifecycleCapabilities(kind)]),
    ),
    "x-server-invariants": [
      "Resource expectedRevision and lifecycleRevision must match. Archive retains indefinitely and cancels scheduled deletion. Trash explicitly schedules deletion. Restore cancels deletion and restores active access. Purge requires deletion-pending state. Shared deletion requires workspace ownership; private deletion requires source ownership.",
      "Same actor/workspace/kind/action/key and exact target/body replay returns historical result before checking current source existence. Receipt reads validate action/kind/result identity against audit target; current capabilities are still required. unknown includes requests still in flight.",
      "Archive hides active lists and mutable access; exact immutable publications and granted output assets can remain accessible. Purge records a permanent tombstone and reserves the ID; it is not a guarantee of physical erasure.",
      "Active program dependencies, cuesheet source projects, active playout lease, desired/observed output, pending command or reconciliation can block archive/purge. Restore does not run those blockers. Locks recheck concurrent state changes.",
      "Referenced mutable rows, fixed publications, snapshots and output content are retained conservatively. Foreign-key and append-only protections also preserve rows. Unreferenced rows are deleted and file digests queued for cleanup.",
      "File cleanup uses the same digest locks as uploads and checks references across all workspaces. Failed physical cleanup stays queued; purge response remains committed. A custom file adapter without remove cannot physically collect files.",
      `Auto-purge is due ${RESOURCE_ARCHIVE_RETENTION_DAYS} days after explicit deletion scheduling; long-term archives have no deadline. Closed workspaces are skipped. Manual purge may precede this deadline. Maintenance scans at most 100 records per round.`,
      "Auto-purge uses trusted maintenance authority, not the archiving user's current capability; attribution is used for private ownership. Audit/operations use system.archive and resource.{kind}.auto-purge, outside the public receipt action enum.",
      "Trash pagination filters source access before LIMIT and returns only accessible IDs as cursors. The list does not compute blockedReason. Inspect before a change; eligibility may change before commit.",
      "Invalid stored head/status, inconsistent lifecycle dates or wrong receipt target/action are redacted 503. Existing data, publication pins and operation audit are not migrated by this contract.",
    ],
  };
}
