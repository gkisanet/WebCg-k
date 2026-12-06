import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  canonicalJson,
  htmlDocumentSchema,
  htmlValidationResultSchema,
  playoutProjectSchema,
  playoutTimePlanSchema,
} from "@webcg/contracts";
import { z } from "zod";
import type { WebCgApi } from "./api-client";
import { getRun, saveRecipe, startRun } from "./automation";
import { resourceId } from "./config";
import { McpFailure } from "./errors";
import { saveHtmlDraft } from "./html-drafts";
import { gridContext, listGrids } from "./tools";

const text = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\r\n\t]+$/);
export const threeStepInput = z.strictObject({
  workspaceId: resourceId,
  workflowId: z.string().uuid(),
  gridName: z.string().trim().min(1).max(160),
  areaName: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(80).default("3단계 방송 그래픽 예시"),
  steps: z.tuple([text, text, text]),
  stepSeconds: z.number().min(1).max(10).default(1.5),
});
export type ThreeStepInput = z.infer<typeof threeStepInput>;

export function threeStepPlan(blockId: string, seconds: number) {
  return playoutTimePlanSchema.parse(
    Array.from({ length: 3 }, (_, cycle) =>
      (["take", "next", "next", "out"] as const).map((action, index) => ({
        id: `cycle-${cycle + 1}-${index}`,
        blockId,
        action,
        delayMs: index === 0 ? 0 : Math.round(seconds * 1000),
      })),
    ).flat(),
  );
}

/** All supplied text uses data-field bindings, never HTML or executable code. */
export function threeStepDocument(
  layout: z.infer<typeof htmlDocumentSchema>["layout"],
  input: ThreeStepInput,
) {
  return htmlDocumentSchema.parse({
    revision: `${input.workflowId}-document`,
    layout,
    html: `<main class="card"><header><b>WEBCG · ON AIR</b><span data-field="title"></span></header>${input.steps.map((_, index) => `<section data-step="step-${index + 1}"><strong class="number">0${index + 1}</strong><p data-field="text${index + 1}"></p><small>STEP ${index + 1} / 3</small></section>`).join("")}</main>`,
    css: `*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;background:transparent}.card{height:100%;width:100%;overflow:hidden;background:#0b0f17;color:#f8fafc;border-left:6px solid #c8102e;border-radius:2px;font-family:inherit;font-variant-numeric:tabular-nums;display:flex;flex-direction:column}header{display:flex;align-items:center;gap:2.5cqw;min-height:24%;padding:1.4cqh 3cqw;background:#141b29;border-bottom:1px solid rgba(255,255,255,.12);font-size:clamp(10px,1.7cqw,24px)}header b{padding:.25cqh .8cqw;background:#c8102e;color:#fff;font-size:clamp(9px,1.3cqw,18px);letter-spacing:.08em}header span{overflow-wrap:anywhere;font-weight:700}section{flex:1;min-height:0;display:flex;align-items:center;gap:3cqw;padding:1.8cqh 3cqw;background:#f4f1ea;color:#111827;animation:step-in .28s cubic-bezier(.16,1,.3,1) both}.number{font-size:clamp(20px,7.5cqw,96px);line-height:1;color:#c8102e;font-weight:800}p{flex:1;min-width:0;margin:0;font-size:clamp(12px,2.8cqw,44px);font-weight:700;line-height:1.28;overflow-wrap:anywhere}small{align-self:flex-end;white-space:nowrap;font-size:clamp(9px,1.2cqw,16px);font-weight:700;color:#475569;letter-spacing:.06em}@keyframes step-in{from{opacity:0;clip-path:inset(0 100% 0 0)}to{opacity:1;clip-path:inset(0 0% 0 0)}}`,
    js: `export default ({targets})=>({out:async()=>{await Promise.all(targets.map(({root})=>root.querySelector('.card').animate([{opacity:1,clipPath:'inset(0 0% 0 0)'},{opacity:0,clipPath:'inset(0 0 0 100%)'}],{duration:220,fill:'forwards'}).finished))}});`,
    fields: ["title", "text1", "text2", "text3"].map((key) => ({
      id: key,
      key,
      label: key,
      type: "text",
    })),
    values: {
      title: input.title,
      text1: input.steps[0],
      text2: input.steps[1],
      text3: input.steps[2],
    },
    steps: input.steps.map((_, index) => ({
      id: `step-${index + 1}`,
      label: `${index + 1}단계`,
    })),
  });
}

/** Exhaust exact-name lookup: duplicate names never select an arbitrary resource. */
export async function namedGridArea(
  api: WebCgApi,
  input: Pick<ThreeStepInput, "workspaceId" | "gridName" | "areaName">,
  signal: AbortSignal,
) {
  const matches: { id: string; revision: number }[] = [];
  const cursors = new Set<string>();
  let after: string | undefined;
  for (let page = 0; ; page++) {
    if (page >= 100) throw new McpFailure("grid_search_limit");
    const result = await listGrids(
      api,
      { workspaceId: input.workspaceId, limit: 50, after },
      signal,
    );
    matches.push(...result.items.filter((g) => g.title === input.gridName));
    if (matches.length > 1) throw new McpFailure("grid_name_ambiguous");
    if (!result.nextCursor) break;
    if (cursors.has(result.nextCursor))
      throw new McpFailure("invalid_response");
    cursors.add(result.nextCursor);
    after = result.nextCursor;
  }
  const match = matches[0];
  if (!match) throw new McpFailure("grid_name_not_found");
  const grid = await gridContext(
    api,
    {
      workspaceId: input.workspaceId,
      gridId: match.id,
      expectedRevision: match.revision,
      mode: "combined",
    },
    signal,
  );
  const areas = grid.cells.filter(
    (c) => c.name === input.areaName && c.kind === "area",
  );
  const area = areas[0];
  if (areas.length !== 1 || !area)
    throw new McpFailure(
      areas.length ? "area_name_ambiguous" : "area_name_not_found",
    );
  return gridContext(
    api,
    {
      workspaceId: input.workspaceId,
      gridId: match.id,
      expectedRevision: match.revision,
      mode: "combined",
      selectedIds: [area.id],
    },
    signal,
  );
}

export async function prepareThreeStep(
  api: WebCgApi,
  input: ThreeStepInput,
  signal: AbortSignal,
) {
  const { workspaceId } = input;
  const id = (suffix: string) => `${input.workflowId}-${suffix}`;
  const grid = await namedGridArea(api, input, signal);
  const document = threeStepDocument(grid.layout, input);
  await saveHtmlDraft(
    api,
    {
      workspaceId,
      id: id("html"),
      action: "create",
      operationKey: id("html"),
      scope: "workspace",
      sourceGridRevision: grid.revision,
      title: input.title,
      description: `3단계 리허설 ${createHash("sha256").update(canonicalJson(input)).digest("hex")}`,
      programId: null,
      document,
    },
    signal,
  );
  let validation: z.infer<typeof htmlValidationResultSchema>;
  const deadline = Date.now() + 45000;
  do {
    validation = htmlValidationResultSchema.parse(
      await api.validateHtml(
        workspaceId,
        id("html"),
        { requestId: id("validation"), expectedRevision: 1, programId: null },
        signal,
      ),
    );
    if (validation.status !== "pending") break;
    await delay(250, undefined, { signal });
  } while (Date.now() < deadline);
  if (validation.status !== "passed")
    throw new McpFailure(
      validation.status === "pending"
        ? "html_validation_pending"
        : "html_validation_failed",
    );
  await api.prepareDemo(
    workspaceId,
    "publish",
    id("html"),
    id("publish"),
    { expectedRevision: 1, programId: null, validationId: validation.id },
    signal,
  );
  await saveRecipe(
    api,
    {
      workspaceId,
      id: id("recipe"),
      operationKey: id("recipe"),
      expectedRevision: 0,
      value: {
        title: input.title,
        publication: { id: id("html"), revision: 1 },
        htmlStep: "step-1",
        bindings: document.fields.map((f) => ({ input: f.key, fieldId: f.id })),
        outlet: "1TV",
        layout: { unit: "gu", gapGu: 1, paddingGu: 1, blockGu: 2 },
      },
    },
    signal,
  );
  let run = await startRun(
    api,
    {
      workspaceId,
      id: id("run"),
      recipe: { id: id("recipe"), revision: 1 },
      title: input.title,
      inputs: document.values,
      target: {
        kind: "new-round",
        roundId: id("round"),
        cuesheetId: id("cue"),
        projectId: id("project"),
        title: input.title,
        airDate: null,
        programId: null,
      },
    },
    signal,
  );
  for (let attempt = 0; run.status === "pending" && attempt < 12; attempt++)
    run = await getRun(api, { workspaceId, id: run.id }, signal, true);
  if (run.status !== "prepared")
    throw new McpFailure("automation_not_prepared");
  let project = playoutProjectSchema.parse(
    (
      (await api.get(
        workspaceId,
        ["playout-projects", run.projectId],
        {},
        signal,
      )) as { project: unknown }
    ).project,
  );
  const sequence = project.sequences[0];
  const block = sequence?.blocks.find((b) => b.sourceItemId === run.itemId);
  if (!sequence || !block || block.steps.length !== 3)
    throw new McpFailure("timeline_invalid");
  const events = threeStepPlan(block.id, input.stepSeconds);
  project = playoutProjectSchema.parse(
    (
      (await api.prepareDemo(
        workspaceId,
        "time-plan",
        project.id,
        id("plan"),
        {
          expectedRevision: project.revision,
          edit: { kind: "sequence.time-plan", sequenceId: sequence.id, events },
        },
        signal,
      )) as { project: unknown }
    ).project,
  );
  return {
    gridId: grid.gridId,
    areaId: grid.selectedIds[0],
    htmlId: id("html"),
    cuesheetId: run.cuesheetId,
    projectId: project.id,
    runId: run.id,
    sequenceId: sequence.id,
    blockId: block.id,
    revision: project.revision,
    events,
  };
}
