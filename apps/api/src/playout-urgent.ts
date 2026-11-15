import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  capturePlayoutProjectSourceSeed,
  createPlayoutSourceCheckpoint,
  type GraphicPublication,
  graphicPublicationSchema,
  graphicUsageSchema,
  type HtmlGraphicPublication,
  htmlCuesheetUsageSchema,
  htmlPublicationSchema,
  insertPlayoutUrgentEntry,
  isCuesheetHtml,
  isCuesheetSection,
  type PlayoutProject,
  type PlayoutProjectSourceCue,
  type PlayoutUrgentMaterial,
  type PlayoutUrgentPreviewRequest,
  placePlayoutWaitingEntry,
  playoutUrgentAddRequestSchema,
  playoutUrgentMaterialSchema,
  playoutUrgentPreviewRequestSchema,
  playoutUrgentPreviewResponseSchema,
  playoutUsageReference,
  playoutWaitingPlaceRequestSchema,
  proposePlayoutUrgentPlacement,
  readPlayoutSourceOrigin,
  validatePlayoutSequence,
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
import { PlayoutProjectStore } from "./playout-projects";
import {
  playoutReviewOutputBasis,
  readAuthoritativePlayoutCue,
  readAuthoritativePlayoutObservation,
  readAuthoritativePlayoutProject,
} from "./playout-source";
import { checkProjectWorkflowResult } from "./project-workflow-integrity";
import type { WorkspaceScope } from "./workspaces";

export const playoutUrgentAction = "playout.urgent.add";
export const playoutWaitingPlaceAction = "playout.waiting.place";
type Observation = Awaited<
  ReturnType<typeof readAuthoritativePlayoutObservation>
>;
type Material = {
  material: PlayoutUrgentMaterial;
  publication: GraphicPublication | HtmlGraphicPublication;
  cue: PlayoutProjectSourceCue | null;
};
function integrity(): never {
  throw new ApiError(503, "playout_urgent_integrity");
}
function stored<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) return integrity();
  return parsed.data;
}
function counter(value: string | number) {
  if (typeof value === "string" && !/^[1-9][0-9]*$/.test(value))
    return integrity();
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) return integrity();
  return number;
}
function digest(value: unknown) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
async function sourceBoundary<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ApiError && error.code === "playout_source_integrity")
      return integrity();
    throw error;
  }
}
function target(project: PlayoutProject, sequenceId: string) {
  const sequences = new Set<string>();
  const ids = new Set<string>();
  try {
    for (const sequence of project.sequences) {
      if (sequences.has(sequence.id)) return integrity();
      sequences.add(sequence.id);
      validatePlayoutSequence(sequence);
      for (const entry of [...sequence.blocks, ...(sequence.waiting ?? [])]) {
        const origin = readPlayoutSourceOrigin(entry);
        if (
          ids.has(entry.id) ||
          entry.usage.workspaceId !== project.workspaceId ||
          entry.usage.cuesheetId !== project.source.cuesheetId ||
          (origin.kind === "cue" &&
            origin.cuesheetId !== project.source.cuesheetId)
        )
          return integrity();
        ids.add(entry.id);
      }
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    return integrity();
  }
  const sequence = project.sequences.find((entry) => entry.id === sequenceId);
  if (!sequence) throw new ApiError(404, "not_found");
  return sequence;
}
async function readPublication(
  client: PoolClient,
  workspaceId: string,
  ref: { id: string; revision: number },
) {
  const rows = await client.query<{
    workspace_id: string;
    graphic_id: string;
    revision: string | number;
    source_draft_id: string;
    source_draft_revision: string | number;
    document: unknown;
  }>(
    "SELECT workspace_id,graphic_id,revision,source_draft_id,source_draft_revision,document FROM v2_authoring.publications WHERE workspace_id=$1 AND graphic_id=$2 AND revision=$3",
    [workspaceId, ref.id, ref.revision],
  );
  const row = rows.rows[0];
  if (!row) throw new ApiError(422, "publication_missing");
  if (rows.rows.length !== 1) return integrity();
  const publication = stored(graphicPublicationSchema, row.document);
  if (
    row.workspace_id !== workspaceId ||
    row.graphic_id !== ref.id ||
    counter(row.revision) !== ref.revision ||
    publication.workspaceId !== workspaceId ||
    canonicalJson({
      id: publication.definition.id,
      revision: publication.definition.revision,
    }) !== canonicalJson(ref) ||
    publication.sourceDraft.id !== row.source_draft_id ||
    publication.sourceDraft.revision !== counter(row.source_draft_revision)
  )
    return integrity();
  return publication;
}
async function readHtmlPublication(
  client: PoolClient,
  workspaceId: string,
  ref: { id: string; revision: number },
) {
  const rows = await client.query<{
    id: string;
    revision: string | number;
    document: unknown;
  }>(
    "SELECT id,revision,document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3",
    [workspaceId, ref.id, ref.revision],
  );
  const row = rows.rows[0];
  if (!row) throw new ApiError(422, "publication_missing");
  const publication = stored(htmlPublicationSchema, row.document);
  if (
    rows.rows.length !== 1 ||
    publication.workspaceId !== workspaceId ||
    row.id !== ref.id ||
    publication.id !== ref.id ||
    counter(row.revision) !== ref.revision ||
    publication.revision !== ref.revision
  )
    return integrity();
  return publication;
}
function stepsFor(publication: GraphicPublication | HtmlGraphicPublication) {
  return "document" in publication
    ? publication.document.steps.map(({ id, label }) => ({
        id,
        label: label || id,
      }))
    : [];
}
function mergeInputs(
  material: PlayoutUrgentMaterial,
  inputs: PlayoutUrgentPreviewRequest["inputs"],
) {
  if (inputs === undefined) return material;
  if (isCuesheetHtml(material.usage)) {
    if (
      "values" in inputs ||
      "motionStep" in inputs ||
      "overrides" in inputs ||
      "editorOverrides" in inputs
    )
      throw new ApiError(400, "invalid_request");
    const usage = htmlCuesheetUsageSchema.parse({
      ...material.usage,
      ...(inputs.title === undefined ? {} : { title: inputs.title }),
      ...("htmlInputs" in inputs
        ? { htmlInputs: { ...material.usage.htmlInputs, ...inputs.htmlInputs } }
        : {}),
      ...("htmlStep" in inputs && inputs.htmlStep !== undefined
        ? { htmlStep: inputs.htmlStep }
        : {}),
    });
    return stored(playoutUrgentMaterialSchema, { ...material, usage });
  }
  if ("htmlInputs" in inputs || "htmlStep" in inputs)
    throw new ApiError(400, "invalid_request");
  const usage = graphicUsageSchema.parse({
    ...material.usage,
    ...(inputs.title === undefined ? {} : { title: inputs.title }),
    data: {
      ...material.usage.data,
      values: {
        ...material.usage.data.values,
        ...("values" in inputs ? inputs.values : {}),
      },
    },
    instance: {
      ...material.usage.instance,
      overrides: {
        ...material.usage.instance.overrides,
        ...("overrides" in inputs ? inputs.overrides : {}),
      },
      ...("editorOverrides" in inputs && inputs.editorOverrides !== undefined
        ? {
            editorOverrides: {
              ...material.usage.instance.editorOverrides,
              ...inputs.editorOverrides,
            },
          }
        : {}),
    },
  });
  if ("motionStep" in inputs) {
    if (inputs.motionStep === null) delete usage.motionStep;
    else if (inputs.motionStep !== undefined)
      usage.motionStep = inputs.motionStep;
  }
  return stored(playoutUrgentMaterialSchema, { ...material, usage });
}
function placementContext(material: PlayoutUrgentMaterial) {
  if (material.sourceOrigin.kind !== "cue") return {};
  if (material.sourceStructure)
    return {
      sourceParentItemId: material.sourceStructure.parentSourceItemId,
      sourceSectionId: material.sourceStructure.sourceSectionId,
    };
  const parent = material.sourceSeed?.facets.find(
    (entry) => entry.facet.kind === "parent",
  )?.cell;
  if (
    parent?.state !== "value" ||
    (parent.value !== null && typeof parent.value !== "string")
  )
    return integrity();
  return {
    sourceParentItemId: parent.value,
    sourceSectionId: material.sourceSectionId,
  };
}

export class PlayoutUrgentStore {
  private readonly writes: ManagementOperations;
  private readonly projects: PlayoutProjectStore;
  constructor(
    private readonly pool: Pool,
    beforeWrite?: (client: PoolClient) => Promise<void>,
  ) {
    this.writes = new ManagementOperations(
      pool,
      ["draft.read", "playout.edit"],
      beforeWrite,
      checkProjectWorkflowResult,
    );
    this.projects = new PlayoutProjectStore(pool);
  }
  operation(
    scope: WorkspaceScope,
    action: typeof playoutUrgentAction | typeof playoutWaitingPlaceAction,
    key: string,
  ) {
    return this.writes.operation(scope, action, key);
  }
  private async material(
    client: PoolClient,
    scope: WorkspaceScope,
    project: PlayoutProject,
    request: PlayoutUrgentPreviewRequest,
    cue: PlayoutProjectSourceCue | null,
  ): Promise<Material> {
    const sequence = target(project, request.sequenceId);
    if (request.source.kind === "waiting") {
      if (request.inputs !== undefined)
        throw new ApiError(400, "invalid_request");
      const waitingId = request.source.waitingId;
      const entry = sequence.waiting?.find((value) => value.id === waitingId);
      if (!entry) throw new ApiError(404, "not_found");
      const {
        id: _id,
        revision: _revision,
        reason: _reason,
        requested: _requested,
        ...data
      } = entry;
      const material = stored(playoutUrgentMaterialSchema, data);
      return {
        material,
        publication: await (isCuesheetHtml(material.usage)
          ? readHtmlPublication
          : readPublication)(
          client,
          scope.workspaceId,
          playoutUsageReference(material.usage),
        ),
        cue: null,
      };
    }
    if (request.source.kind === "html-publication") {
      const ref = request.source.definitionRef;
      const publication = await readHtmlPublication(
        client,
        scope.workspaceId,
        ref,
      );
      const material = stored(playoutUrgentMaterialSchema, {
        sourceOrigin: {
          kind: "publication",
          workspaceId: scope.workspaceId,
          definitionRef: ref,
        },
        sourceItemId: null,
        sourceItemRevision: null,
        sourceSectionId: null,
        steps: stepsFor(publication),
        usage: {
          schemaVersion: 1,
          kind: "html",
          workspaceId: scope.workspaceId,
          cuesheetId: project.source.cuesheetId,
          id: "playout-preview",
          revision: 1,
          title: publication.title,
          parentId: null,
          ref,
          htmlInputs: {},
          htmlStep: publication.document.steps[0]?.id,
        },
      });
      return {
        material: mergeInputs(material, request.inputs),
        publication,
        cue: null,
      };
    }
    if (request.source.kind === "publication") {
      const ref = request.source.definitionRef;
      const publication = await readPublication(client, scope.workspaceId, ref);
      const material = stored(playoutUrgentMaterialSchema, {
        sourceOrigin: {
          kind: "publication",
          workspaceId: scope.workspaceId,
          definitionRef: ref,
        },
        sourceItemId: null,
        sourceItemRevision: null,
        sourceSectionId: null,
        steps: [],
        usage: {
          schemaVersion: 1,
          workspaceId: scope.workspaceId,
          // Rendering context only. Explicit publication origin prevents cue attribution.
          cuesheetId: project.source.cuesheetId,
          id: "playout-preview",
          revision: 1,
          title: publication.metadata.title,
          parentId: null,
          instance: {
            id: "playout-preview-instance",
            revision: 1,
            definitionRef: ref,
            variantId: null,
            overrides: {},
          },
          data: { revision: 1, values: {} },
        },
      });
      return {
        material: mergeInputs(material, request.inputs),
        publication,
        cue: null,
      };
    }
    if (
      !cue ||
      cue.cuesheetId !== project.source.cuesheetId ||
      cue.workspaceId !== scope.workspaceId
    )
      return integrity();
    checkManagementRevision(
      cue.revision,
      request.source.expectedCuesheetRevision,
    );
    const sourceItemId = request.source.sourceItemId;
    const item = cue.items.find((value) => value.id === sourceItemId);
    if (!item || isCuesheetSection(item)) throw new ApiError(404, "not_found");
    checkManagementRevision(item.revision, request.source.expectedItemRevision);
    if (
      [...sequence.blocks, ...(sequence.waiting ?? [])].some((entry) => {
        const origin = readPlayoutSourceOrigin(entry);
        return (
          origin.kind === "cue" &&
          origin.sourceItemId === item.id &&
          origin.cuesheetId === cue.cuesheetId
        );
      })
    )
      throw new ApiError(409, "playout_urgent_source_duplicate");
    let seed: ReturnType<typeof capturePlayoutProjectSourceSeed>;
    try {
      seed = capturePlayoutProjectSourceSeed(cue, item.id);
    } catch {
      return integrity();
    }
    const section = seed.facets.find(
      (entry) => entry.facet.kind === "section",
    )?.cell;
    if (
      section?.state !== "value" ||
      (section.value !== null && typeof section.value !== "string")
    )
      return integrity();
    const publication = await (isCuesheetHtml(item)
      ? readHtmlPublication
      : readPublication)(
      client,
      scope.workspaceId,
      playoutUsageReference(item),
    );
    const material = stored(playoutUrgentMaterialSchema, {
      usage: item,
      sourceOrigin: { kind: "cue", ...seed.origin },
      sourceItemId: item.id,
      sourceItemRevision: item.revision,
      sourceSectionId: section.value,
      sourceSeed: seed,
      sourceCheckpoint: createPlayoutSourceCheckpoint(
        seed.origin,
        seed.version,
      ),
      steps: stepsFor(publication),
    });
    return {
      material: mergeInputs(material, request.inputs),
      publication,
      cue,
    };
  }
  private async inspected(
    client: PoolClient,
    scope: WorkspaceScope,
    project: PlayoutProject,
    request: PlayoutUrgentPreviewRequest,
    cue: PlayoutProjectSourceCue | null,
    observation: Observation,
    readOnly: boolean,
  ) {
    const selected = await this.material(client, scope, project, request, cue);
    if (
      request.placement.schedulingMode === "manual" &&
      (request.source.kind !== "html-publication" ||
        !isCuesheetHtml(selected.material.usage))
    )
      throw new ApiError(400, "invalid_request");
    if (
      !isCuesheetHtml(selected.material.usage) &&
      selected.material.steps.length
    )
      throw new ApiError(422, "playout_output_static_only");
    try {
      await this.projects.validate(client, scope, [selected.material], {
        readOnly,
      });
    } catch (error) {
      if (error instanceof z.ZodError) return integrity();
      throw error;
    }
    let proposal: ReturnType<typeof proposePlayoutUrgentPlacement>;
    try {
      proposal = proposePlayoutUrgentPlacement(
        target(project, request.sequenceId),
        {
          placement: request.placement,
          steps: selected.material.steps,
          ...placementContext(selected.material),
        },
      );
    } catch (error) {
      if (error instanceof ApiError) throw error;
      return integrity();
    }
    const reviewToken = digest({
      request,
      projectHash: digest(project),
      cueHash: selected.cue ? digest(selected.cue) : null,
      publicationHash: digest(selected.publication),
      material: selected.material,
      proposal,
      outputBasis: playoutReviewOutputBasis(observation),
    });
    const response = stored(playoutUrgentPreviewResponseSchema, {
      expectedRevision: project.revision,
      sequenceId: request.sequenceId,
      title: selected.material.usage.title,
      sourceOrigin: selected.material.sourceOrigin,
      usage: selected.material.usage,
      steps: selected.material.steps,
      proposal,
      reviewToken,
    });
    return { material: selected.material, response };
  }
  preview(scope: WorkspaceScope, projectId: string, value: unknown) {
    const request = playoutUrgentPreviewRequestSchema.parse(value);
    return sourceBoundary(() =>
      transaction(this.pool, async (client) => {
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
        const project = await readAuthoritativePlayoutProject(
          client,
          scope.workspaceId,
          projectId,
        );
        checkManagementRevision(project.revision, request.expectedRevision);
        const cue =
          request.source.kind === "cue"
            ? await readAuthoritativePlayoutCue(
                client,
                scope.workspaceId,
                project.source.cuesheetId,
              )
            : null;
        const observation = await readAuthoritativePlayoutObservation(
          client,
          project,
        );
        return (
          await this.inspected(
            client,
            scope,
            project,
            request,
            cue,
            observation,
            true,
          )
        ).response;
      }),
    );
  }
  private async locked(
    client: PoolClient,
    scope: WorkspaceScope,
    projectId: string,
    fromCue: boolean,
  ) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      canonicalJson(["playout-session", scope.workspaceId, projectId]),
    ]);
    const sessions = await client.query<{ id: string }>(
      "SELECT id FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND project_id=$2 AND NOT retired ORDER BY document#>>'{identity,kind}' ASC FOR UPDATE",
      [scope.workspaceId, projectId],
    );
    if (sessions.rows.length > 2) return integrity();
    const probe = await readAuthoritativePlayoutProject(
      client,
      scope.workspaceId,
      projectId,
    );
    const cue = fromCue
      ? await readAuthoritativePlayoutCue(
          client,
          scope.workspaceId,
          probe.source.cuesheetId,
          true,
        )
      : null;
    const project = await readAuthoritativePlayoutProject(
      client,
      scope.workspaceId,
      projectId,
      true,
    );
    if (probe.source.cuesheetId !== project.source.cuesheetId)
      return integrity();
    const observation = await readAuthoritativePlayoutObservation(
      client,
      project,
    );
    if (
      (observation?.session.identity.sessionId ?? null) !==
      (sessions.rows[0]?.id ?? null)
    )
      return integrity();
    return { project, cue, observation };
  }
  private failure(error: unknown, current: number): never {
    if (error instanceof ApiError) throw error;
    const code = error instanceof Error ? error.message : "";
    if (code === "timeline_track_locked")
      throw new ApiError(422, "timeline_track_locked");
    if (code === "revision_conflict" || code === "revision_exhausted")
      throw new ApiError(409, "revision_conflict", current);
    if (code === "playout_urgent_source_duplicate")
      throw new ApiError(409, "playout_urgent_source_duplicate");
    if (code === "playout_urgent_no_space")
      throw new ApiError(422, "playout_urgent_no_space");
    if (
      [
        "timeline_invalid",
        "timeline_identity",
        "timeline_overlap",
        "timeline_parent",
        "timeline_parent_range",
      ].includes(code)
    )
      throw new ApiError(422, "timeline_invalid");
    return integrity();
  }
  private async save(
    client: PoolClient,
    scope: WorkspaceScope,
    project: PlayoutProject,
    sequenceId: string,
    entryId: string,
  ) {
    const sequence = target(project, sequenceId);
    const entry = [...sequence.blocks, ...(sequence.waiting ?? [])].find(
      (value) => value.id === entryId,
    );
    if (!entry) return integrity();
    try {
      const block = sequence.blocks.find((value) => value.id === entryId);
      if (block)
        await this.projects.initializeTransitions(client, scope, [block]);
      await this.projects.validate(client, scope, [entry]);
    } catch (error) {
      if (error instanceof z.ZodError) return integrity();
      throw error;
    }
    project.updatedAt = new Date().toISOString();
    const json = JSON.stringify(project);
    if (Buffer.byteLength(json) > 1_800_000)
      throw new ApiError(413, "payload_too_large");
    await client.query(
      "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb,revision=$4,updated_at=now() WHERE workspace_id=$1 AND id=$2",
      [scope.workspaceId, project.id, json, project.revision],
    );
  }
  add(scope: WorkspaceScope, projectId: string, key: string, value: unknown) {
    const request = playoutUrgentAddRequestSchema.parse(value);
    const { reviewToken, ...previewRequest } = request;
    return sourceBoundary(() =>
      this.writes.write(
        { scope, action: playoutUrgentAction, key, targetId: projectId },
        request,
        async (client) => {
          const locked = await this.locked(
            client,
            scope,
            projectId,
            request.source.kind === "cue",
          );
          checkManagementRevision(
            locked.project.revision,
            request.expectedRevision,
          );
          const reviewed = await this.inspected(
            client,
            scope,
            locked.project,
            previewRequest,
            locked.cue,
            locked.observation,
            false,
          );
          if (reviewed.response.reviewToken !== reviewToken)
            throw new ApiError(409, "playout_urgent_review_stale");
          let result: ReturnType<typeof insertPlayoutUrgentEntry>;
          try {
            result = insertPlayoutUrgentEntry(
              locked.project,
              {
                expectedRevision: request.expectedRevision,
                sequenceId: request.sequenceId,
                placement: request.placement,
                material: reviewed.material,
              },
              randomUUID,
            );
          } catch (error) {
            return this.failure(error, locked.project.revision);
          }
          await this.save(
            client,
            scope,
            result.project,
            request.sequenceId,
            result.entryId,
          );
          return {
            result,
            beforeRevision: locked.project.revision,
            afterRevision: result.project.revision,
            changedSections: [
              "urgent.add",
              request.sequenceId,
              result.entryId,
              result.proposal.kind,
            ],
          };
        },
      ),
    );
  }
  place(scope: WorkspaceScope, projectId: string, key: string, value: unknown) {
    const request = playoutWaitingPlaceRequestSchema.parse(value);
    const { reviewToken, waitingId, ...rest } = request;
    const previewRequest: PlayoutUrgentPreviewRequest = {
      ...rest,
      source: { kind: "waiting", waitingId },
    };
    return sourceBoundary(() =>
      this.writes.write(
        { scope, action: playoutWaitingPlaceAction, key, targetId: projectId },
        request,
        async (client) => {
          const locked = await this.locked(client, scope, projectId, false);
          checkManagementRevision(
            locked.project.revision,
            request.expectedRevision,
          );
          const reviewed = await this.inspected(
            client,
            scope,
            locked.project,
            previewRequest,
            null,
            locked.observation,
            false,
          );
          if (reviewed.response.reviewToken !== reviewToken)
            throw new ApiError(409, "playout_urgent_review_stale");
          if (reviewed.response.proposal.kind !== "placed")
            throw new ApiError(422, "playout_urgent_no_space");
          let result: ReturnType<typeof placePlayoutWaitingEntry>;
          try {
            result = placePlayoutWaitingEntry(locked.project, request);
          } catch (error) {
            return this.failure(error, locked.project.revision);
          }
          await this.save(
            client,
            scope,
            result.project,
            request.sequenceId,
            result.entryId,
          );
          return {
            result,
            beforeRevision: locked.project.revision,
            afterRevision: result.project.revision,
            changedSections: [
              "waiting.place",
              request.sequenceId,
              result.entryId,
            ],
          };
        },
      ),
    );
  }
}

export function registerPlayoutUrgentRoutes(app: FastifyInstance, pool: Pool) {
  const store = new PlayoutUrgentStore(pool);
  const params = z.object({ workspaceId: resourceId, projectId: resourceId });
  const base = "/api/v2/workspaces/:workspaceId/playout-projects/:projectId";
  const context = (value: unknown, actorId: string) => {
    const parsed = params.parse(value);
    return {
      scope: { workspaceId: parsed.workspaceId, actorId },
      projectId: parsed.projectId,
    };
  };
  app.post(`${base}/urgent-preview`, (request) => {
    const c = context(request.params, request.actorId);
    return store.preview(c.scope, c.projectId, request.body);
  });
  app.post(`${base}/urgent-add`, (request) => {
    const c = context(request.params, request.actorId);
    return store.add(
      c.scope,
      c.projectId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  app.post(`${base}/waiting-place`, (request) => {
    const c = context(request.params, request.actorId);
    return store.place(
      c.scope,
      c.projectId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  return store;
}
