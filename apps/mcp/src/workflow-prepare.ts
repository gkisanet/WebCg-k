import {
  canonicalJson,
  htmlDocumentSchema,
  htmlValidationResultSchema,
  playoutProjectSchema,
} from "@webcg/contracts";
import type { WebCgApi } from "./api-client";
import { getRun, saveRecipe, startRun } from "./automation";
import { McpFailure } from "./errors";
import { saveHtmlDraft } from "./html-drafts";
import { gridContext } from "./tools";
import {
  type GraphicsWorkflowInput,
  validateWorkflowBudget,
  workflowPlan,
} from "./workflow-input";

export async function prepareGraphicsWorkflow(
  api: WebCgApi,
  input: GraphicsWorkflowInput,
  signal: AbortSignal,
  checkpoint: (stage: string) => Promise<void>,
  pause: (ms: number) => Promise<void>,
) {
  validateWorkflowBudget(input);
  const recoverWrite = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (
        !(error instanceof McpFailure) ||
        !error.code.endsWith("_outcome_unknown")
      )
        throw error;
      // Preparation writes have immutable IDs/keys/bodies. Never rebase a lost write.
      await pause(250);
      return operation();
    }
  };
  const { workspaceId } = input;
  const id = (suffix: string) => `${input.workflowId}-${suffix}`;
  await checkpoint("grid");
  const grid = await gridContext(
    api,
    {
      workspaceId,
      gridId: input.grid.id,
      expectedRevision: input.grid.revision,
      selectedIds: input.grid.selectedIds,
      mode: input.grid.mode,
    },
    signal,
  );
  const document = htmlDocumentSchema.parse({
    ...input.graphic,
    revision: id("document"),
    layout: grid.layout,
  });
  // Validate every row against the exact HTML contract before creating resources.
  for (const item of input.items)
    htmlDocumentSchema.parse({
      ...document,
      values: { ...document.values, ...item.values },
    });
  await checkpoint("save-html");
  await recoverWrite(() =>
    saveHtmlDraft(
      api,
      {
        workspaceId,
        id: id("html"),
        action: "create",
        operationKey: id("html"),
        scope: "workspace",
        sourceGridRevision: grid.revision,
        title: input.title,
        description: "MCP 데이터 기반 HTML 자동화",
        programId: null,
        document,
      },
      signal,
    ),
  );
  await checkpoint("validate-html");
  const validationRequest = {
    requestId: id("validation"),
    expectedRevision: 1,
    programId: null,
  };
  let validation:
    | ReturnType<typeof htmlValidationResultSchema.parse>
    | undefined;
  const validationDeadline = Date.now() + 60000;
  try {
    validation = htmlValidationResultSchema.parse(
      await api.validateHtml(
        workspaceId,
        id("html"),
        validationRequest,
        signal,
      ),
    );
  } catch (error) {
    if (
      !(error instanceof McpFailure) ||
      error.code !== "write_outcome_unknown"
    )
      throw error;
  }
  while (!validation || validation.status === "pending") {
    if (Date.now() >= validationDeadline)
      throw new McpFailure("html_validation_pending");
    await pause(500);
    validation = htmlValidationResultSchema.parse(
      await api.get(
        workspaceId,
        ["html-validations", id("validation")],
        {},
        signal,
      ),
    );
  }
  if (
    validation.id !== id("validation") ||
    validation.workspaceId !== workspaceId ||
    validation.sourceId !== id("html") ||
    validation.sourceRevision !== 1
  )
    throw new McpFailure("invalid_response");
  if (validation.status !== "passed")
    throw new McpFailure("html_validation_failed");
  await checkpoint("publish-html");
  await recoverWrite(() =>
    api.prepareDemo(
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
    ),
  );
  await checkpoint("prepare-project");
  await recoverWrite(() =>
    saveRecipe(
      api,
      {
        workspaceId,
        id: id("recipe"),
        operationKey: id("recipe"),
        expectedRevision: 0,
        value: {
          title: input.title,
          publication: { id: id("html"), revision: 1 },
          htmlStep: document.steps[0]?.id ?? "main",
          bindings: document.fields.map((field) => ({
            input: field.key,
            fieldId: field.id,
          })),
          outlet: "1TV",
          layout: { unit: "gu", gapGu: 1, paddingGu: 1, blockGu: 2 },
        },
      },
      signal,
    ),
  );
  const itemIds: string[] = [];
  for (const [index, item] of input.items.entries()) {
    await checkpoint(`prepare-item-${index + 1}`);
    let run = await recoverWrite(() =>
      startRun(
        api,
        {
          workspaceId,
          id: id(`run-${index + 1}`),
          recipe: { id: id("recipe"), revision: 1 },
          title: item.title,
          inputs: { ...document.values, ...item.values },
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
      ),
    );
    for (let attempt = 0; run.status === "pending" && attempt < 16; attempt++) {
      await pause(100);
      try {
        run = await getRun(api, { workspaceId, id: run.id }, signal, true);
      } catch (error) {
        if (
          !(error instanceof McpFailure) ||
          error.code !== "automation_outcome_unknown"
        )
          throw error;
        run = await getRun(api, { workspaceId, id: run.id }, signal);
      }
    }
    if (
      run.status !== "prepared" ||
      run.projectId !== id("project") ||
      run.cuesheetId !== id("cue")
    )
      throw new McpFailure("automation_not_prepared");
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
  if (project.id !== id("project") || project.workspaceId !== workspaceId)
    throw new McpFailure("invalid_response");
  const sequence = project.sequences[0];
  if (!sequence) throw new McpFailure("timeline_invalid");
  const blockIds = itemIds.map((itemId) => {
    const block = sequence.blocks.find((b) => b.sourceItemId === itemId);
    if (
      !block ||
      canonicalJson(block.steps.map((step) => step.id)) !==
        canonicalJson(document.steps.map((step) => step.id))
    )
      throw new McpFailure("timeline_invalid");
    return block.id;
  });
  const events = workflowPlan(input, blockIds);
  await checkpoint("save-time-plan");
  project = playoutProjectSchema.parse(
    (
      (await recoverWrite(() =>
        api.prepareDemo(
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
        ),
      )) as { project: unknown }
    ).project,
  );
  return {
    gridId: grid.gridId,
    selectedIds: grid.selectedIds,
    htmlId: id("html"),
    cuesheetId: id("cue"),
    projectId: project.id,
    runId: id("run-1"),
    sequenceId: sequence.id,
    blockIds,
    revision: project.revision,
    events,
  };
}
export type PreparedWorkflow = Awaited<
  ReturnType<typeof prepareGraphicsWorkflow>
>;
