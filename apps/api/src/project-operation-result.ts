import type { WorkspaceOperationAction } from "@webcg/contracts";
import type { Pool } from "pg";
import { boundedOperationBuilder } from "./operation-result-builder";
import { cachedOperationResult, type Identity } from "./operation-result-cache";
import { checkedProjectResult } from "./project-integrity";
import { checkProjectWorkflowResult } from "./project-workflow-integrity";
import type { WorkspaceScope } from "./workspaces";

export const cachedProjectActions = [
  "playout.create",
  "playout.edit",
  "playout.convert",
  "playout.source.apply",
  "playout.urgent.add",
  "playout.waiting.place",
] as const satisfies readonly WorkspaceOperationAction[];
export const isCachedProjectAction = (action: WorkspaceOperationAction) =>
  cachedProjectActions.some((value) => value === action);

/** Same historical result and current rights as the six original readers.
 * Cold builds validate the full bounded result; warm reads skip its assembly.
 * Oversized legacy results retain the original reader, not a new recovery error. */
export function projectOperationResult(
  pool: Pool,
  scope: WorkspaceScope,
  identity: Identity,
  chunk?: { sha256: string; offset: number },
  signal?: AbortSignal,
) {
  if (!isCachedProjectAction(identity.action))
    throw Error("project_transfer_identity");
  return cachedOperationResult(
    pool,
    scope,
    identity,
    ["draft.read", "playout.edit"],
    boundedOperationBuilder((value, context) => {
      if (
        ["playout.create", "playout.edit", "playout.convert"].includes(
          context.action,
        )
      )
        checkedProjectResult(
          value,
          context.scope.workspaceId,
          context.targetId,
          context.revision,
        );
      else checkProjectWorkflowResult(value, context);
    }),
    chunk,
    signal,
  );
}
