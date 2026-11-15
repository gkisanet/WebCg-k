import {
  operationPreparationActionSchema,
  operationResultManifestSchema,
} from "@webcg/contracts";
import { cuesheetOperationResult } from "./cuesheet-operation-result";
import { ApiError } from "./errors";
import type {
  OperationResultPreparations,
  PreparationRow,
} from "./operation-result-preparations";

/** Run in a separate process: JSON parsing/canonicalization must not block the API. */
export async function executeResultPreparation(
  store: OperationResultPreparations,
  row: PreparationRow,
  shutdown?: AbortSignal,
) {
  const abort = new AbortController();
  const signal = AbortSignal.any([
    abort.signal,
    AbortSignal.timeout(300000),
    ...(shutdown ? [shutdown] : []),
  ]);
  let renewing: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (renewing) return;
    renewing = store
      .renew(row)
      .catch(() => abort.abort())
      .finally(() => {
        renewing = undefined;
      });
  }, 2000);
  timer.unref();
  try {
    signal.throwIfAborted();
    await store.renew(row);
    const result = await cuesheetOperationResult(
      store.pool,
      { workspaceId: row.workspace_id, actorId: row.actor_id },
      {
        workspaceId: row.workspace_id,
        action: operationPreparationActionSchema.parse(row.action),
        key: row.key,
      },
      undefined,
      signal,
      (count) => store.renew(row, count),
    );
    signal.throwIfAborted();
    if (!result) return await store.finish(row, null, "unsupported_size");
    const manifest = operationResultManifestSchema.parse(result);
    if (manifest.status !== "committed")
      return await store.finish(row, null, "source_missing");
    await store.renew(row);
    return await store.finish(row, manifest);
  } catch (error) {
    const code = signal.aborted
      ? "timeout"
      : error instanceof ApiError && error.code === "forbidden"
        ? "forbidden"
        : error instanceof ApiError && error.code === "not_found"
          ? "source_missing"
          : typeof error === "object" && error && "code" in error
            ? "unavailable"
            : "integrity";
    // Fencing prevents a cancelled/reclaimed/source-invalidated attempt from publishing success or failure.
    return await store.finish(row, null, code);
  } finally {
    clearInterval(timer);
    await renewing;
  }
}
