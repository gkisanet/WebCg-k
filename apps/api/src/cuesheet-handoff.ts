import {
  handoffCommandSchema,
  isCuesheetOutput,
  type SectionHandoff,
  type WorkflowActor,
  workflowStages,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import {
  checkedWorkflowCatalog,
  checkedWorkflowReceipt,
  packWorkflowReceipt,
  workflowReceipt,
} from "./cue-workflow-integrity";
import {
  catalog,
  digest,
  fingerprints,
  readItems,
  sectionFingerprint,
  sections,
} from "./cuesheet-workflow";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { deliverHandoff, requireDesigner } from "./handoff-notifications";
import { findAccessibleAsset } from "./resource-access";
import { authorize } from "./workspaces";

function empty(): SectionHandoff {
  return {
    revision: 0,
    requestRevision: 0,
    body: "",
    attachments: [],
    assignee: null,
    updatedBy: null,
    submission: null,
    review: null,
  };
}
export function registerCuesheetHandoff(app: FastifyInstance, pool: Pool) {
  const base = "/api/v2/workspaces/:workspaceId/cuesheets/:cuesheetId/workflow";
  const params = z.object({ workspaceId: resourceId, cuesheetId: resourceId });
  app.put(`${base}/:sectionId/handoff`, (request) => {
    const { workspaceId, cuesheetId, sectionId } = params
      .extend({ sectionId: resourceId })
      .parse(request.params);
    const scope = {
      workspaceId,
      actorId: request.actorId,
      actorLabel: request.actorLabel,
    };
    const body = handoffCommandSchema.parse(request.body);
    const key = operationKey.parse(request.headers["idempotency-key"]);
    const hash = digest({ cuesheetId, sectionId, body });
    return transaction(pool, async (client) => {
      await authorize(client, scope, ["draft.read", "cuesheet.edit"]);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [
          JSON.stringify([
            workspaceId,
            request.actorId,
            "cuesheet.handoff",
            key,
          ]),
        ],
      );
      const prior = await workflowReceipt(
        client,
        scope,
        "cuesheet.handoff",
        key,
      );
      if (prior) {
        if (prior.request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        return checkedWorkflowReceipt(prior, scope, "cuesheet.handoff", {
          cueId: cuesheetId,
          sectionId,
          step: body.action,
          revision: body.expectedRevision + 1,
        });
      }
      const items = await readItems(client, workspaceId, cuesheetId, true);
      const result = await catalog(client, workspaceId, cuesheetId, items);
      const section = result.sections.find((s) => s.sectionId === sectionId);
      if (!section) throw new ApiError(404, "not_found");
      const work = section.handoff ?? empty();
      if (
        work.revision !== body.expectedRevision ||
        section.fingerprint !== body.fingerprint
      )
        throw new ApiError(409, "revision_conflict");
      const actor: WorkflowActor = {
        id: request.actorId,
        label: request.actorLabel,
        at: new Date().toISOString(),
      };
      const children = sections(items).get(sectionId) ?? [];
      if (body.action === "request") {
        const attachments: SectionHandoff["attachments"] = [];
        if (body.attachments.length)
          await authorize(client, scope, ["asset.use"]);
        for (const ref of body.attachments) {
          const asset = await findAccessibleAsset(
            client,
            scope,
            ref.id,
            ref.revision,
            "workspace",
          );
          if (asset?.kind !== "image")
            throw new ApiError(422, "asset_unavailable");
          attachments.push({ ...ref, name: asset.name });
        }
        work.body = body.body;
        work.attachments = attachments;
        work.requestRevision++;
        if (work.submission) work.submission.valid = false;
        for (const stage of workflowStages) {
          const step = section.steps[stage];
          if (step)
            section.steps[stage] = {
              ...step,
              revision: step.revision + 1,
              fingerprint: "",
            };
        }
        work.delivery = {
          audience: "designers",
          recipientCount: await deliverHandoff(
            client,
            workspaceId,
            cuesheetId,
            sectionId,
            work.requestRevision,
          ),
        };
      } else if (body.action === "claim") {
        await requireDesigner(client, scope);
        if (!work.body.trim()) throw new ApiError(422, "workflow_empty");
        work.assignee = { id: actor.id, label: actor.label };
      } else {
        if (work.attachments.length)
          await authorize(client, scope, ["asset.use"]);
        for (const ref of work.attachments) {
          const asset = await findAccessibleAsset(
            client,
            scope,
            ref.id,
            ref.revision,
            "workspace",
          );
          if (asset?.kind !== "image")
            throw new ApiError(422, "asset_unavailable");
        }
        if (!work.body.trim()) throw new ApiError(422, "workflow_empty");
        if (!children.some(isCuesheetOutput))
          throw new ApiError(422, "workflow_empty");
        for (const stage of ["request", "graphics", "data", "finish"] as const)
          if (
            section.steps[stage]?.state !== "done" ||
            section.steps[stage]?.fingerprint !== section.fingerprints[stage]
          )
            throw new ApiError(409, "workflow_not_ready");
        if (body.action === "submit") {
          work.submission = {
            revision: work.revision + 1,
            actor,
            fingerprint: section.fingerprint,
            valid: true,
            requestRevision: work.requestRevision,
            body: work.body,
            attachments: structuredClone(work.attachments),
            items: structuredClone(children),
          };
          work.review = null;
          section.steps.review = {
            revision: (section.steps.review?.revision ?? 0) + 1,
            state: "waiting",
            actor,
            fingerprint: "",
          };
        } else {
          if (
            !work.submission?.valid ||
            work.submission.revision !== body.submissionRevision ||
            work.submission.fingerprint !== section.fingerprint
          )
            throw new ApiError(409, "revision_conflict");
          if (body.decision === "changes" && !body.comment.trim())
            throw new ApiError(400, "invalid_request");
          if (body.decision === "changes") work.submission.valid = false;
          work.review = {
            submissionRevision: body.submissionRevision,
            decision: body.decision,
            comment: body.comment,
            actor,
          };
          section.steps.review = {
            revision: (section.steps.review?.revision ?? 0) + 1,
            state: body.decision === "approved" ? "done" : "working",
            actor,
            fingerprint:
              body.decision === "approved" ? section.fingerprints.review : "",
          };
        }
      }
      work.revision++;
      work.updatedBy = actor;
      section.handoff = work;
      section.fingerprint = sectionFingerprint(children, work.requestRevision);
      section.fingerprints = fingerprints(children, work.requestRevision);
      checkedWorkflowCatalog(result, workspaceId, cuesheetId);
      await client.query(
        "INSERT INTO v2_authoring.cuesheet_workflows VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT (workspace_id,cuesheet_id,section_id) DO UPDATE SET document=EXCLUDED.document",
        [workspaceId, cuesheetId, sectionId, JSON.stringify(section)],
      );
      await client.query(
        "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES ($1,$2,'cuesheet.handoff',$3,$4,$5::jsonb)",
        [
          workspaceId,
          request.actorId,
          key,
          hash,
          JSON.stringify(
            packWorkflowReceipt(
              scope,
              "cuesheet.handoff",
              cuesheetId,
              sectionId,
              body.action,
              work.revision,
              result,
            ),
          ),
        ],
      );
      await client.query(
        "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES ($1,$2,'cuesheet.handoff',$3,$4,$5,$6,$7)",
        [
          workspaceId,
          request.actorId,
          key,
          cuesheetId,
          body.expectedRevision,
          work.revision,
          [`sections.${sectionId}.handoff.${body.action}`],
        ],
      );
      return result;
    });
  });
}
