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
    html: `<main class="card"><header><b>WEBCG · 웹 리허설</b><span data-field="title"></span></header>${input.steps.map((_, index) => `<section data-step="step-${index + 1}"><strong class="number">0${index + 1}</strong><p data-field="text${index + 1}"></p><small>STEP ${index + 1} / 3</small></section>`).join("")}</main>`,
    css: `*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;background:transparent}.card{height:100%;width:100%;overflow:hidden;background:linear-gradient(120deg,#112239,#183d59);color:#fff;border-left:1cqw solid #58e0c5;font-family:inherit;padding:2cqh 3cqw;display:flex;flex-direction:column}header{display:flex;align-items:center;gap:3cqw;min-height:18%;font-size:clamp(10px,2cqw,30px)}header b{color:#58e0c5}header span{overflow-wrap:anywhere}section{flex:1;min-height:0;display:flex;align-items:center;gap:3cqw;animation:step-in .28s ease-out both}.number{font-size:clamp(20px,9cqw,130px);line-height:1;color:#58e0c5}p{flex:1;min-width:0;margin:0;font-size:clamp(12px,3.2cqw,50px);line-height:1.3;overflow-wrap:anywhere}small{align-self:flex-end;white-space:nowrap;font-size:clamp(8px,1.2cqw,18px);color:#9bbbc9}@keyframes step-in{from{opacity:0;transform:translateY(15%)}to{opacity:1;transform:translateY(0)}}`,
    js: `export default ({targets})=>({out:async()=>{await Promise.all(targets.map(({root})=>root.querySelector('.card').animate([{opacity:1,transform:'translateX(0)'},{opacity:0,transform:'translateX(3%)'}],{duration:220,fill:'forwards'}).finished))}});`,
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
