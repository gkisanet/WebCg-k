import { randomUUID } from "node:crypto";
import {
  assertPlayoutTracksEditable,
  canonicalJson,
  convertProjectSchema,
  copyPlayoutSequence,
  createPlayoutSchema,
  createPlayoutSequence,
  defaultPlayoutTransitions,
  deletePlayoutBlocks,
  duplicatePlayoutBlocks,
  type GraphicPublication,
  type HtmlGraphicPublication,
  htmlPublicationSchema,
  htmlRequiredImages,
  isCuesheetHtml,
  type PlayoutBlock,
  type PlayoutEdit,
  type PlayoutSequence,
  type PlayoutStep,
  type PlayoutStructureChange,
  type PlayoutSummary,
  type PlayoutUsage,
  parseGraphicPublication,
  placePlayoutBlock,
  placePlayoutBlocks,
  playoutEditSchema,
  playoutProjectHistorySchema,
  playoutProjectSchema,
  playoutStructureChange,
  projectActionSchema,
  projectPageQuerySchema,
  proposePlayoutGuConversion,
  resolveHtmlCuesheetUsage,
  revertPlayoutStructure,
  type storedPlayoutProjectSchema,
  swapPlayoutBlocks,
  validateGraphicUsage,
  validatePlayoutSequence,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { readCuesheet } from "./cuesheets";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { validateHtmlImages } from "./html-assets";
import { withHttpAbort } from "./http-abort";
import {
  checkManagementRevision,
  ManagementOperations,
} from "./management-operations";
import {
  checkedProjectResult,
  checkedStoredProject,
} from "./project-integrity";
import {
  activeResourceSql,
  assertResourceActive,
} from "./resource-lifecycle-state";
import { validateUsageAssets } from "./usage-assets";
import { authorize, type WorkspaceScope } from "./workspaces";

/** Audit identifiers describe what changed; input values stay out of audit metadata. */
function editAuditSections(edit: PlayoutEdit["edit"], before: PlayoutSequence) {
  const targets =
    "blockId" in edit
      ? [edit.blockId]
      : "waitingId" in edit
        ? [edit.waitingId]
        : "blockIds" in edit
          ? edit.blockIds
          : "placements" in edit
            ? edit.placements.map((placement) => placement.blockId)
            : [];
  const fields = "fieldId" in edit ? [edit.fieldId] : [];
  if (edit.kind === "block.html" || edit.kind === "waiting.html") {
    const target = "blockId" in edit ? edit.blockId : edit.waitingId;
    const original = [...before.blocks, ...(before.waiting ?? [])].find(
      (block) => block.id === target,
    );
    const previous =
      original && isCuesheetHtml(original.usage)
        ? original.usage.htmlInputs
        : {};
    for (const field of new Set([
      ...Object.keys(previous),
      ...Object.keys(edit.htmlInputs),
    ]))
      if (
        canonicalJson(previous[field] ?? null) !==
        canonicalJson(edit.htmlInputs[field] ?? null)
      )
        fields.push(field);
  }
  return [
    edit.kind,
    edit.sequenceId,
    ...targets.map((target) => `target:${target}`),
    ...fields.map((field) => `field:${field}`),
  ];
}

export const playoutActionSchema = projectActionSchema;
export const playoutProjectSummary = (
  p: z.infer<typeof storedPlayoutProjectSchema>,
): PlayoutSummary => ({
  id: p.id,
  title: p.title,
  revision: p.revision,
  outlet: p.outlet,
  airDate: p.airDate,
  assigneeActorId: p.assigneeActorId ?? null,
  programId: p.programId,
  status: p.status,
  updatedAt: p.updatedAt,
  sequenceCount: p.sequences.length,
  source: {
    cuesheetId: p.source.cuesheetId,
    title: p.source.title,
    revision: p.source.revision,
  },
});
export class PlayoutProjectStore {
  private readonly writes: ManagementOperations;
  constructor(
    private readonly pool: Pool,
    beforeWrite?: (client: PoolClient) => Promise<void>,
  ) {
    this.writes = new ManagementOperations(
      pool,
      ["draft.read", "playout.edit"],
      beforeWrite,
    );
  }
  private async read(
    client: PoolClient,
    scope: WorkspaceScope,
    id: string,
    lock = false,
  ) {
    const result = await client.query<{ document: unknown; revision: number }>(
      `SELECT document,revision::float8 AS revision FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2 ${lock ? "FOR UPDATE" : ""}`,
      [scope.workspaceId, id],
    );
    if (!result.rows[0]) throw new ApiError(404, "not_found");
    await assertResourceActive(client, scope.workspaceId, "project", id);
    const project = checkedStoredProject(
      result.rows[0].document,
      scope.workspaceId,
      id,
      result.rows[0].revision,
    );
    return { ...project, assigneeActorId: project.assigneeActorId ?? null };
  }
  private async htmlPublication(
    client: PoolClient,
    scope: WorkspaceScope,
    ref: { id: string; revision: number },
  ): Promise<HtmlGraphicPublication> {
    const row = await client.query<{ document: unknown }>(
      "SELECT document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3",
      [scope.workspaceId, ref.id, ref.revision],
    );
    if (!row.rows[0]) throw new ApiError(422, "publication_missing");
    const publication = htmlPublicationSchema.parse(row.rows[0].document);
    if (
      publication.workspaceId !== scope.workspaceId ||
      publication.id !== ref.id ||
      publication.revision !== ref.revision
    )
      throw new ApiError(503, "playout_source_integrity");
    return publication;
  }
  /** Only for newly created/placed blocks; never reinterpret a saved operator choice. */
  async initializeTransitions(
    client: PoolClient,
    scope: WorkspaceScope,
    blocks: PlayoutBlock[],
  ) {
    for (const block of blocks) {
      const motion = isCuesheetHtml(block.usage)
        ? (await this.htmlPublication(client, scope, block.usage.ref)).document
            .playoutMotion
        : undefined;
      block.transitions = defaultPlayoutTransitions(motion);
    }
  }
  async validate(
    client: PoolClient,
    scope: WorkspaceScope,
    blocks: readonly {
      usage: PlayoutUsage;
      steps?: PlayoutStep[];
      transitions?: import("@webcg/contracts").PlayoutTransitions;
    }[],
    options?: { readOnly?: boolean },
  ) {
    const publications = new Map<string, GraphicPublication>();
    for (const block of blocks) {
      if (
        !isCuesheetHtml(block.usage) &&
        (block.transitions?.in.kind === "builtin" ||
          block.transitions?.out.kind === "builtin")
      )
        throw new ApiError(400, "invalid_request");
      if (isCuesheetHtml(block.usage)) {
        const publication = await this.htmlPublication(
          client,
          scope,
          block.usage.ref,
        );
        try {
          for (const side of ["in", "out"] as const)
            if (
              block.transitions?.[side].kind === "builtin" &&
              !publication.document.playoutMotion?.[side]
            )
              throw new Error("html_builtin_transition_unsupported");
          const resolved = resolveHtmlCuesheetUsage(publication, block.usage);
          await validateHtmlImages(
            client,
            scope,
            htmlRequiredImages(resolved.document, resolved.values),
            "workspace",
            options,
          );
          if (
            block.steps &&
            canonicalJson(block.steps) !==
              canonicalJson(
                publication.document.steps.map(({ id, label }) => ({
                  id,
                  label: label || id,
                })),
              )
          )
            throw new Error("html_steps_mismatch");
        } catch {
          throw new ApiError(422, "usage_invalid");
        }
        continue;
      }
      const ref = block.usage.instance.definitionRef;
      const key = JSON.stringify([ref.id, ref.revision]);
      let publication = publications.get(key);
      if (!publication) {
        const row = await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.publications WHERE workspace_id=$1 AND graphic_id=$2 AND revision=$3",
          [scope.workspaceId, ref.id, ref.revision],
        );
        if (!row.rows[0]) throw new ApiError(422, "publication_missing");
        publication = parseGraphicPublication(row.rows[0].document);
        publications.set(key, publication);
      }
      try {
        validateGraphicUsage(publication, block.usage);
      } catch {
        throw new ApiError(422, "usage_invalid");
      }
      await validateUsageAssets(
        client,
        scope,
        publication,
        block.usage,
        options,
      );
    }
  }
  list(scope: WorkspaceScope, value: unknown, signal?: AbortSignal) {
    const query = projectPageQuerySchema.parse(value);
    return transaction(this.pool, async (client) => {
      // IDs and each subsequently validated document come from the same snapshot.
      // Do not retain a page of complete source documents just to return summaries.
      signal?.throwIfAborted();
      await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await authorize(client, scope, ["draft.read"]);
      const rows = await client.query<{
        id: string;
        revision: number;
      }>(
        `SELECT id,revision::float8 AS revision FROM v2_authoring.playout_preparations
         WHERE workspace_id=$1 AND ($2::text IS NULL OR id COLLATE "C" > $2)
         AND ${activeResourceSql("project", "playout_preparations.workspace_id", "playout_preparations.id")}
         AND ($3::text IS NULL OR strpos(lower(document->>'title'),lower($3))>0)
         AND ($4::text IS NULL OR document->>'outlet'=$4)
         AND ($5::text IS NULL OR document#>>'{source,cuesheetId}'=$5)
         AND ($7::text IS NULL OR document->>'assigneeActorId'=$7)
         AND ($8::text IS NULL OR document->>'programId'=$8)
         ORDER BY id COLLATE "C" LIMIT $6`,
        [
          scope.workspaceId,
          query.after ?? null,
          query.q ?? null,
          query.outlet ?? null,
          query.cuesheetId ?? null,
          query.limit + 1,
          query.assigneeActorId ?? null,
          query.programId ?? null,
        ],
      );
      const items: PlayoutSummary[] = [];
      for (const metadata of rows.rows.slice(0, query.limit)) {
        signal?.throwIfAborted();
        const row = (
          await client.query<{ document: unknown }>(
            "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
            [scope.workspaceId, metadata.id],
          )
        ).rows[0];
        signal?.throwIfAborted();
        if (!row) throw Error("project_list_snapshot");
        items.push(
          playoutProjectSummary(
            checkedStoredProject(
              row.document,
              scope.workspaceId,
              metadata.id,
              metadata.revision,
            ),
          ),
        );
      }
      signal?.throwIfAborted();
      return {
        items,
        nextCursor:
          rows.rows.length > query.limit ? (items.at(-1)?.id ?? null) : null,
      };
    });
  }
  get(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const project = await this.read(client, scope, id);
      const source = await client.query<{ revision: string }>(
        "SELECT document->>'revision' AS revision FROM v2_authoring.cuesheets WHERE workspace_id=$1 AND id=$2",
        [scope.workspaceId, project.source.cuesheetId],
      );
      const currentSourceRevision = source.rows[0]
        ? Number(source.rows[0].revision)
        : null;
      if (
        currentSourceRevision !== null &&
        (!Number.isSafeInteger(currentSourceRevision) ||
          currentSourceRevision < 1)
      )
        throw Error("project_source_revision_integrity");
      return {
        project:
          project.schemaVersion === 1
            ? proposePlayoutGuConversion(project)
            : project,
        conversionRequired: project.schemaVersion === 1,
        currentSourceRevision,
      };
    });
  }
  operation(scope: WorkspaceScope, action: string, key: string) {
    projectActionSchema.parse(action);
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "playout.edit"]);
      const rows = await client.query<{
        result: unknown;
        target_id: string | null;
        after_revision: number | null;
      }>(
        `SELECT o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o
         LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key)
         WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4`,
        [scope.workspaceId, scope.actorId, action, key],
      );
      const row = rows.rows[0];
      if (!row) return { status: "unknown" as const };
      if (!row.target_id || row.after_revision === null)
        throw Error("project_receipt_audit_missing");
      return {
        status: "committed" as const,
        action,
        key,
        result: checkedProjectResult(
          row.result,
          scope.workspaceId,
          row.target_id,
          row.after_revision,
        ),
      };
    });
  }
  history(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      await this.read(client, scope, id);
      const result = await client.query<{
        id: string;
        action: string;
        actorId: string;
        at: Date;
        actorLabel: string;
        beforeRevision: string | null;
        afterRevision: string;
        sections: string[];
      }>(
        `SELECT a.id::text, CASE WHEN a.action='playout.edit' THEN a.changed_sections[1] ELSE a.action END AS action,
         a.actor_id AS "actorId",COALESCE(m.actor_label,a.actor_id) AS "actorLabel",a.created_at AS at,
         a.before_revision AS "beforeRevision",a.after_revision AS "afterRevision",a.changed_sections AS sections
         FROM v2_authoring.audit a LEFT JOIN v2_authoring.memberships m ON m.workspace_id=a.workspace_id AND m.actor_id=a.actor_id
         WHERE a.workspace_id=$1 AND a.target_id=$2 AND a.action IN ('playout.create','playout.edit','playout.convert','playout.source.apply','playout.urgent.add','playout.waiting.place') ORDER BY a.id DESC LIMIT 50`,
        [scope.workspaceId, id],
      );
      // Project history is an operator view, not an execution authorization.
      // Project only bounded scalar summaries; never transfer render snapshots.
      const executions = await client.query<{
        id: string;
        sessionId: string;
        actorId: string;
        actorLabel: string;
        kind: string;
        status: string;
        acceptedAtMs: string;
        appliedAtMs: string | null;
        reason: string | null;
        targetId: string | null;
        titles: string[];
      }>(
        `WITH recent AS MATERIALIZED (
          SELECT ec.* FROM v2_authoring.playout_execution_commands ec
          JOIN v2_authoring.playout_sessions s ON s.workspace_id=ec.workspace_id AND s.id=ec.session_id
          WHERE s.workspace_id=$1 AND s.project_id=$2
          ORDER BY (ec.document->>'acceptedAtMs')::bigint DESC,ec.id DESC LIMIT 50
        ) SELECT ec.id,ec.session_id AS "sessionId",ec.document->>'actorId' AS "actorId",
          COALESCE(m.actor_label,ec.document->>'actorId') AS "actorLabel",
          ec.document#>>'{action,kind}' AS kind,ec.document->>'status' AS status,
          ec.document->>'acceptedAtMs' AS "acceptedAtMs",ec.document->>'appliedAtMs' AS "appliedAtMs",
          ec.document->>'reason' AS reason,COALESCE(ec.document#>>'{action,blockId}',ec.document#>>'{action,targetBlockId}') AS "targetId",
          ARRAY(SELECT layer#>>'{block,usage,title}' FROM jsonb_array_elements(ec.document#>'{snapshot,layers}') WITH ORDINALITY AS layers(layer,n) WHERE n<=16 ORDER BY n) AS titles
        FROM recent ec LEFT JOIN v2_authoring.memberships m ON m.workspace_id=ec.workspace_id AND m.actor_id=ec.document->>'actorId'
        ORDER BY (ec.document->>'acceptedAtMs')::bigint DESC,ec.id DESC`,
        [scope.workspaceId, id],
      );
      return playoutProjectHistorySchema.parse({
        items: result.rows.map(({ sections, ...row }) => ({
          ...row,
          at: row.at.toISOString(),
          beforeRevision:
            row.beforeRevision === null ? null : Number(row.beforeRevision),
          afterRevision: Number(row.afterRevision),
          sequenceId: row.action.startsWith("playout.")
            ? null
            : (sections[1] ?? null),
          targetIds: sections
            .filter((s) => s.startsWith("target:"))
            .map((s) => s.slice(7)),
          fieldIds: sections
            .filter((s) => s.startsWith("field:"))
            .map((s) => s.slice(6)),
        })),
        executions: executions.rows.map((row) => ({
          ...row,
          acceptedAtMs: Number(row.acceptedAtMs),
          appliedAtMs:
            row.appliedAtMs === null ? null : Number(row.appliedAtMs),
        })),
      });
    });
  }
  create(scope: WorkspaceScope, key: string, value: unknown) {
    const request = createPlayoutSchema.parse(value);
    return this.writes
      .write(
        { scope, action: "playout.create", key, targetId: request.id },
        request,
        async (client) => {
          // The source lock is also taken by all full, item and field saves.
          const source = await readCuesheet(
            client,
            scope.workspaceId,
            request.cuesheet.id,
            true,
          );
          checkManagementRevision(
            source.cuesheet.revision,
            request.cuesheet.expectedRevision,
          );
          const steps = new Map<string, PlayoutStep[]>();
          for (const item of source.items)
            if (isCuesheetHtml(item)) {
              const publication = await this.htmlPublication(
                client,
                scope,
                item.ref,
              );
              resolveHtmlCuesheetUsage(publication, item);
              steps.set(
                item.id,
                publication.document.steps.map(({ id, label }) => ({
                  id,
                  label: label || id,
                })),
              );
            }
          let sequence: ReturnType<typeof createPlayoutSequence>;
          try {
            sequence = createPlayoutSequence(
              source.items,
              request.layout,
              randomUUID,
              (item) => steps.get(item.id) ?? [],
              request.title,
              source.cuesheet.revision,
            );
          } catch {
            throw new ApiError(422, "timeline_invalid");
          }
          await this.initializeTransitions(client, scope, sequence.blocks);
          await this.validate(client, scope, sequence.blocks);
          const now = new Date().toISOString();
          const project = playoutProjectSchema.parse({
            schemaVersion: 2,
            id: request.id,
            workspaceId: scope.workspaceId,
            programId: source.cuesheet.programId,
            title: request.title,
            revision: 1,
            outlet: request.outlet,
            airDate: source.cuesheet.airDate,
            assigneeActorId: scope.actorId,
            status: "preparing",
            createdAt: now,
            updatedAt: now,
            source: {
              cuesheetId: source.cuesheet.id,
              title: source.cuesheet.title,
              revision: source.cuesheet.revision,
              capturedAt: now,
              items: source.items,
            },
            sequences: [sequence],
          });
          const json = JSON.stringify(project);
          if (Buffer.byteLength(json) > 1_800_000)
            throw new ApiError(413, "payload_too_large");
          await client.query(
            "INSERT INTO v2_authoring.playout_preparations(workspace_id,id,revision,document) VALUES($1,$2,1,$3::jsonb)",
            [scope.workspaceId, project.id, json],
          );
          return {
            result: { project },
            beforeRevision: null,
            afterRevision: 1,
            changedSections: ["created", "source", "sequence"],
          };
        },
      )
      .then((result) =>
        checkedProjectResult(result, scope.workspaceId, request.id, 1),
      );
  }
  convert(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    const request = convertProjectSchema.parse(value);
    return this.writes
      .write(
        { scope, action: "playout.convert", key, targetId: id },
        request,
        async (client) => {
          const original = await this.read(client, scope, id, true);
          checkManagementRevision(original.revision, request.expectedRevision);
          if (original.schemaVersion !== 1)
            throw new ApiError(409, "already_exists");
          const project = proposePlayoutGuConversion(original);
          project.revision++;
          project.updatedAt = new Date().toISOString();
          for (const sequence of project.sequences) {
            sequence.revision++;
            for (const block of sequence.blocks) block.revision++;
          }
          const json = JSON.stringify(playoutProjectSchema.parse(project));
          if (Buffer.byteLength(json) > 1_800_000)
            throw new ApiError(413, "payload_too_large");
          // Keep the old document for operator inspection; source and usage content are unchanged.
          await client.query(
            "INSERT INTO v2_authoring.playout_grid_backups(workspace_id,project_id,revision,document) VALUES($1,$2,$3,$4::jsonb)",
            [
              scope.workspaceId,
              id,
              original.revision,
              JSON.stringify(original),
            ],
          );
          await client.query(
            "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb,revision=$4,updated_at=now() WHERE workspace_id=$1 AND id=$2",
            [scope.workspaceId, id, json, project.revision],
          );
          return {
            result: { project },
            beforeRevision: original.revision,
            afterRevision: project.revision,
            changedSections: ["grid.convert"],
          };
        },
      )
      .then((result) =>
        checkedProjectResult(
          result,
          scope.workspaceId,
          id,
          request.expectedRevision + 1,
        ),
      );
  }
  edit(scope: WorkspaceScope, id: string, key: string, value: unknown) {
    const request = playoutEditSchema.parse(value);
    return this.writes
      .write(
        { scope, action: "playout.edit", key, targetId: id },
        request,
        async (client) => {
          const project = await this.read(client, scope, id, true);
          checkManagementRevision(project.revision, request.expectedRevision);
          if (project.schemaVersion === 1)
            throw new ApiError(409, "playout_conversion_required");
          const beforeRevision = project.revision;
          const edit = request.edit;
          let timelineChange: PlayoutStructureChange | undefined;
          const index = project.sequences.findIndex(
            (s) => s.id === edit.sequenceId,
          );
          const sequence = project.sequences[index];
          if (!sequence) throw new ApiError(404, "not_found");
          if (
            "blockId" in edit &&
            sequence.tracks.some(
              (track) =>
                track.locked &&
                sequence.blocks.some(
                  (block) =>
                    block.id === edit.blockId && block.trackId === track.id,
                ),
            )
          )
            throw new ApiError(422, "timeline_track_locked");
          const beforeSequence = structuredClone(sequence);
          if (edit.kind === "sequence.duplicate") {
            if (project.sequences.length >= 16)
              throw new ApiError(422, "timeline_invalid");
            project.sequences.push(
              copyPlayoutSequence(sequence, edit.title, randomUUID),
            );
          } else {
            if (
              edit.kind === "blocks.duplicate" ||
              edit.kind === "blocks.delete" ||
              edit.kind === "blocks.revert"
            ) {
              let savedChange: PlayoutStructureChange | undefined;
              if (edit.kind === "blocks.revert") {
                const previous = await client.query<{
                  result: {
                    project: { id: string };
                    timelineChange?: PlayoutStructureChange;
                  };
                }>(
                  "SELECT result FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action='playout.edit' AND key=$3",
                  [scope.workspaceId, scope.actorId, edit.operationKey],
                );
                const result = previous.rows[0]?.result;
                if (
                  result?.project.id !== id ||
                  result.timelineChange?.sequenceId !== sequence.id
                )
                  throw new ApiError(409, "revision_conflict");
                savedChange = result.timelineChange;
              }
              try {
                const next =
                  edit.kind === "blocks.duplicate"
                    ? duplicatePlayoutBlocks(
                        sequence,
                        edit.blockIds,
                        randomUUID,
                      )
                    : edit.kind === "blocks.delete"
                      ? deletePlayoutBlocks(sequence, edit.blockIds)
                      : revertPlayoutStructure(
                          sequence,
                          savedChange as PlayoutStructureChange,
                        );
                timelineChange = playoutStructureChange(sequence, next);
                project.sequences[index] = next;
              } catch (error) {
                if (
                  error instanceof Error &&
                  error.message === "timeline_track_locked"
                )
                  throw new ApiError(422, "timeline_track_locked");
                throw new ApiError(422, "timeline_invalid");
              }
              await this.validate(
                client,
                scope,
                project.sequences[index]?.blocks.filter(
                  (block) =>
                    !sequence.blocks.some((old) => old.id === block.id),
                ) ?? [],
              );
            } else if (edit.kind === "track.add") {
              if (sequence.tracks.length >= 16)
                throw new ApiError(422, "timeline_invalid");
              let number = sequence.tracks.length + 1;
              while (
                sequence.tracks.some(
                  (track) => track.title === `트랙 ${number}`,
                )
              )
                number++;
              sequence.tracks.push({
                id: randomUUID(),
                title: `트랙 ${number}`,
                locked: false,
                hidden: false,
              });
            } else if (
              edit.kind === "track.lock" ||
              edit.kind === "track.visibility"
            ) {
              const track = sequence.tracks.find(
                (track) => track.id === edit.trackId,
              );
              if (!track) throw new ApiError(404, "not_found");
              if (edit.kind === "track.lock") track.locked = edit.locked;
              else track.hidden = edit.hidden;
            } else if (edit.kind === "sequence.rename")
              sequence.title = edit.title;
            else if (edit.kind === "sequence.time-plan") {
              sequence.timePlan = edit.events;
              try {
                validatePlayoutSequence(sequence);
              } catch (error) {
                if (
                  error instanceof Error &&
                  error.message === "timeline_track_locked"
                )
                  throw new ApiError(422, "timeline_track_locked");
                throw new ApiError(422, "timeline_invalid");
              }
            } else if (edit.kind === "sequence.range")
              sequence.range = edit.range;
            else if (edit.kind === "marker.upsert") {
              const markers = sequence.markers ?? [];
              if (
                !markers.some((marker) => marker.id === edit.marker.id) &&
                markers.length >= 200
              )
                throw new ApiError(422, "timeline_invalid");
              sequence.markers = [
                ...markers.filter((marker) => marker.id !== edit.marker.id),
                edit.marker,
              ].sort((a, b) => a.gu - b.gu || a.id.localeCompare(b.id));
            } else if (edit.kind === "marker.delete") {
              if (
                !sequence.markers?.some((marker) => marker.id === edit.markerId)
              )
                throw new ApiError(404, "not_found");
              sequence.markers = sequence.markers.filter(
                (marker) => marker.id !== edit.markerId,
              );
            } else if (edit.kind === "block.step-boundaries") {
              const next = structuredClone(sequence);
              const block = next.blocks.find(
                (block) => block.id === edit.blockId,
              );
              if (!block) throw new ApiError(404, "not_found");
              checkManagementRevision(block.revision, block.revision);
              block.stepBoundariesGu = edit.stepBoundariesGu;
              block.revision++;
              try {
                validatePlayoutSequence(next);
              } catch (error) {
                if (
                  error instanceof Error &&
                  error.message === "timeline_track_locked"
                )
                  throw new ApiError(422, "timeline_track_locked");
                throw new ApiError(422, "timeline_invalid");
              }
              timelineChange = playoutStructureChange(sequence, next);
              project.sequences[index] = next;
            } else if (edit.kind === "block.transitions") {
              const block = sequence.blocks.find(
                (block) => block.id === edit.blockId,
              );
              if (!block) throw new ApiError(404, "not_found");
              checkManagementRevision(block.revision, block.revision);
              block.transitions = edit.transitions;
              await this.validate(client, scope, [block]);
              block.revision++;
            } else if (
              edit.kind === "block.place" ||
              edit.kind === "blocks.place" ||
              edit.kind === "block.swap"
            ) {
              try {
                const placed =
                  edit.kind === "block.place"
                    ? placePlayoutBlock(sequence, edit)
                    : edit.kind === "blocks.place"
                      ? placePlayoutBlocks(
                          sequence,
                          edit.placements,
                          edit.cutAdjacent,
                        )
                      : swapPlayoutBlocks(
                          sequence,
                          edit.blockId,
                          edit.otherBlockId,
                        );
                if (edit.kind === "blocks.place" && edit.cutAdjacent)
                  timelineChange = playoutStructureChange(sequence, placed);
                project.sequences[index] = placed;
              } catch (error) {
                if (
                  error instanceof Error &&
                  error.message === "timeline_track_locked"
                )
                  throw new ApiError(422, "timeline_track_locked");
                throw new ApiError(422, "timeline_invalid");
              }
            } else {
              const block =
                edit.kind === "waiting.text" ||
                edit.kind === "waiting.input" ||
                edit.kind === "waiting.motion-step" ||
                edit.kind === "waiting.html"
                  ? sequence.waiting?.find(
                      (entry) => entry.id === edit.waitingId,
                    )
                  : sequence.blocks.find((entry) => entry.id === edit.blockId);
              if (!block) throw new ApiError(404, "not_found");
              if (edit.kind === "block.html" || edit.kind === "waiting.html") {
                if (!isCuesheetHtml(block.usage))
                  throw new ApiError(422, "usage_invalid");
                checkManagementRevision(
                  block.usage.revision,
                  block.usage.revision,
                );
                checkManagementRevision(block.revision, block.revision);
                block.usage.htmlInputs = edit.htmlInputs;
                block.usage.htmlStep = edit.htmlStep;
                block.usage.revision++;
                block.revision++;
              } else if (
                edit.kind === "block.motion-step" ||
                edit.kind === "waiting.motion-step"
              ) {
                if (isCuesheetHtml(block.usage))
                  throw new ApiError(422, "usage_invalid");
                checkManagementRevision(
                  block.usage.revision,
                  block.usage.revision,
                );
                checkManagementRevision(block.revision, block.revision);
                if (edit.motionStep === null) delete block.usage.motionStep;
                else block.usage.motionStep = edit.motionStep;
                block.usage.revision++;
                block.revision++;
              } else {
                if (isCuesheetHtml(block.usage))
                  throw new ApiError(422, "usage_invalid");
                const values = new Map(Object.entries(block.usage.data.values));
                if (edit.value === undefined) values.delete(edit.fieldId);
                else values.set(edit.fieldId, edit.value);
                block.usage.data.values = Object.fromEntries(values);
                for (const value of [
                  block.usage.data.revision,
                  block.usage.revision,
                  block.revision,
                ])
                  checkManagementRevision(value, value);
                block.usage.data.revision++;
                block.usage.revision++;
                block.revision++;
              }
              await this.validate(client, scope, [block]);
            }
            const updated = project.sequences[index];
            if (updated) {
              try {
                assertPlayoutTracksEditable(beforeSequence, updated);
              } catch {
                throw new ApiError(422, "timeline_track_locked");
              }
              checkManagementRevision(updated.revision, updated.revision);
              updated.revision++;
            }
          }
          project.revision++;
          project.updatedAt = new Date().toISOString();
          const stored = playoutProjectSchema.parse(project);
          const json = JSON.stringify(stored);
          if (Buffer.byteLength(json) > 1_800_000)
            throw new ApiError(413, "payload_too_large");
          await client.query(
            "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb, revision=$4, updated_at=now() WHERE workspace_id=$1 AND id=$2",
            [scope.workspaceId, id, json, stored.revision],
          );
          return {
            result: {
              project: stored,
              ...(timelineChange ? { timelineChange } : {}),
            },
            beforeRevision,
            afterRevision: stored.revision,
            changedSections: editAuditSections(edit, beforeSequence),
          };
        },
      )
      .then((result) =>
        checkedProjectResult(
          result,
          scope.workspaceId,
          id,
          request.expectedRevision + 1,
        ),
      );
  }
}

export function registerPlayoutRoutes(app: FastifyInstance, pool: Pool) {
  const store = new PlayoutProjectStore(pool),
    base = "/api/v2/workspaces/:workspaceId/playout-projects";
  const params = z.object({
    workspaceId: resourceId,
    projectId: resourceId.optional(),
  });
  const target = (raw: unknown, actorId: string) => {
    const p = params.parse(raw);
    return {
      scope: { workspaceId: p.workspaceId, actorId },
      id: p.projectId ?? "",
    };
  };
  app.get(base, (r, reply) =>
    withHttpAbort(reply, (signal) =>
      store.list(target(r.params, r.actorId).scope, r.query, signal),
    ),
  );
  app.get(`${base}/:projectId`, (r) => {
    const t = target(r.params, r.actorId);
    return store.get(t.scope, t.id);
  });
  app.get(`${base}/:projectId/history`, (r) => {
    const t = target(r.params, r.actorId);
    return store.history(t.scope, t.id);
  });
  app.post(base, async (r, reply) =>
    reply
      .code(201)
      .send(
        await store.create(
          target(r.params, r.actorId).scope,
          operationKey.parse(r.headers["idempotency-key"]),
          r.body,
        ),
      ),
  );
  app.post(`${base}/:projectId/grid-conversion`, (r) => {
    const t = target(r.params, r.actorId);
    return store.convert(
      t.scope,
      t.id,
      operationKey.parse(r.headers["idempotency-key"]),
      r.body,
    );
  });
  app.post(`${base}/:projectId/commands`, (r) => {
    const t = target(r.params, r.actorId);
    return store.edit(
      t.scope,
      t.id,
      operationKey.parse(r.headers["idempotency-key"]),
      r.body,
    );
  });
  return store;
}
