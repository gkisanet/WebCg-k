import { createHash } from "node:crypto";
import {
  type CuesheetItem,
  canonicalJson,
  isCuesheetHtml,
  isCuesheetOutput,
  isCuesheetSection,
  type SectionWorkflow,
  type WorkflowActor,
  workflowStages,
  workflowUpdateRequestSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import {
  checkedWorkflowCatalog,
  checkedWorkflowReceipt,
  checkedWorkflowSection,
  packWorkflowReceipt,
  workflowReceipt,
} from "./cue-workflow-integrity";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { checkedCueRecord } from "./production-integrity";
import { assertResourceActive } from "./resource-lifecycle-state";
import { authorize, type WorkspaceScope } from "./workspaces";

export function sections(items: CuesheetItem[]) {
  const result = new Map<string, CuesheetItem[]>();
  let current: CuesheetItem[] | undefined;
  for (const item of items) {
    if (isCuesheetSection(item)) {
      current = [];
      result.set(item.id, current);
    }
    current?.push(item);
  }
  return result;
}
export const digest = (v: unknown) =>
  createHash("sha256").update(canonicalJson(v)).digest("hex");
export function content(items: CuesheetItem[]) {
  return items.map((i) =>
    isCuesheetSection(i)
      ? { id: i.id, title: i.title }
      : isCuesheetHtml(i)
        ? {
            id: i.id,
            title: i.title,
            parentId: i.parentId,
            ref: i.ref,
            htmlInputs: i.htmlInputs,
            htmlStep: i.htmlStep,
          }
        : {
            id: i.id,
            title: i.title,
            parentId: i.parentId,
            definitionRef: i.instance.definitionRef,
            variantId: i.instance.variantId,
            overrides: i.instance.overrides,
            ...(Object.keys(i.instance.editorOverrides ?? {}).length
              ? { editorOverrides: i.instance.editorOverrides }
              : {}),
            values: i.data.values,
          },
  );
}
export function fingerprints(children: CuesheetItem[], requestRevision = 0) {
  const result = {
    request: digest(children[0]?.title),
    graphics: digest(
      children
        .filter(isCuesheetOutput)
        .map((i) =>
          isCuesheetHtml(i)
            ? [i.id, "html", i.ref, i.htmlStep]
            : [i.id, i.instance.definitionRef, i.instance.variantId],
        ),
    ),
    data: digest(
      children
        .filter(isCuesheetOutput)
        .map((i) =>
          isCuesheetHtml(i)
            ? [i.id, "html", i.ref, i.htmlInputs]
            : [i.id, i.instance.definitionRef, i.data.values],
        ),
    ),
    finish: digest(content(children)),
    review: digest(content(children)),
  };
  if (requestRevision)
    for (const stage of workflowStages)
      result[stage] = digest([result[stage], requestRevision]);
  return result;
}
export function sectionFingerprint(
  children: CuesheetItem[],
  requestRevision = 0,
) {
  return requestRevision
    ? digest([content(children), requestRevision])
    : digest(content(children));
}
export function invalidateSubmission(section: SectionWorkflow) {
  if (section.handoff?.submission?.valid) {
    section.handoff.submission.valid = false;
    section.handoff.revision++;
  }
}
function empty(sectionId: string): SectionWorkflow {
  return {
    sectionId,
    createdBy: null,
    dataEditedBy: null,
    graphicEditedBy: null,
    steps: {},
    fingerprint: "",
    fingerprints: {
      request: "",
      graphics: "",
      data: "",
      finish: "",
      review: "",
    },
  };
}
export async function readItems(
  client: PoolClient,
  workspace: string,
  cue: string,
  lock: boolean,
) {
  const head = (
    await client.query<{ document: unknown; revision: number }>(
      `SELECT document,revision::float8 AS revision FROM v2_authoring.cuesheets WHERE workspace_id=$1 AND id=$2 ${lock ? "FOR UPDATE" : "FOR SHARE"}`,
      [workspace, cue],
    )
  ).rows[0];
  if (!head) throw new ApiError(404, "not_found");
  await assertResourceActive(client, workspace, "cuesheet", cue);
  const rows = await client.query<{
    id: string;
    document: CuesheetItem;
  }>(
    "SELECT id,document FROM v2_authoring.cuesheet_items WHERE workspace_id=$1 AND cuesheet_id=$2 ORDER BY position",
    [workspace, cue],
  );
  const record = {
    cuesheet: head.document,
    items: rows.rows.map((row) => row.document),
  };
  checkedCueRecord(record, workspace, cue, head.revision);
  if (rows.rows.some((row) => row.document.id !== row.id))
    throw Error("workflow_item_integrity");
  return record.items;
}
export async function catalog(
  client: PoolClient,
  workspace: string,
  cue: string,
  items: CuesheetItem[],
) {
  const stored = await client.query<{
    section_id: string;
    document: SectionWorkflow;
  }>(
    "SELECT section_id,document FROM v2_authoring.cuesheet_workflows WHERE workspace_id=$1 AND cuesheet_id=$2",
    [workspace, cue],
  );
  const map = new Map(
    stored.rows.map((r) => [
      r.section_id,
      checkedWorkflowSection(r.document, workspace, cue, r.section_id),
    ]),
  );
  const head = await client.query<{ revision: string }>(
    "SELECT revision FROM v2_authoring.cuesheets WHERE workspace_id=$1 AND id=$2",
    [workspace, cue],
  );
  return {
    cuesheetRevision: Number(head.rows[0]?.revision),
    sections: [...sections(items)].map(([id, children]) => ({
      ...(map.get(id) ?? empty(id)),
      fingerprint: sectionFingerprint(
        children,
        map.get(id)?.handoff?.requestRevision,
      ),
      fingerprints: fingerprints(
        children,
        map.get(id)?.handoff?.requestRevision,
      ),
    })),
  };
}
/** Called in the cue save transaction: authors are verified server actors, never supplied by the client. */
export async function trackSectionChanges(
  client: PoolClient,
  scope: WorkspaceScope,
  cue: string,
  before: CuesheetItem[],
  after: CuesheetItem[],
) {
  const old = sections(before),
    next = sections(after);
  const actor: WorkflowActor = {
    id: scope.actorId,
    label: scope.actorLabel ?? scope.actorId,
    at: new Date().toISOString(),
  };
  for (const [id, items] of next) {
    const previous = old.get(id);
    const stored = await client.query<{
      section_id: string;
      document: SectionWorkflow;
    }>(
      "SELECT section_id,document FROM v2_authoring.cuesheet_workflows WHERE workspace_id=$1 AND cuesheet_id=$2 AND section_id=$3",
      [scope.workspaceId, cue, id],
    );
    const doc = stored.rows[0]
      ? checkedWorkflowSection(
          stored.rows[0].document,
          scope.workspaceId,
          cue,
          id,
        )
      : empty(id);
    if (!previous) doc.createdBy = actor;
    if (previous) {
      const oldPrint = fingerprints(previous, doc.handoff?.requestRevision),
        nextPrint = fingerprints(items, doc.handoff?.requestRevision);
      if (digest(content(previous)) !== digest(content(items)))
        invalidateSubmission(doc);
      for (const stage of workflowStages) {
        const step = doc.steps[stage];
        if (step?.state === "done" && oldPrint[stage] !== nextPrint[stage])
          doc.steps[stage] = {
            ...step,
            revision: step.revision + 1,
            fingerprint: "",
          };
      }
    }
    const data = (rows: CuesheetItem[]) =>
      rows
        .filter(isCuesheetOutput)
        .filter((i) =>
          isCuesheetHtml(i)
            ? Object.keys(i.htmlInputs).length > 0
            : Object.keys(i.data.values).length > 0,
        )
        .map((i) =>
          isCuesheetHtml(i)
            ? [i.id, "html", i.htmlInputs, i.htmlStep]
            : [i.id, i.data.values],
        );
    const graphic = (rows: CuesheetItem[]) =>
      rows
        .filter(isCuesheetOutput)
        .map((i) =>
          isCuesheetHtml(i)
            ? [i.id, "html", i.ref, i.htmlStep]
            : [
                i.id,
                i.instance.definitionRef,
                i.instance.variantId,
                i.instance.overrides,
                ...(Object.keys(i.instance.editorOverrides ?? {}).length
                  ? [i.instance.editorOverrides]
                  : []),
              ],
        );
    if (digest(data(previous ?? [])) !== digest(data(items)))
      doc.dataEditedBy = actor;
    if (digest(graphic(previous ?? [])) !== digest(graphic(items)))
      doc.graphicEditedBy = actor;
    await client.query(
      "INSERT INTO v2_authoring.cuesheet_workflows VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT (workspace_id,cuesheet_id,section_id) DO UPDATE SET document=EXCLUDED.document",
      [scope.workspaceId, cue, id, JSON.stringify(doc)],
    );
  }
  await client.query(
    "DELETE FROM v2_authoring.cuesheet_workflows WHERE workspace_id=$1 AND cuesheet_id=$2 AND NOT (section_id=ANY($3::text[]))",
    [scope.workspaceId, cue, [...next.keys()]],
  );
}
export function registerCuesheetWorkflow(app: FastifyInstance, pool: Pool) {
  const base = "/api/v2/workspaces/:workspaceId/cuesheets/:cuesheetId/workflow";
  const params = z.object({ workspaceId: resourceId, cuesheetId: resourceId });
  app.get(base, (request) => {
    const { workspaceId, cuesheetId } = params.parse(request.params);
    return transaction(pool, async (client) => {
      await authorize(client, { workspaceId, actorId: request.actorId }, [
        "draft.read",
      ]);
      return catalog(
        client,
        workspaceId,
        cuesheetId,
        await readItems(client, workspaceId, cuesheetId, false),
      );
    });
  });
  app.put(`${base}/:sectionId/:stage`, (request) => {
    const { workspaceId, cuesheetId, sectionId, stage } = params
      .extend({ sectionId: resourceId, stage: z.enum(workflowStages) })
      .parse(request.params);
    const body = workflowUpdateRequestSchema.parse(request.body);
    const key = operationKey.parse(request.headers["idempotency-key"]);
    const hash = digest({ cuesheetId, sectionId, stage, body });
    return transaction(pool, async (client) => {
      await authorize(client, { workspaceId, actorId: request.actorId }, [
        "draft.read",
        "cuesheet.edit",
      ]);
      const scope = { workspaceId, actorId: request.actorId };
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [
          JSON.stringify([
            workspaceId,
            request.actorId,
            "cuesheet.workflow",
            key,
          ]),
        ],
      );
      const prior = await workflowReceipt(
        client,
        scope,
        "cuesheet.workflow",
        key,
      );
      if (prior) {
        if (prior.request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        return checkedWorkflowReceipt(prior, scope, "cuesheet.workflow", {
          cueId: cuesheetId,
          sectionId,
          step: stage,
          revision: body.expectedRevision + 1,
        });
      }
      const items = await readItems(client, workspaceId, cuesheetId, true);
      const result = await catalog(client, workspaceId, cuesheetId, items);
      const section = result.sections.find((s) => s.sectionId === sectionId);
      if (!section) throw new ApiError(404, "not_found");
      if (
        (section.steps[stage]?.revision ?? 0) !== body.expectedRevision ||
        section.fingerprint !== body.fingerprint
      )
        throw new ApiError(409, "revision_conflict");
      if (
        body.state === "done" &&
        stage !== "request" &&
        !(sections(items).get(sectionId) ?? []).some(isCuesheetOutput)
      )
        throw new ApiError(422, "workflow_empty");
      if (body.state === "done" && (stage === "finish" || stage === "review")) {
        const required =
          stage === "finish"
            ? (["graphics", "data"] as const)
            : (["graphics", "data", "finish"] as const);
        if (
          required.some(
            (s) =>
              section.steps[s]?.state !== "done" ||
              section.steps[s]?.fingerprint !== section.fingerprints[s],
          )
        )
          throw new ApiError(409, "workflow_not_ready");
      }
      if (section.handoff && stage === "review" && body.state === "done")
        throw new ApiError(409, "workflow_not_ready");
      if (
        section.handoff &&
        stage === "request" &&
        body.state === "done" &&
        !section.handoff.body.trim()
      )
        throw new ApiError(422, "workflow_empty");
      if (body.state !== "done") invalidateSubmission(section);
      section.steps[stage] = {
        revision: body.expectedRevision + 1,
        state: body.state,
        fingerprint: section.fingerprints[stage],
        actor: {
          id: request.actorId,
          label: request.actorLabel,
          at: new Date().toISOString(),
        },
      };
      // Explicit reopening invalidates later approvals even when the content is unchanged.
      if (body.state !== "done")
        for (const later of ["finish", "review"] as const) {
          const previous = section.steps[later];
          if (
            workflowStages.indexOf(later) > workflowStages.indexOf(stage) &&
            previous
          )
            section.steps[later] = {
              ...previous,
              revision: previous.revision + 1,
              fingerprint: "",
            };
        }
      checkedWorkflowCatalog(result, workspaceId, cuesheetId);
      await client.query(
        "INSERT INTO v2_authoring.cuesheet_workflows VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT (workspace_id,cuesheet_id,section_id) DO UPDATE SET document=EXCLUDED.document",
        [workspaceId, cuesheetId, sectionId, JSON.stringify(section)],
      );
      await client.query(
        "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES ($1,$2,'cuesheet.workflow',$3,$4,$5::jsonb)",
        [
          workspaceId,
          request.actorId,
          key,
          hash,
          JSON.stringify(
            packWorkflowReceipt(
              scope,
              "cuesheet.workflow",
              cuesheetId,
              sectionId,
              stage,
              body.expectedRevision + 1,
              result,
            ),
          ),
        ],
      );
      await client.query(
        "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES ($1,$2,'cuesheet.workflow',$3,$4,$5,$6,$7)",
        [
          workspaceId,
          request.actorId,
          key,
          cuesheetId,
          body.expectedRevision,
          body.expectedRevision + 1,
          [`sections.${sectionId}.workflow.${stage}`],
        ],
      );
      return result;
    });
  });
}
