import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson } from "@webcg/contracts";
import { afterEach, expect, it } from "vitest";
import { operationResultTransfer } from "../../apps/api/src/operation-result";
import { downloadOperationResult } from "../../apps/mcp/src/operation-download";

const identity = {
  workspaceId: "공간",
  action: "workspace.create" as const,
  key: "original-key",
};
const receipt = {
  status: "committed",
  action: identity.action,
  key: identity.key,
  result: { workspaceId: "공간" },
};
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture(
  change?: (value: ReturnType<typeof operationResultTransfer>) => unknown,
) {
  const root = await mkdtemp(join(tmpdir(), "webcg-operation-download-"));
  roots.push(root);
  const input = { ...identity, output: join(root, "result.json") };
  const api = {
    get: async (
      _workspace: string,
      segments: string[],
      query: Record<string, string | number | undefined> = {},
    ) => {
      const value = operationResultTransfer(
        receipt,
        identity,
        segments.at(-1) === "chunks"
          ? { sha256: String(query.sha256), offset: Number(query.offset) }
          : undefined,
      );
      return change ? change(value) : value;
    },
  };
  return { root, input, api };
}
it("writes the exact canonical receipt only after hash verification and refuses to overwrite", async () => {
  const f = await fixture();
  expect((await downloadOperationResult(f.api, f.input)).status).toBe(
    "committed",
  );
  expect(await readFile(f.input.output, "utf8")).toBe(canonicalJson(receipt));
  await writeFile(f.input.output, "existing user file");
  await expect(downloadOperationResult(f.api, f.input)).rejects.toThrow();
  expect(await readFile(f.input.output, "utf8")).toBe("existing user file");
  expect(await readdir(f.root)).toEqual(["result.json"]);
});
it("rejects substituted identity, wrong offsets/lengths, malformed bytes and hash mismatches without publishing a file", async () => {
  for (const change of [
    (v: ReturnType<typeof operationResultTransfer>) => ({
      ...v,
      key: "another-key",
    }),
    (v: ReturnType<typeof operationResultTransfer>) =>
      "data" in v ? { ...v, offset: 1 } : v,
    (v: ReturnType<typeof operationResultTransfer>) =>
      "data" in v ? { ...v, nextOffset: v.byteLength } : v,
    (v: ReturnType<typeof operationResultTransfer>) =>
      "data" in v ? { ...v, data: "AA==" } : v,
    (v: ReturnType<typeof operationResultTransfer>) =>
      "data" in v
        ? {
            ...v,
            data: Buffer.alloc(Buffer.from(v.data, "base64").length).toString(
              "base64",
            ),
          }
        : v,
  ]) {
    const f = await fixture(change);
    await expect(downloadOperationResult(f.api, f.input)).rejects.toThrow();
    expect(await readdir(f.root)).toEqual([]);
  }
});
it("does not create a file for unknown, cancellation or a transfer exceeding the explicit disk budget", async () => {
  const unknown = await fixture(() => ({ ...identity, status: "unknown" }));
  expect(await downloadOperationResult(unknown.api, unknown.input)).toEqual({
    status: "unknown",
  });
  expect(await readdir(unknown.root)).toEqual([]);
  const limited = await fixture();
  await expect(
    downloadOperationResult(limited.api, { ...limited.input, maxBytes: 1 }),
  ).rejects.toThrow("response_too_large");
  expect(await readdir(limited.root)).toEqual([]);
  const abort = new AbortController();
  const cancelled = await fixture((value) => {
    if ("data" in value) abort.abort();
    return value;
  });
  await expect(
    downloadOperationResult(cancelled.api, cancelled.input, abort.signal),
  ).rejects.toThrow();
  expect(await readdir(cancelled.root)).toEqual([]);
});
it("never exports malformed or sibling receipts and distinguishes unknown from a changed result", () => {
  expect(() =>
    operationResultTransfer({ ...receipt, key: "other-key" }, identity),
  ).toThrow("operation_result_integrity");
  expect(() =>
    operationResultTransfer({ status: "unknown" }, identity, {
      sha256: "0".repeat(64),
      offset: 0,
    }),
  ).toThrow("not_found");
  expect(() =>
    operationResultTransfer(receipt, identity, {
      sha256: "0".repeat(64),
      offset: 0,
    }),
  ).toThrow("operation_result_changed");
});

it("replays only the same preparation UUID after an uncertain start and polls its exact manifest", async () => {
  const { prepareOperationDownload } = await import(
    "../../apps/mcp/src/operation-prepare"
  );
  const { McpFailure } = await import("../../apps/mcp/src/errors");
  const input = {
    workspaceId: "workspace",
    action: "cuesheet.create",
    key: "original-key",
    id: "281d414b-9f80-4c24-b830-42bdc347bc37".toUpperCase(),
  };
  const manifest = {
    workspaceId: input.workspaceId,
    action: input.action,
    key: input.key,
    status: "committed",
    encoding: "canonical-json-utf8",
    sha256: "a".repeat(64),
    byteLength: 10,
    chunkBytes: 4194304,
  };
  const base = {
    ...input,
    id: input.id.toLowerCase(),
    attempts: 1,
    validatedItems: 0,
    expiresAt: "2026-10-17T00:00:00.000Z",
    error: null,
  };
  const calls: unknown[][] = [];
  let starts = 0,
    polls = 0;
  const api = {
    prepareResult: async (...args: unknown[]) => {
      calls.push(args);
      if (++starts === 1) throw new McpFailure("write_outcome_unknown");
      return { ...base, status: "queued", manifest: null };
    },
    get: async (_workspace: string, segments: string[]) => {
      expect(segments.at(-1)).toBe(input.id.toLowerCase());
      return ++polls === 1
        ? { ...base, status: "working", manifest: null }
        : { ...base, status: "ready", manifest };
    },
  };
  expect(await prepareOperationDownload(api, input)).toEqual(manifest);
  expect(calls).toHaveLength(2);
  expect(
    calls.every(
      (args) => args[3] === input.id.toLowerCase() && args[4] === false,
    ),
  ).toBe(true);
});
it("rejects substituted preparation identity, inconsistent ready manifests and terminal failures", async () => {
  const { prepareOperationDownload } = await import(
    "../../apps/mcp/src/operation-prepare"
  );
  const input = {
    workspaceId: "workspace",
    action: "cuesheet.create",
    key: "original-key",
    id: "281d414b-9f80-4c24-b830-42bdc347bc37",
  };
  const base = {
    ...input,
    status: "queued",
    attempts: 0,
    validatedItems: 0,
    expiresAt: "2026-10-17T00:00:00.000Z",
    error: null,
    manifest: null,
  };
  for (const value of [
    { ...base, id: "781d414b-9f80-4c24-b830-42bdc347bc37" },
    { ...base, status: "ready" },
    ...(["failed", "cancelled", "stale", "expired"] as const).map((status) => ({
      ...base,
      status,
    })),
  ]) {
    const api = {
      get: async () => {
        throw Error("must_not_poll");
      },
      prepareResult: async () => value,
    };
    await expect(prepareOperationDownload(api, input)).rejects.toThrow();
  }
});
it("uses a fresh bounded cancellation request when preparation wait expires", async () => {
  const { prepareOperationDownload } = await import(
    "../../apps/mcp/src/operation-prepare"
  );
  const input = {
    workspaceId: "workspace",
    action: "cuesheet.create",
    key: "original-key",
    id: "281d414b-9f80-4c24-b830-42bdc347bc37",
    timeoutMs: 1,
  };
  let cancelled = false;
  const api = {
    get: async () => {
      throw Error("must_not_poll");
    },
    prepareResult: async (
      _w: string,
      _a: string,
      _k: string,
      _id: string,
      cancel = false,
      signal?: AbortSignal,
    ) => {
      if (cancel) {
        cancelled = true;
        expect(signal?.aborted).toBe(false);
      }
      return {
        workspaceId: input.workspaceId,
        action: input.action,
        key: input.key,
        id: input.id,
        status: "queued",
        attempts: 0,
        validatedItems: 0,
        expiresAt: "2026-10-17T00:00:00.000Z",
        error: null,
        manifest: null,
      };
    },
  };
  await expect(prepareOperationDownload(api, input)).rejects.toThrow(
    "operation_preparation_timeout",
  );
  expect(cancelled).toBe(true);
});
