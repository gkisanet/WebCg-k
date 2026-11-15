import {
  programDesignActionSchema,
  type WorkspaceOperationAction,
} from "@webcg/contracts";
import type { Pool } from "pg";
import {
  checkBundleOperation,
  checkDesignOperation,
} from "./design-library-integrity";
import { boundedOperationBuilder } from "./operation-result-builder";
import { cachedOperationResult, type Identity } from "./operation-result-cache";
import type { WorkspaceScope } from "./workspaces";

export const cachedDesignLibraryActions = [
  "program.design.create",
  "program.design.save",
  "program.design.publish",
  "program.design.default",
  "bundle.publish",
  "bundle.draft.open",
  "bundle.draft.save",
  "bundle.release.publish",
] as const satisfies readonly WorkspaceOperationAction[];
export const isCachedDesignLibraryAction = (action: WorkspaceOperationAction) =>
  cachedDesignLibraryActions.some((value) => value === action);

/** Preserve the eight original readers' edit/publish distinction, audit checks
 * and historical bytes. Current source mutations do not replace old receipts. */
export function designLibraryOperationResult(
  pool: Pool,
  scope: WorkspaceScope,
  identity: Identity,
  chunk?: { sha256: string; offset: number },
  signal?: AbortSignal,
) {
  if (!isCachedDesignLibraryAction(identity.action))
    throw Error("design_library_transfer_identity");
  const publishing = [
    "program.design.publish",
    "bundle.publish",
    "bundle.release.publish",
  ].includes(identity.action);
  return cachedOperationResult(
    pool,
    scope,
    identity,
    ["draft.read", publishing ? "graphic.publish" : "draft.edit"],
    boundedOperationBuilder((value, context) => {
      if (programDesignActionSchema.safeParse(context.action).success)
        checkDesignOperation(
          value,
          context.action,
          context.targetId,
          context.revision,
        );
      else
        checkBundleOperation(
          value,
          context.action,
          context.scope.workspaceId,
          context.targetId,
          context.revision,
        );
    }),
    chunk,
    signal,
  );
}
