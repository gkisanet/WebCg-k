import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  documentApiOperations,
  OPERATION_RESULT_CHUNK_BYTES,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { sha256 } from "../../apps/api/src/asset-files";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { createPool } from "../../apps/api/src/db";
import { registerDocumentContract } from "../../apps/api/src/document-contract";
import { documentOpenApi } from "../../apps/api/src/document-openapi";
import { downloadDocument } from "../../apps/mcp/src/document-download";

it("registers exactly the documented authenticated routes and detects missing/unlisted handlers", async () => {
  const pool = createPool("postgresql://unused:unused@127.0.0.1:1/unused");
  const app = createApi({ pool, authenticate: async () => null });
  try {
    await app.ready();
    const spec = JSON.parse(
      await readFile(
        new URL("../../docs/v2/document.openapi.json", import.meta.url),
        "utf8",
      ),
    );
    expect(documentOpenApi()).toEqual(spec);
    for (const op of documentApiOperations)
      expect(
        app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
      ).toBe(true);
    const other = createApi({ pool, authenticate: async () => null });
    expect(() =>
      other.get(
        "/api/v2/workspaces/:workspaceId/document-transfers/hidden",
        () => ({}),
      ),
    ).toThrow("undocumented_document_route");
    await other.close();
    const missing = createApi({ pool, authenticate: async () => null });
    registerDocumentContract(missing);
    await expect(missing.ready()).rejects.toThrow(
      "unregistered_document_contract",
    );
    await missing.close();
  } finally {
    await app.close();
    await pool.end();
  }
});
it("validates identity, limits, bytes and cancellation before publishing an exclusive file", async () => {
  const root = await mkdtemp(join(tmpdir(), "webcg-doc-client-"));
  const input = {
    workspaceId: "space",
    kind: "playout-project" as const,
    id: "project",
    revision: 2,
    output: join(root, "result.json"),
  };
  const bytes = Buffer.from('{"title":"한글😀"}');
  const { output: _output, ...identity } = input;
  const metadata = {
    ...identity,
    sha256: sha256(bytes),
    byteLength: bytes.length,
  };
  let alter: (value: Record<string, unknown>) => unknown = (v) => v;
  const api = {
    get: async (_w: string, segments: string[]) =>
      alter(
        segments.at(-1) === "chunks"
          ? {
              ...metadata,
              encoding: "base64",
              offset: 0,
              nextOffset: null,
              data: bytes.toString("base64"),
            }
          : {
              ...metadata,
              encoding: "canonical-json-utf8",
              chunkBytes: OPERATION_RESULT_CHUNK_BYTES,
            },
      ),
  };
  try {
    for (const change of [
      (v: Record<string, unknown>) => ({ ...v, workspaceId: "other" }),
      (v: Record<string, unknown>) => ("data" in v ? { ...v, revision: 3 } : v),
      (v: Record<string, unknown>) => ("data" in v ? { ...v, offset: 1 } : v),
      (v: Record<string, unknown>) =>
        "data" in v ? { ...v, nextOffset: v.byteLength } : v,
      (v: Record<string, unknown>) =>
        "data" in v
          ? { ...v, data: Buffer.alloc(bytes.length).toString("base64") }
          : v,
    ]) {
      alter = change;
      await expect(downloadDocument(api, input)).rejects.toThrow();
      expect(await readdir(root)).toEqual([]);
    }
    alter = (v) => v;
    await expect(
      downloadDocument(api, { ...input, maxBytes: 1 }),
    ).rejects.toThrow("response_too_large");
    const abort = new AbortController();
    alter = (v) => {
      if ("data" in v) abort.abort();
      return v;
    };
    await expect(downloadDocument(api, input, abort.signal)).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
    alter = (v) => v;
    expect((await downloadDocument(api, input)).status).toBe("downloaded");
    expect(await readFile(input.output)).toEqual(bytes);
    await writeFile(input.output, "existing");
    await expect(downloadDocument(api, input)).rejects.toThrow("output_exists");
    expect(await readFile(input.output, "utf8")).toBe("existing");
    expect(await readdir(root)).toEqual(["result.json"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
