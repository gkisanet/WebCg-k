import {
  sourceApplyResultSchema,
  urgentAddResultSchema,
  waitingPlaceResultSchema,
} from "@webcg/contracts";
import type { ManagementResultCheck } from "./management-operations";
export const checkProjectWorkflowResult: ManagementResultCheck = (
  value,
  context,
) => {
  const schema =
    context.action === "playout.source.apply"
      ? sourceApplyResultSchema
      : context.action === "playout.urgent.add"
        ? urgentAddResultSchema
        : context.action === "playout.waiting.place"
          ? waitingPlaceResultSchema
          : null;
  if (!schema) throw Error("project_workflow_action");
  const parsed = schema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.project.workspaceId !== context.scope.workspaceId ||
    parsed.data.project.id !== context.targetId ||
    parsed.data.project.revision !== context.revision
  )
    throw Error("project_workflow_result_integrity");
};
