import {
  htmlDocumentSchema,
  htmlValueSchema,
  playoutTimePlanSchema,
} from "@webcg/contracts";
import { z } from "zod";
import { resourceId } from "./config";
import { McpFailure } from "./errors";

const values = z.record(z.string().min(1).max(160), htmlValueSchema);
const shape = htmlDocumentSchema.shape;
export const graphicsWorkflowInput = z.strictObject({
  workspaceId: resourceId,
  workflowId: z.string().uuid(),
  title: z.string().trim().min(1).max(100),
  grid: z.strictObject({
    id: resourceId,
    revision: z.number().int().positive(),
    selectedIds: z.array(resourceId).min(1).max(64),
    mode: z.enum(["combined", "separate"]).default("combined"),
  }),
  graphic: z.strictObject({
    html: shape.html,
    css: shape.css.default(""),
    js: shape.js.default(""),
    fields: shape.fields.default([]),
    values: values.default({}),
    steps: shape.steps.default([{ id: "main", label: "기본" }]),
    fonts: shape.fonts,
    defaultFont: shape.defaultFont,
    playoutMotion: shape.playoutMotion,
    controls: shape.controls,
  }),
  items: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(100),
        values,
      }),
    )
    .min(1)
    .max(20),
  playback: z.strictObject({
    repeatCount: z.number().int().min(1).max(100),
    stepSeconds: z.number().min(0.1).max(3600).default(5),
    profile: z.enum(["hd", "uhd"]).default("hd"),
    rendererWaitSeconds: z.number().int().min(15).max(900).default(300),
  }),
});
export type GraphicsWorkflowInput = z.infer<typeof graphicsWorkflowInput>;
export const workflowTargetInput = z.strictObject({
  workspaceId: resourceId,
  workflowId: z.string().uuid(),
});
export type WorkflowTarget = z.infer<typeof workflowTargetInput>;

export function validateWorkflowBudget(input: GraphicsWorkflowInput) {
  const events =
    input.items.length *
    (input.graphic.steps.length + 1) *
    input.playback.repeatCount;
  const seconds =
    input.items.length *
    input.graphic.steps.length *
    input.playback.repeatCount *
    input.playback.stepSeconds;
  if (
    events > 200 ||
    seconds > 3600 ||
    Buffer.byteLength(JSON.stringify(input)) > 2 * 1024 * 1024
  )
    throw new McpFailure("workflow_budget_exceeded");
  const keys = new Set(input.graphic.fields.map((field) => field.key));
  if (
    [input.graphic.values, ...input.items.map((item) => item.values)].some(
      (row) => Object.keys(row).some((key) => !keys.has(key)),
    )
  )
    throw new McpFailure("workflow_unknown_input_field");
  if (new Set(input.grid.selectedIds).size !== input.grid.selectedIds.length)
    throw new McpFailure("invalid_selection");
}

export function workflowPlan(input: GraphicsWorkflowInput, blockIds: string[]) {
  if (blockIds.length !== input.items.length)
    throw new McpFailure("timeline_invalid");
  return playoutTimePlanSchema.parse(
    Array.from({ length: input.playback.repeatCount }, (_, cycle) =>
      blockIds.flatMap((blockId, item) => [
        {
          id: `cycle-${cycle + 1}-item-${item + 1}-take`,
          blockId,
          action: "take" as const,
          delayMs: 0,
        },
        ...input.graphic.steps.slice(1).map((_, step) => ({
          id: `cycle-${cycle + 1}-item-${item + 1}-next-${step + 1}`,
          blockId,
          action: "next" as const,
          delayMs: Math.round(input.playback.stepSeconds * 1000),
        })),
        {
          id: `cycle-${cycle + 1}-item-${item + 1}-out`,
          blockId,
          action: "out" as const,
          delayMs: Math.round(input.playback.stepSeconds * 1000),
        },
      ]),
    ).flat(),
  );
}
