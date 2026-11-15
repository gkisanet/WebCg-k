import { createHash } from "node:crypto";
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
import { gridContext } from "./tools";

const singleLine = (length: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(length)
    .regex(/^[^\r\n\t]+$/);

export const disasterDemoInput = z.strictObject({
  workspaceId: resourceId,
  workflowId: z.string().uuid(),
  title: z.string().trim().min(1).max(100).default("재난정보 예시 송출"),
  messages: z
    .array(
      z.strictObject({
        category: singleLine(4),
        region: singleLine(10),
        headline: singleLine(24),
        instruction: singleLine(40),
      }),
    )
    .min(1)
    .max(20),
  repeatCount: z.number().int().min(1).max(20).default(5),
  displaySeconds: z.number().min(1).max(3600).default(5),
  grid: z
    .strictObject({
      id: resourceId,
      revision: z.number().int().positive(),
      areaId: resourceId,
    })
    .optional(),
});

export function disasterTimePlan(
  blockIds: string[],
  repeats: number,
  seconds: number,
) {
  if (
    !blockIds.length ||
    !Number.isInteger(repeats) ||
    repeats < 1 ||
    blockIds.length * repeats * 2 > 200 ||
    !Number.isFinite(seconds) ||
    seconds < 1 ||
    seconds > 3600
  )
    throw new McpFailure("invalid_request");
  const events: z.infer<typeof playoutTimePlanSchema> = [];
  let previous: string | undefined;
  for (let round = 0; round < repeats; round++) {
    for (const [index, blockId] of blockIds.entries()) {
      events.push({
        id: `demo-${round + 1}-${index + 1}`,
        blockId,
        action: "take",
        delayMs: previous === undefined ? 0 : Math.round(seconds * 1000),
      });
      // TAKE is additive. Retire the old layer only after the replacement is applied.
      if (previous !== undefined && previous !== blockId)
        events.push({
          id: `clear-${round + 1}-${index + 1}`,
          blockId: previous,
          action: "out",
          delayMs: 0,
        });
      previous = blockId;
    }
  }
  return playoutTimePlanSchema.parse([
    ...events,
    {
      id: "demo-end",
      blockId: blockIds.at(-1),
      action: "out",
      delayMs: Math.round(seconds * 1000),
    },
  ]);
}

const fields = [
  ["category", "재난 종류"],
  ["region", "지역"],
  ["headline", "제목"],
  ["instruction", "행동 안내"],
] as const;

/** Data stays in text bindings; sample messages are never interpolated into HTML/JS. */
export function disasterDocument(
  layout: z.infer<typeof htmlDocumentSchema>["layout"],
  values: z.infer<typeof disasterDemoInput>["messages"][number],
  revision: string,
) {
  return htmlDocumentSchema.parse({
    revision,
    layout,
    html: `<section class="banner"><div class="label"><b>훈련 · 예시</b><strong data-field="category"></strong></div><div class="message"><div class="heading"><span data-field="region"></span><strong data-field="headline"></strong></div><p data-field="instruction"></p></div></section>`,
    css: `*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;background:transparent}body{font-family:inherit}.banner{display:flex;width:100%;height:100%;background:#101d30;color:#fff;border-top:6px solid #ffc857;overflow:hidden}.label{flex:0 0 230px;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:14px;background:#ffc857;color:#101d30}.label b{font-size:28px}.label strong{font-size:42px}.message{flex:1;min-width:0;padding:20px 32px;display:flex;flex-direction:column;justify-content:center;gap:12px}.heading{display:flex;align-items:baseline;gap:22px}.heading span{font-size:28px;color:#ffc857;flex-shrink:0}.heading strong{font-size:36px;line-height:1.3;overflow-wrap:anywhere}.message p{margin:0;font-size:29px;line-height:1.35;overflow-wrap:anywhere}`,
    js: "",
    fields: fields.map(([key, label]) => ({
      id: key,
      key,
      label,
      type: "text",
    })),
    values,
    steps: [{ id: "main", label: "재난 안내" }],
  });
}

/** Replays use the existing API operation receipts and automation run records. */
export async function prepareDisasterDemo(
  api: WebCgApi,
  input: z.infer<typeof disasterDemoInput>,
  signal: AbortSignal,
) {
  // Validate the event budget before creating anything.
  disasterTimePlan(
    input.messages.map((_, index) => String(index)),
    input.repeatCount,
    input.displaySeconds,
  );
  const { workspaceId, workflowId } = input;
  const firstMessage = input.messages[0];
  if (!firstMessage) throw new McpFailure("invalid_request");
  const id = (suffix: string) => `${workflowId}-${suffix}`;
  const fingerprint = createHash("sha256")
    .update(canonicalJson(input))
    .digest("hex");
  const gridId = input.grid?.id ?? id("grid");
  if (!input.grid)
    await api.prepareDemo(
      workspaceId,
      "grid",
      gridId,
      id("grid"),
      {
        id: gridId,
        scope: "workspace",
        value: {
          kind: "grid",
          title: "재난정보 하단 슈퍼 · 1920×1080",
          description: `예시 송출 ${fingerprint}`,
          width: 1920,
          height: 1080,
          columns: 1,
          rows: 1,
          safePercent: 5,
          document: {
            width: 1920,
            height: 1080,
            safe: 5,
            showSafe: true,
            guide: 0,
            reference: null,
            root: {
              kind: "layout",
              cells: [
                {
                  id: "lower-third",
                  name: "하단 슈퍼",
                  kind: "area",
                  x: 0.05,
                  y: 0.75,
                  width: 0.9,
                  height: 0.2,
                },
              ],
            },
          },
        },
      },
      signal,
    );
  const grid = await gridContext(
    api,
    {
      workspaceId,
      gridId,
      expectedRevision: input.grid?.revision ?? 1,
      selectedIds: [input.grid?.areaId ?? "lower-third"],
      mode: "combined",
    },
    signal,
  );
  const area = grid.cells[0];
  if (
    !area ||
    area.width * grid.width < 1600 ||
    area.height * grid.height < 210
  )
    throw new McpFailure("invalid_selection");
  await saveHtmlDraft(
    api,
    {
      workspaceId,
      id: id("html"),
      action: "create",
      operationKey: id("html"),
      scope: "workspace",
      sourceGridRevision: grid.revision,
      title: `${input.title} · 하단 슈퍼`,
      description: `훈련용 예시 ${fingerprint}`,
      programId: null,
      document: disasterDocument(grid.layout, firstMessage, id("document")),
    },
    signal,
  );
  const validation = htmlValidationResultSchema.parse(
    await api.validateHtml(
      workspaceId,
      id("html"),
      {
        requestId: id("validation"),
        expectedRevision: 1,
        programId: null,
      },
      signal,
    ),
  );
  const pending = (stage: string) => ({
    status: "pending",
    stage,
    workflowId,
    retry: "같은 인수로 이 도구를 다시 호출하세요.",
    retryAfterMs: 1000,
  });
  if (validation.status === "pending") return pending("html-validation");
  if (validation.status !== "passed")
    throw new McpFailure("html_validation_failed");
  await api.prepareDemo(
    workspaceId,
    "publish",
    id("html"),
    id("publish"),
    {
      expectedRevision: 1,
      programId: null,
      validationId: validation.id,
    },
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
        htmlStep: "main",
        bindings: fields.map(([key]) => ({ input: key, fieldId: key })),
        outlet: "1TV",
        layout: { unit: "gu", gapGu: 1, paddingGu: 1, blockGu: 2 },
      },
    },
    signal,
  );
  const itemIds: string[] = [];
  for (const [index, message] of input.messages.entries()) {
    const runId = id(`run-${index + 1}`);
    let run = await startRun(
      api,
      {
        workspaceId,
        id: runId,
        recipe: { id: id("recipe"), revision: 1 },
        title: `${message.region} · ${message.category}`,
        inputs: message,
        target:
          index === 0
            ? {
                kind: "new-round",
                roundId: id("round"),
                cuesheetId: id("cue"),
                projectId: id("project"),
                title: input.title,
                airDate: null,
                programId: null,
              }
            : { kind: "existing-round", roundId: id("round") },
      },
      signal,
    );
    for (let step = 0; step < 2 && run.status === "pending"; step++)
      run = await getRun(api, { workspaceId, id: runId }, signal, true);
    if (run.status === "needs_attention")
      return { status: "needs_attention", workflowId, runId, error: run.error };
    if (run.status !== "prepared") return pending(`run-${index + 1}`);
    itemIds.push(run.itemId);
  }
  let project = playoutProjectSchema.parse(
    (
      (await api.get(
        workspaceId,
        ["playout-projects", id("project")],
        {},
        signal,
      )) as { project: unknown }
    ).project,
  );
  const sequence = project.sequences[0];
  if (!sequence) throw new McpFailure("invalid_response");
  const blockIds = itemIds.map((itemId) => {
    const block = sequence.blocks.find((b) => b.sourceItemId === itemId);
    if (!block) throw new McpFailure("timeline_invalid");
    return block.id;
  });
  const events = disasterTimePlan(
    blockIds,
    input.repeatCount,
    input.displaySeconds,
  );
  // A new demo uses immediate replacement rather than the editor's default fades.
  if (!sequence.timePlan?.length) {
    for (const block of sequence.blocks) {
      if (
        !blockIds.includes(block.id) ||
        (block.transitions?.in.kind === "cut" &&
          block.transitions.out.kind === "cut")
      )
        continue;
      project = playoutProjectSchema.parse(
        (
          (await api.prepareDemo(
            workspaceId,
            "time-plan",
            project.id,
            id(`cut-${block.id}`),
            {
              expectedRevision: project.revision,
              edit: {
                kind: "block.transitions",
                sequenceId: sequence.id,
                blockId: block.id,
                transitions: { in: { kind: "cut" }, out: { kind: "cut" } },
              },
            },
            signal,
          )) as { project: unknown }
        ).project,
      );
    }
  }
  if (canonicalJson(sequence.timePlan ?? []) !== canonicalJson(events)) {
    if (sequence.timePlan?.length) throw new McpFailure("revision_conflict");
    project = playoutProjectSchema.parse(
      (
        (await api.prepareDemo(
          workspaceId,
          "time-plan",
          project.id,
          id("plan"),
          {
            expectedRevision: project.revision,
            edit: {
              kind: "sequence.time-plan",
              sequenceId: sequence.id,
              events,
            },
          },
          signal,
        )) as { project: unknown }
      ).project,
    );
  }
  return {
    status: "prepared",
    workflowId,
    workspaceId,
    gridId,
    htmlId: id("html"),
    cuesheetId: id("cue"),
    projectId: project.id,
    runId: id("run-1"),
    sequenceId: sequence.id,
    graphicCount: input.messages.length,
    repeatCount: input.repeatCount,
    displaySeconds: input.displaySeconds,
    nominalSeconds:
      input.messages.length * input.repeatCount * input.displaySeconds,
    timingMode: "wait_after_ack",
    timingNotice:
      "지정 시간은 출력 확인 뒤의 대기입니다. 준비·정리·확인 시간이 더해져 정확한 표시 주기나 전체 재생 시간은 보장하지 않습니다.",
    studioPath: `/playout/${encodeURIComponent(project.id)}/?workspace=${encodeURIComponent(workspaceId)}`,
    outputStarted: false,
    next: "송출 페이지 → 리허설 연결 설정 → 리허설 시작 → 출력 창 열기 → 시간 진행 계획 → 시간 계획 자동 시작",
  };
}
