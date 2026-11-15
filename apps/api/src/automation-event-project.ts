import { createHash } from "node:crypto";
import {
  applyPlayoutProjectSourceReview,
  buildPlayoutProjectSourceReview,
  canonicalJson,
  playoutProjectSourceApplySchema,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { eventItemValue } from "./automation-event-values";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { ManagementOperations } from "./management-operations";
import { PlayoutProjectStore } from "./playout-projects";
import {
  playoutReviewOutputBasis,
  readAuthoritativePlayoutCue as readCue,
  readAuthoritativePlayoutObservation as readObservation,
  readAuthoritativePlayoutProject as readProject,
} from "./playout-source";
import { assertResourceActive } from "./resource-lifecycle-state";
import { authorize, type WorkspaceScope } from "./workspaces";

const hash = (v: unknown) =>
  createHash("sha256").update(canonicalJson(v)).digest("hex");
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const requestSchema = z.strictObject({
  projectHash: digest,
  cueHash: digest,
  outputHash: digest,
  changes: z.array(playoutProjectSourceApplySchema).max(16),
});
/** Same source merge engine as Studio, across every sequence in one operation. */
export class AutomationEventProjectStore {
  constructor(
    private pool: Pool,
    private guard?: (c: PoolClient) => Promise<void>,
  ) {}
  plan(
    scope: WorkspaceScope,
    projectId: string,
    itemId: string,
    expectedValues: string[],
    withdraw: boolean,
    desiredValue: string | null,
  ) {
    return transaction(this.pool, async (client) => {
      await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await authorize(client, scope, ["draft.read", "playout.edit"]);
      const project = await readProject(client, scope.workspaceId, projectId);
      const cue = await readCue(
        client,
        scope.workspaceId,
        project.source.cuesheetId,
      );
      const item = cue.items.find((i) => i.id === itemId);
      if (
        withdraw
          ? item !== undefined
          : !item || eventItemValue(item) !== desiredValue
      )
        throw new ApiError(409, "revision_conflict");
      const observation = await readObservation(client, project);
      const changes: z.infer<typeof playoutProjectSourceApplySchema>[] = [];
      for (const seq of project.sequences) {
        const targets = [...seq.blocks, ...(seq.waiting ?? [])].filter(
          (b) => b.sourceItemId === itemId,
        );
        if (!targets.length) continue;
        const review = buildPlayoutProjectSourceReview(project, cue, seq.id);
        const blocks = targets.map((block) => {
          const value = eventItemValue(block.usage);
          if (value === null || !expectedValues.includes(value))
            throw new ApiError(409, "revision_conflict");
          const row = review.blocks.find((b) => b.blockId === block.id);
          if (
            !row ||
            (withdraw ? row.state !== "source-deleted" : row.state !== "ready")
          )
            throw new ApiError(409, "revision_conflict");
          if (withdraw)
            return {
              blockId: block.id,
              deletion: "remove" as const,
              decisions: [],
            };
          const fields = row.rows.filter(
            (r) => r.facet.kind === "title" || r.facet.kind === "htmlInputs",
          );
          if (
            fields.some(
              (r) =>
                r.comparison === "conflict" || r.comparison === "project-only",
            )
          )
            throw new ApiError(409, "revision_conflict");
          return {
            blockId: block.id,
            decisions: fields.map((r) => ({
              facet: r.facet,
              choice: "source" as const,
            })),
          };
        });
        changes.push({ sequenceId: seq.id, blocks });
      }
      return {
        projectHash: hash(project),
        cueHash: hash(cue),
        outputHash: hash(playoutReviewOutputBasis(observation)),
        changes,
      };
    });
  }
  apply(scope: WorkspaceScope, projectId: string, key: string, value: unknown) {
    const request = requestSchema.parse(value);
    return new ManagementOperations(
      this.pool,
      ["draft.read", "playout.edit"],
      this.guard,
    ).write(
      { scope, action: "playout.event.apply", key, targetId: projectId },
      request,
      async (client) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [canonicalJson(["playout-session", scope.workspaceId, projectId])],
        );
        await client.query(
          "SELECT id FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND project_id=$2 AND NOT retired FOR UPDATE",
          [scope.workspaceId, projectId],
        );
        const probe = await readProject(client, scope.workspaceId, projectId);
        const cue = await readCue(
          client,
          scope.workspaceId,
          probe.source.cuesheetId,
          true,
        );
        const project = await readProject(
          client,
          scope.workspaceId,
          projectId,
          true,
        );
        await assertResourceActive(
          client,
          scope.workspaceId,
          "project",
          projectId,
        );
        await assertResourceActive(
          client,
          scope.workspaceId,
          "cuesheet",
          cue.cuesheetId,
        );
        const observation = await readObservation(client, project);
        if (
          hash(project) !== request.projectHash ||
          hash(cue) !== request.cueHash ||
          hash(playoutReviewOutputBasis(observation)) !== request.outputHash
        )
          throw new ApiError(409, "playout_source_review_stale");
        let next = structuredClone(project);
        try {
          for (const change of request.changes) {
            const removed = new Set(
              change.blocks
                .filter((b) => b.deletion === "remove")
                .map((b) => b.blockId),
            );
            const sequence = next.sequences.find(
              (s) => s.id === change.sequenceId,
            );
            if (sequence?.timePlan && removed.size)
              sequence.timePlan = sequence.timePlan.filter(
                (event) => !removed.has(event.blockId),
              );
            next = applyPlayoutProjectSourceReview(next, cue, change).project;
          }
        } catch (error) {
          if (
            error instanceof Error &&
            error.message === "timeline_track_locked"
          )
            throw new ApiError(422, "timeline_track_locked");
          throw new ApiError(409, "revision_conflict");
        }
        const touched = new Set(
          request.changes.flatMap((c) => c.blocks.map((b) => b.blockId)),
        );
        await new PlayoutProjectStore(this.pool).validate(
          client,
          scope,
          next.sequences.flatMap((s) =>
            [...s.blocks, ...(s.waiting ?? [])].filter((b) =>
              touched.has(b.id),
            ),
          ),
        );
        if (next.revision !== project.revision) {
          next.updatedAt = new Date().toISOString();
          const json = JSON.stringify(next);
          if (Buffer.byteLength(json) > 1_800_000)
            throw new ApiError(413, "payload_too_large");
          await client.query(
            "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb,revision=$4,updated_at=now() WHERE workspace_id=$1 AND id=$2",
            [scope.workspaceId, projectId, json, next.revision],
          );
        }
        return {
          result: { id: projectId, revision: next.revision },
          beforeRevision: project.revision,
          afterRevision: next.revision,
          changedSections: ["event.apply", ...touched],
        };
      },
    );
  }
}
