import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { expect, it, vi } from "vitest";
import { WebCgApi } from "../../apps/mcp/src/api-client";
import { parseConfig } from "../../apps/mcp/src/config";
import { createWebCgMcp } from "../../apps/mcp/src/server";
import {
  activateSetupEntry,
  makeSetupEntry,
  withToolset,
} from "../../apps/mcp/src/setup";
import { setupOptions } from "../../apps/mcp/src/setup-options";

const config = {
  apiOrigin: "https://fixture.test",
  credentialFile: "/unused",
  workspaceIds: ["disaster", "automation"],
};
const member = (id: string) => ({ id, capabilities: ["draft.read"] });
const credential = async () => ({
  version: 1 as const,
  apiOrigin: config.apiOrigin,
  actorId: "actor",
  accessToken: "fixture",
  expiresAt: Date.now() + 60000,
});

it("finds the only allowed workspace on a later membership page", async () => {
  const fetcher = vi.fn<typeof fetch>(async (input) =>
    Response.json({
      actorId: "actor",
      workspaces: String(input).includes("after=")
        ? [member("disaster")]
        : [member("hidden")],
      nextCursor: String(input).includes("after=") ? null : "hidden",
    }),
  );
  const api = new WebCgApi(parseConfig(config), fetcher, credential);
  expect(await api.resolveWorkspace()).toBe("disaster");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("asks for selection instead of picking the first of multiple workspaces", async () => {
  const api = new WebCgApi(
    parseConfig(config),
    async () =>
      Response.json({
        actorId: "actor",
        workspaces: config.workspaceIds.map(member),
        nextCursor: null,
      }),
    credential,
  );
  await expect(api.resolveWorkspace()).rejects.toThrow(
    "workspace_selection_required",
  );
});

it("selects the default but refuses to fall back after its membership is revoked", async () => {
  let workspaces = config.workspaceIds.map(member);
  const api = new WebCgApi(
    parseConfig({ ...config, defaultWorkspaceId: "automation" }),
    async () =>
      Response.json({ actorId: "actor", workspaces, nextCursor: null }),
    credential,
  );
  expect(await api.resolveWorkspace()).toBe("automation");
  workspaces = [member("disaster")];
  await expect(api.resolveWorkspace()).rejects.toThrow(
    "default_workspace_unavailable",
  );
});

it("refuses an account mismatch even on the first request", async () => {
  const api = new WebCgApi(
    parseConfig({ ...config, expectedActorId: "dedicated-actor" }),
    async () =>
      Response.json({
        actorId: "actor",
        workspaces: [member("disaster")],
        nextCursor: null,
      }),
    credential,
  );
  await expect(api.resolveWorkspace()).rejects.toThrow("account_mismatch");
});

it("rejects a default outside the allowed workspaces", () => {
  expect(() =>
    parseConfig({ ...config, defaultWorkspaceId: "hidden" }),
  ).toThrow("invalid_config");
});

it("does not select memberships lacking read access or loop forever on repeated cursors", async () => {
  let repeat = false;
  const api = new WebCgApi(
    parseConfig(config),
    async () =>
      Response.json({
        actorId: "actor",
        workspaces: [{ id: "disaster", capabilities: [] }],
        nextCursor: repeat ? "same" : null,
      }),
    credential,
  );
  await expect(api.resolveWorkspace()).rejects.toThrow("workspace_unavailable");
  repeat = true;
  await expect(api.resolveWorkspace()).rejects.toThrow("invalid_response");
});

it("accepts natural tool calls without a workspace and preserves explicit targets", async () => {
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    return Response.json(
      url.pathname === "/api/v2/session"
        ? {
            actorId: "actor",
            workspaces: [member("disaster")],
            nextCursor: null,
          }
        : { items: [], nextCursor: null },
    );
  });
  const server = createWebCgMcp(
    new WebCgApi(parseConfig(config), fetcher, credential),
  );
  const client = new Client({ name: "workspace-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  try {
    const tools = (await client.listTools()).tools;
    for (const tool of tools)
      expect(tool.inputSchema.required ?? []).not.toContain("workspaceId");
    expect(
      (await client.callTool({ name: "webcg_list_grids", arguments: {} }))
        .isError,
    ).toBeUndefined();
    expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain(
      "/workspaces/disaster/",
    );
    const before = fetcher.mock.calls.length;
    expect(
      (
        await client.callTool({
          name: "webcg_list_grids",
          arguments: { workspaceId: "hidden" },
        })
      ).isError,
    ).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(before);
    expect(
      (
        await client.callTool({
          name: "webcg_list_grids",
          arguments: { workspaceId: "automation" },
        })
      ).isError,
    ).toBeUndefined();
    expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain(
      "/workspaces/automation/",
    );
    const invalidBefore = fetcher.mock.calls.length;
    expect(
      (
        await client.callTool({
          name: "webcg_list_grids",
          arguments: { unexpected: true },
        })
      ).isError,
    ).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(invalidBefore);
  } finally {
    await client.close();
    await server.close();
  }
});

it("separates named profiles and rejects traversal or conflicting modes", () => {
  const disaster = setupOptions("/repo", ["--profile", "disaster", "--login"]);
  const automation = setupOptions("/repo", [
    "--check",
    "--profile",
    "automation",
  ]);
  expect(disaster.credentialFile).toBe("/repo/.local/mcp/disaster.json");
  expect(automation.credentialFile).toBe("/repo/.local/mcp/automation.json");
  expect(disaster.configFile).not.toBe(automation.configFile);
  expect(setupOptions("/repo", []).configFile).toBe(
    "/repo/.agents/mcp_config.json",
  );
  for (const args of [
    ["--profile", "../bad"],
    ["--profile"],
    ["--login", "--check"],
    ["--activate"],
    ["--toolset", "unknown"],
    ["--toolset"],
    ["--toolset", "basic", "--toolset", "full"],
    ["--workspace"],
    ["--workspace", "--check"],
  ])
    expect(() => setupOptions("/repo", args)).toThrow();
});

it("keeps the source login profile while installing in a different workspace", () => {
  const options = setupOptions("/source", [
    "--profile",
    "automation",
    "--activate",
    "--toolset",
    "basic",
    "--workspace",
    "/target with spaces",
  ]);
  expect(options.configFile).toBe(
    "/source/.local/mcp/profiles/automation.json",
  );
  expect(options.workspaceRoot).toBe("/target with spaces");
  expect(options.toolset).toBe("basic");
});

it("switches identity without inheriting old credentials or dropping tool restrictions", () => {
  const previous = makeSetupEntry("/repo", {
    WEBCG_MCP_API_ORIGIN: config.apiOrigin,
    WEBCG_MCP_CREDENTIAL_FILE: "/old/credential",
    WEBCG_MCP_WORKSPACE_IDS: "old",
    WEBCG_MCP_EXPECTED_ACTOR_ID: "old-actor",
  });
  previous.disabledTools = ["webcg_execute_rehearsal"];
  previous.enabledTools = ["webcg_list_grids", "webcg_get_context"];
  previous.disabled = false;
  const next = makeSetupEntry("/repo", {
    WEBCG_MCP_API_ORIGIN: config.apiOrigin,
    WEBCG_MCP_CREDENTIAL_FILE: "/new/credential",
    WEBCG_MCP_WORKSPACE_IDS: "disaster",
    WEBCG_MCP_EXPECTED_ACTOR_ID: "new-actor",
  });
  next.disabledTools = ["webcg_save_html_draft"];
  next.enabledTools = ["webcg_list_grids", "webcg_list_graphics"];
  next.disabled = true;
  const activated = activateSetupEntry(next, previous);
  expect(activated.env).toEqual(next.env);
  expect(activated.disabled).toBe(true);
  expect(activated.disabledTools).toEqual([
    "webcg_execute_rehearsal",
    "webcg_save_html_draft",
  ]);
  expect(activated.enabledTools).toEqual(["webcg_list_grids"]);
  expect(withToolset(activated, "read").env.WEBCG_MCP_TOOLSET).toBe("read");
  expect(withToolset(activated, "full").enabledTools).toEqual([
    "webcg_list_grids",
  ]);
  expect(
    activateSetupEntry({ ...next, enabledTools: [] }, previous).enabledTools,
  ).toEqual([]);
});
