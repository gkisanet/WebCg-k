import {
  automationRecipeSchema,
  automationRunSchema,
  saveAutomationRecipeSchema,
  startAutomationRunSchema,
} from "@webcg/contracts";
import { z } from "zod";
import type { WebCgApi } from "./api-client";
import { resourceId } from "./config";
import { McpFailure } from "./errors";

export const saveRecipeInput = saveAutomationRecipeSchema.extend({
  workspaceId: resourceId,
  operationKey: resourceId,
});
export const recipeInput = z.strictObject({
  workspaceId: resourceId,
  id: resourceId,
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export const startRunInput = startAutomationRunSchema.extend({
  workspaceId: resourceId,
});
export const runInput = z.strictObject({
  workspaceId: resourceId,
  id: resourceId,
});
export const resumeRunInput = runInput.extend({
  replan: z.boolean().optional(),
});
export const automationListInput = z.strictObject({
  workspaceId: resourceId,
  after: resourceId.optional(),
  limit: z.number().int().min(1).max(20).default(10),
});
function checkIdentity<T extends { workspaceId: string; id: string }>(
  data: T,
  workspaceId: string,
  id?: string,
) {
  if (data.workspaceId !== workspaceId || (id !== undefined && data.id !== id))
    throw new McpFailure("invalid_response");
  return data;
}
export async function saveRecipe(
  api: WebCgApi,
  input: z.infer<typeof saveRecipeInput>,
  signal: AbortSignal,
) {
  const { workspaceId, operationKey, ...body } = input;
  return checkIdentity(
    automationRecipeSchema.parse(
      await api.automation(
        workspaceId,
        "recipe",
        input.id,
        operationKey,
        body,
        signal,
      ),
    ),
    workspaceId,
    input.id,
  );
}
export async function getRecipe(
  api: WebCgApi,
  input: z.infer<typeof recipeInput>,
  signal: AbortSignal,
) {
  const recipe = checkIdentity(
    automationRecipeSchema.parse(
      await api.get(
        input.workspaceId,
        ["automation", "recipes", input.id],
        { revision: input.revision },
        signal,
      ),
    ),
    input.workspaceId,
    input.id,
  );
  if (recipe.revision !== input.revision)
    throw new McpFailure("invalid_response");
  return recipe;
}
export async function startRun(
  api: WebCgApi,
  input: z.infer<typeof startRunInput>,
  signal: AbortSignal,
) {
  const { workspaceId, ...body } = input;
  return checkIdentity(
    automationRunSchema.parse(
      await api.automation(
        workspaceId,
        "start",
        input.id,
        input.id,
        body,
        signal,
      ),
    ),
    workspaceId,
    input.id,
  );
}
export async function getRun(
  api: WebCgApi,
  input: z.infer<typeof resumeRunInput>,
  signal: AbortSignal,
  resume = false,
) {
  const data = resume
    ? await api.automation(
        input.workspaceId,
        "resume",
        input.id,
        input.id,
        { replan: input.replan },
        signal,
      )
    : await api.get(
        input.workspaceId,
        ["automation", "runs", input.id],
        {},
        signal,
      );
  return checkIdentity(
    automationRunSchema.parse(data),
    input.workspaceId,
    input.id,
  );
}
export async function listAutomation(
  api: WebCgApi,
  input: z.infer<typeof automationListInput>,
  signal: AbortSignal,
  kind: "recipes" | "runs",
) {
  const data = await api.get(
    input.workspaceId,
    ["automation", kind],
    { after: input.after, limit: input.limit },
    signal,
  );
  const result = z
    .object({
      items: z
        .array(
          kind === "recipes" ? automationRecipeSchema : automationRunSchema,
        )
        .max(input.limit),
      nextCursor: resourceId.nullable(),
    })
    .parse(data);
  for (const item of result.items) checkIdentity(item, input.workspaceId);
  return result;
}
