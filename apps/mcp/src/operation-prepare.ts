import { setTimeout as delay } from "node:timers/promises";
import {
  operationPreparationActionSchema,
  operationPreparationIdSchema,
  operationPreparationSchema,
} from "@webcg/contracts";
import type { WebCgApi } from "./api-client";
import { McpFailure } from "./errors";

export async function prepareOperationDownload(
  api: Pick<WebCgApi, "get"> & Partial<Pick<WebCgApi, "prepareResult">>,
  input: {
    workspaceId: string;
    action: string;
    key: string;
    id: string;
    timeoutMs?: number;
  },
  signal?: AbortSignal,
) {
  const timeout = input.timeoutMs ?? 300000;
  if (
    !api.prepareResult ||
    !Number.isSafeInteger(timeout) ||
    timeout < 1 ||
    timeout > 1800000 ||
    !operationPreparationActionSchema.safeParse(input.action).success ||
    !operationPreparationIdSchema.safeParse(input.id).success
  )
    throw new McpFailure("invalid_request");
  input = { ...input, id: input.id.toLowerCase() };
  const deadline = AbortSignal.timeout(timeout);
  const abort = AbortSignal.any([deadline, ...(signal ? [signal] : [])]);
  const segments = [
    "operations",
    input.action,
    input.key,
    "result",
    "preparations",
    input.id,
  ];
  const check = (raw: unknown) => {
    const parsed = operationPreparationSchema.safeParse(raw);
    if (!parsed.success) throw new McpFailure("invalid_response");
    const value = parsed.data;
    if (
      value.workspaceId !== input.workspaceId ||
      value.action !== input.action ||
      value.key !== input.key ||
      value.id !== input.id ||
      (value.status === "ready"
        ? value.manifest?.status !== "committed" ||
          value.manifest.workspaceId !== input.workspaceId ||
          value.manifest.action !== input.action ||
          value.manifest.key !== input.key
        : value.manifest !== null)
    )
      throw new McpFailure("invalid_response");
    return value;
  };
  try {
    let raw: unknown;
    try {
      raw = await api.prepareResult(
        input.workspaceId,
        input.action,
        input.key,
        input.id,
        false,
        abort,
      );
    } catch (error) {
      if (
        !(error instanceof McpFailure) ||
        error.code !== "write_outcome_unknown"
      )
        throw error;
      // The accepted response may have been lost. Replay only this same UUID;
      // never allocate another job or repeat the original authoring mutation.
      raw = await api.prepareResult(
        input.workspaceId,
        input.action,
        input.key,
        input.id,
        false,
        abort,
      );
    }
    for (;;) {
      abort.throwIfAborted();
      const state = check(raw);
      if (state.status === "ready") return state.manifest;
      if (state.status !== "queued" && state.status !== "working")
        throw new McpFailure(
          `operation_preparation_${state.status}${state.error ? `_${state.error}` : ""}`,
        );
      await delay(250, undefined, { signal: abort });
      raw = await api.get(input.workspaceId, segments, {}, abort);
    }
  } catch (error) {
    if (abort.aborted) {
      // Best effort cancellation uses a fresh bounded signal. SIGKILL/network loss
      // may leave a job until its lease/deadline; its UUID permits inspection.
      await api
        .prepareResult(
          input.workspaceId,
          input.action,
          input.key,
          input.id,
          true,
          AbortSignal.timeout(5000),
        )
        .catch(() => undefined);
      throw new McpFailure(
        signal?.aborted ? "cancelled" : "operation_preparation_timeout",
      );
    }
    throw error;
  }
}
