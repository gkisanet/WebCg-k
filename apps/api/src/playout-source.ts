import { createHash } from "node:crypto";
import {
  applyPlayoutProjectSourceReview,
  buildPlayoutProjectSourceReview,
  canonicalJson,
  cuesheetItemSchema,
  htmlPublicationSchema,
  isCuesheetHtml,
  isCuesheetSection,
  type PlayoutProject,
  type PlayoutProjectSourceCue,
  type PlayoutStep,
  playoutObservationConfirmation,
  playoutProjectSourceCueSchema,
  playoutSourceApplyRequestSchema,
  playoutSourceReviewResponseSchema,
  sourceReviewQuerySchema,
  storedPlayoutProjectSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import {
  checkManagementRevision,
  ManagementOperations,
} from "./management-operations";
import { readPlayoutProjectObservation } from "./playout-monitor";
import { PlayoutProjectStore } from "./playout-projects";
import { checkProjectWorkflowResult } from "./project-workflow-integrity";
import type { WorkspaceScope } from "./workspaces";

export const playoutSourceAction = "playout.source.apply";
const reviewQuery = sourceReviewQuerySchema;
const cueHeadSchema = z
  .object({
    schemaVersion: z.literal(1),
    workspaceId: resourceId,
    id: resourceId,
    revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    title: z.string().min(1).max(160),
  })
  .passthrough();
type Observation = Awaited<ReturnType<typeof readPlayoutProjectObservation>>;
type ProjectRow = {
  workspace_id: string;
  id: string;
  revision: string | number;
  document: unknown;
};
type CueItemRow = {
  workspace_id: string;
  cuesheet_id: string;
  id: string;
  position: number;
  parent_id: string | null;
  kind: string;
  graphic_id: string | null;
  html_id: string | null;
  html_revision: string | null;
  graphic_revision: string | number | null;
  last_revision: string | number | null;
  document: unknown;
};

function integrity(): never {
  throw new ApiError(503, "playout_source_integrity");
}
function stored<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) return integrity();
  return parsed.data;
}
function counter(value: unknown, minimum = 1): number {
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    (typeof value === "string" && !/^(0|[1-9][0-9]*)$/.test(value))
  )
    return integrity();
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < minimum) return integrity();
  return result;
}
function digest(value: unknown) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

async function readProject(
  client: PoolClient,
  workspaceId: string,
  projectId: string,
  lock = false,
): Promise<PlayoutProject> {
  const rows = await client.query<ProjectRow>(
    `SELECT workspace_id,id,revision,document FROM v2_authoring.playout_preparations
      WHERE workspace_id=$1 AND id=$2 ${lock ? "FOR UPDATE" : ""}`,
    [workspaceId, projectId],
  );
  if (!rows.rows[0]) throw new ApiError(404, "not_found");
  if (rows.rows.length !== 1) return integrity();
  const row = rows.rows[0];
  const project = stored(storedPlayoutProjectSchema, row.document);
  if (
    row.workspace_id !== workspaceId ||
    row.id !== projectId ||
    project.workspaceId !== workspaceId ||
    project.id !== projectId ||
    project.revision !== counter(row.revision)
  )
    return integrity();
  if (project.schemaVersion !== 2)
    throw new ApiError(409, "playout_conversion_required");
  return project;
}

/** All authoring writers lock the cue head before replacing or updating items.
 * Its SHARE lock also protects the physical item order and permanent ID ledger. */
async function readCue(
  client: PoolClient,
  workspaceId: string,
  cuesheetId: string,
  lock = false,
): Promise<PlayoutProjectSourceCue> {
  const heads = await client.query<ProjectRow>(
    `SELECT workspace_id,id,revision,document FROM v2_authoring.cuesheets
      WHERE workspace_id=$1 AND id=$2 ${lock ? "FOR SHARE" : ""}`,
    [workspaceId, cuesheetId],
  );
  if (!heads.rows[0]) throw new ApiError(404, "not_found");
  if (heads.rows.length !== 1) return integrity();
  const row = heads.rows[0];
  const head = stored(cueHeadSchema, row.document);
  if (
    row.workspace_id !== workspaceId ||
    row.id !== cuesheetId ||
    head.workspaceId !== workspaceId ||
    head.id !== cuesheetId ||
    head.revision !== counter(row.revision)
  )
    return integrity();
  const rows = await client.query<CueItemRow>(
    `SELECT i.workspace_id,i.cuesheet_id,i.id,i.position,i.parent_id,i.kind,
      i.graphic_id,i.graphic_revision,i.html_id,i.html_revision,i.document,identities.last_revision
      FROM v2_authoring.cuesheet_items i
      LEFT JOIN v2_authoring.cuesheet_item_identities identities
        ON identities.workspace_id=i.workspace_id AND identities.cuesheet_id=i.cuesheet_id AND identities.item_id=i.id
      WHERE i.workspace_id=$1 AND i.cuesheet_id=$2 ORDER BY i.position`,
    [workspaceId, cuesheetId],
  );
  if (rows.rows.length > 500) return integrity();
  let previousPosition = -1;
  const items = rows.rows.map((entry) => {
    const item = stored(cuesheetItemSchema, entry.document);
    const position = counter(entry.position, 0);
    const section = isCuesheetSection(item);
    if (
      entry.workspace_id !== workspaceId ||
      entry.cuesheet_id !== cuesheetId ||
      item.workspaceId !== workspaceId ||
      item.cuesheetId !== cuesheetId ||
      entry.id !== item.id ||
      entry.parent_id !== item.parentId ||
      entry.kind !==
        (section ? "section" : isCuesheetHtml(item) ? "html" : "graphic") ||
      item.revision !== counter(entry.last_revision) ||
      position > 100_000 ||
      position <= previousPosition ||
      (isCuesheetHtml(item)
        ? entry.graphic_id !== null ||
          entry.graphic_revision !== null ||
          entry.html_id !== item.ref.id ||
          counter(entry.html_revision) !== item.ref.revision
        : section
          ? entry.graphic_id !== null || entry.graphic_revision !== null
          : entry.graphic_id !== item.instance.definitionRef.id ||
            counter(entry.graphic_revision) !==
              item.instance.definitionRef.revision)
    )
      return integrity();
    previousPosition = position;
    return item;
  });
  return stored(playoutProjectSourceCueSchema, {
    workspaceId,
    cuesheetId,
    revision: head.revision,
    items,
  });
}

async function readObservation(client: PoolClient, project: PlayoutProject) {
  try {
    const observation = await readPlayoutProjectObservation(
      client,
      project.workspaceId,
      project.id,
    );
    if (
      observation &&
      canonicalJson(observation.project) !== canonicalJson(project)
    )
      return integrity();
    return observation;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof Error && error.message.startsWith("playout_monitor_"))
      return integrity();
    throw error;
  }
}

/** Liveness timestamps and session revision change on heartbeat. They describe
 * confidence, not a new output decision, and must not invalidate an open review. */
export function playoutReviewOutputBasis(observation: Observation) {
  if (!observation) return null;
  const { session, pendingCommand } = observation;
  return {
    identity: session.identity,
    progress: session.progress,
    issuedSequence: session.sequence,
    desiredHash: session.desired.hash,
    observed: {
      hash: session.observed.hash,
      sequence: session.observed.sequence,
      bootId: session.observed.bootId,
    },
    pending: pendingCommand
      ? {
          id: pendingCommand.id,
          sequence: pendingCommand.sequence,
          action: pendingCommand.action,
          snapshotHash: pendingCommand.snapshotHash,
          status: pendingCommand.status,
          rendererBootId: pendingCommand.rendererBootId,
          rendererGeneration: pendingCommand.rendererGeneration,
          expiresAtMs: pendingCommand.expiresAtMs,
          applyUntilMs: pendingCommand.applyUntilMs,
        }
      : null,
    armedSequence: session.armedSequence,
    reconciliationRequired: session.reconciliationRequired,
    renderer: session.renderer
      ? {
          bootId: session.renderer.bootId,
          generation: session.renderer.generation,
          restored: session.renderer.restored,
        }
      : null,
  };
}

function buildReview(
  project: PlayoutProject,
  cue: PlayoutProjectSourceCue,
  sequenceId: string,
  observation: Observation,
) {
  try {
    const review = buildPlayoutProjectSourceReview(project, cue, sequenceId);
    // Bind the complete authoritative inputs too: a value not displayed as a
    // comparison row must not evade CAS merely by retaining its numeric version.
    const token = digest({
      review,
      projectHash: digest(project),
      cueHash: digest(cue),
      outputBasis: playoutReviewOutputBasis(observation),
    });
    return { review, token };
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "playout_source_sequence_missing"
    )
      throw new ApiError(404, "not_found");
    if (error instanceof ApiError) throw error;
    return integrity();
  }
}

// Urgent insertion uses the same physical source and observation verification;
// callers own authorization and the session → cue → project lock order.
export {
  readCue as readAuthoritativePlayoutCue,
  readObservation as readAuthoritativePlayoutObservation,
  readProject as readAuthoritativePlayoutProject,
};

function applyReview(
  project: PlayoutProject,
  cue: PlayoutProjectSourceCue,
  request: z.infer<typeof playoutSourceApplyRequestSchema>,
  replacementSteps: ReadonlyMap<string, PlayoutStep[]>,
) {
  try {
    return applyPlayoutProjectSourceReview(
      project,
      cue,
      {
        sequenceId: request.sequenceId,
        blocks: request.blocks,
      },
      replacementSteps,
    );
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const code = error instanceof Error ? error.message : "";
    if (code === "timeline_track_locked")
      throw new ApiError(422, "timeline_track_locked");
    if (code === "playout_source_review_stale")
      throw new ApiError(409, "playout_source_review_stale");
    if (
      code === "playout_source_design_kind_invalid" ||
      code === "playout_source_structural_decision_required"
    )
      throw new ApiError(422, "playout_source_structural_required");
    if (code === "playout_source_design_replacement_required")
      throw new ApiError(422, "playout_source_design_replacement_required");
    if (
      code === "playout_source_decision_invalid" ||
      code === "playout_source_block_decision_invalid"
    )
      throw new ApiError(400, "invalid_request");
    if (code === "playout_source_design_usage_invalid")
      throw new ApiError(422, "usage_invalid");
    if (code === "playout_source_design_no_space")
      throw new ApiError(422, code);
    if (code === "playout_source_design_decisions_required")
      throw new ApiError(422, code);
    if (code.startsWith("playout_source_structure_"))
      throw new ApiError(422, code as "playout_source_structure_invalid");
    if (code === "revision_exhausted")
      throw new ApiError(409, "revision_conflict", project.revision);
    return integrity();
  }
}

export class PlayoutSourceStore {
  private readonly writes: ManagementOperations;
  private readonly projects: PlayoutProjectStore;
  constructor(private readonly pool: Pool) {
    this.writes = new ManagementOperations(
      pool,
      ["draft.read", "playout.edit"],
      undefined,
      checkProjectWorkflowResult,
    );
    this.projects = new PlayoutProjectStore(pool);
  }
  operation(scope: WorkspaceScope, key: string) {
    return this.writes.operation(scope, playoutSourceAction, key);
  }
  review(scope: WorkspaceScope, projectId: string, value: unknown) {
    const query = reviewQuery.parse(value);
    return transaction(this.pool, async (client) => {
      await client.query(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
      const member = (
        await client.query<{ capabilities: string[] }>(
          "SELECT capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
          [scope.workspaceId, scope.actorId],
        )
      ).rows[0];
      if (
        !Array.isArray(member?.capabilities) ||
        !member.capabilities.includes("draft.read")
      )
        throw new ApiError(403, "forbidden");
      const project = await readProject(client, scope.workspaceId, projectId);
      const cue = await readCue(
        client,
        scope.workspaceId,
        project.source.cuesheetId,
      );
      const observation = await readObservation(client, project);
      const result = buildReview(project, cue, query.sequenceId, observation);
      const clock = (
        await client.query<{ ms: string }>(
          "SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms",
        )
      ).rows[0];
      const serverNowMs = counter(clock?.ms, 0);
      const confirmation = observation
        ? playoutObservationConfirmation(
            observation.session,
            serverNowMs,
            Number.isSafeInteger(observation.rendererValidUntilMs) &&
              observation.rendererValidUntilMs > serverNowMs,
          )
        : null;
      return stored(playoutSourceReviewResponseSchema, {
        ...result,
        output: {
          blockIds:
            observation?.session.observed.snapshot.layers.map(
              (layer) => layer.blockId,
            ) ?? [],
          confirmed: confirmation?.state === "confirmed",
          serverNowMs,
          lastConfirmedAtMs: confirmation?.lastConfirmedAtMs ?? null,
        },
      });
    });
  }
  apply(scope: WorkspaceScope, projectId: string, key: string, value: unknown) {
    const request = playoutSourceApplyRequestSchema.parse(value);
    return this.writes.write(
      { scope, action: playoutSourceAction, key, targetId: projectId },
      request,
      async (client) => {
        // Match initial session creation even when no session row exists yet.
        // Execution commands lock session → project; cue writers lock cue only.
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [canonicalJson(["playout-session", scope.workspaceId, projectId])],
        );
        const sessions = await client.query<{ id: string }>(
          "SELECT id FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND project_id=$2 AND NOT retired ORDER BY document#>>'{identity,kind}' ASC FOR UPDATE",
          [scope.workspaceId, projectId],
        );
        if (sessions.rows.length > 2) return integrity();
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
        if (project.source.cuesheetId !== probe.source.cuesheetId)
          return integrity();
        checkManagementRevision(
          project.revision,
          request.expectedProjectRevision,
        );
        checkManagementRevision(cue.revision, request.expectedCuesheetRevision);
        const observation = await readObservation(client, project);
        if (
          (observation?.session.identity.sessionId ?? null) !==
          (sessions.rows[0]?.id ?? null)
        )
          return integrity();
        const current = buildReview(
          project,
          cue,
          request.sequenceId,
          observation,
        );
        if (current.token !== request.reviewToken)
          throw new ApiError(409, "playout_source_review_stale");
        const replacementSteps = new Map<string, PlayoutStep[]>();
        for (const target of request.blocks) {
          if (
            !target.replaceDesign ||
            !target.decisions.some(
              (entry) =>
                entry.facet.kind === "design" && entry.choice === "source",
            )
          )
            continue;
          const sourceItemId = current.review.blocks.find(
            (entry) => entry.blockId === target.blockId,
          )?.sourceItemId;
          const item = cue.items.find((entry) => entry.id === sourceItemId);
          if (!item || !isCuesheetHtml(item)) continue;
          const rows = await client.query<{ document: unknown }>(
            "SELECT document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3",
            [scope.workspaceId, item.ref.id, item.ref.revision],
          );
          if (!rows.rows[0]) throw new ApiError(422, "publication_missing");
          const publication = stored(
            htmlPublicationSchema,
            rows.rows[0].document,
          );
          if (
            publication.workspaceId !== scope.workspaceId ||
            publication.id !== item.ref.id ||
            publication.revision !== item.ref.revision
          )
            return integrity();
          replacementSteps.set(
            target.blockId,
            publication.document.steps.map(({ id, label }) => ({
              id,
              label: label || id,
            })),
          );
        }
        const result = applyReview(project, cue, request, replacementSteps);
        if (result.changed) {
          const previous = new Map(
            project.sequences.flatMap((sequence) =>
              [...sequence.blocks, ...(sequence.waiting ?? [])].map(
                (block) =>
                  [
                    canonicalJson([sequence.id, block.id]),
                    block.usage,
                  ] as const,
              ),
            ),
          );
          const changedUsages = result.project.sequences.flatMap((sequence) =>
            [...sequence.blocks, ...(sequence.waiting ?? [])].filter(
              (block) =>
                canonicalJson(
                  previous.get(canonicalJson([sequence.id, block.id])),
                ) !== canonicalJson(block.usage),
            ),
          );
          // Validate every final namespace against its pinned publication, public
          // properties and asset family/access. Preserve its precise API errors.
          try {
            await this.projects.validate(client, scope, changedUsages);
          } catch (error) {
            // The validator maps invalid merged usages to an ApiError. A raw
            // contract error here instead concerns a persisted publication.
            if (error instanceof z.ZodError) return integrity();
            throw error;
          }
          result.project.updatedAt = new Date().toISOString();
          const json = JSON.stringify(result.project);
          if (Buffer.byteLength(json) > 1_800_000)
            throw new ApiError(413, "payload_too_large");
          await client.query(
            "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb,revision=$4,updated_at=now() WHERE workspace_id=$1 AND id=$2",
            [scope.workspaceId, projectId, json, result.project.revision],
          );
        }
        return {
          result,
          beforeRevision: project.revision,
          afterRevision: result.project.revision,
          changedSections: [
            "source.apply",
            request.sequenceId,
            ...result.accepted.map((entry) => entry.blockId),
          ],
        };
      },
    );
  }
}

export function registerPlayoutSourceRoutes(app: FastifyInstance, pool: Pool) {
  const store = new PlayoutSourceStore(pool);
  const params = z.object({ workspaceId: resourceId, projectId: resourceId });
  const base = "/api/v2/workspaces/:workspaceId/playout-projects/:projectId";
  app.get(`${base}/source-review`, (request) => {
    const { workspaceId, projectId } = params.parse(request.params);
    return store.review(
      { workspaceId, actorId: request.actorId },
      projectId,
      request.query,
    );
  });
  app.post(`${base}/source-apply`, (request) => {
    const { workspaceId, projectId } = params.parse(request.params);
    return store.apply(
      { workspaceId, actorId: request.actorId },
      projectId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  return store;
}
