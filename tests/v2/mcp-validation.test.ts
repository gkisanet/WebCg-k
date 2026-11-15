import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, expect, it } from "vitest";
import { WebCgApi } from "../../apps/mcp/src/api-client";
import { createWebCgMcp } from "../../apps/mcp/src/server";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function connect(mode: "ok" | "lost" | "mismatch") {
  const paths: string[] = [];
  const result = {
    id: "request-1",
    workspaceId: "allowed",
    sourceId: "draft",
    sourceRevision: 2,
    programId: null,
    candidateDigest: "a".repeat(64),
    method: "html-lifecycle-v1",
    runtimeVersion: 1,
    status: "pending",
    diagnostics: [],
    previewPath: null,
  };
  const api = new WebCgApi(
    {
      apiOrigin: "https://api.example.test",
      credentialFile: "/unused",
      workspaceIds: ["allowed"],
      allowLocalHttp: false,
    },
    async (input, init) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      if (path === "/api/v2/session")
        return Response.json({
          actorId: "editor",
          workspaces: [],
          nextCursor: null,
        });
      if (init?.method === "POST") {
        expect(path).toBe(
          "/api/v2/workspaces/allowed/catalog/html/draft/validations",
        );
        expect(JSON.parse(String(init.body))).toEqual({
          requestId: "request-1",
          expectedRevision: 2,
          programId: null,
        });
        if (mode === "lost") throw new Error("secret-token");
      } else
        expect(path).toBe(
          "/api/v2/workspaces/allowed/html-validations/request-1",
        );
      return Response.json({
        ...result,
        ...(mode === "mismatch" ? { workspaceId: "other" } : {}),
      });
    },
    async () => ({
      version: 1,
      apiOrigin: "https://api.example.test",
      actorId: "editor",
      accessToken: "secret-token",
      expiresAt: Date.now() + 60000,
    }),
  );
  const server = createWebCgMcp(api),
    client = new Client({ name: "validation-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  cleanup.push(async () => {
    await client.close();
    await server.close();
  });
  return { client, paths };
}
it("starts an explicit validation job and reads its persisted identity without publishing", async () => {
  const { client, paths } = await connect("ok");
  const tools = (await client.listTools()).tools;
  expect(
    tools.find((t) => t.name === "webcg_validate_html_draft")?.annotations,
  ).toMatchObject({
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
  });
  expect(
    (
      await client.callTool({
        name: "webcg_validate_html_draft",
        arguments: {
          workspaceId: "allowed",
          id: "draft",
          requestId: "request-1",
          expectedRevision: 2,
          programId: null,
        },
      })
    ).isError,
  ).toBeUndefined();
  expect(
    (
      await client.callTool({
        name: "webcg_get_html_validation",
        arguments: { workspaceId: "allowed", requestId: "request-1" },
      })
    ).isError,
  ).toBeUndefined();
  expect(paths.some((p) => p.includes("publications"))).toBe(false);
});
it("uses validation-specific recovery after a lost start response without leaking secrets", async () => {
  const { client } = await connect("lost");
  const result = JSON.stringify(
    await client.callTool({
      name: "webcg_validate_html_draft",
      arguments: {
        workspaceId: "allowed",
        id: "draft",
        requestId: "request-1",
        expectedRevision: 2,
        programId: null,
      },
    }),
  );
  expect(result).toContain("validation_outcome_unknown");
  expect(result).toContain("webcg_get_html_validation");
  expect(result).not.toContain("secret-token");
});
it("rejects a validation result from a mismatched workspace", async () => {
  const { client } = await connect("mismatch");
  expect(
    (
      await client.callTool({
        name: "webcg_get_html_validation",
        arguments: { workspaceId: "allowed", requestId: "request-1" },
      })
    ).isError,
  ).toBe(true);
});
