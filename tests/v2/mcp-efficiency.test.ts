import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, expect, it, vi } from "vitest";
import { WebCgApi } from "../../apps/mcp/src/api-client";
import { parseConfig } from "../../apps/mcp/src/config";
import { createWebCgMcp } from "../../apps/mcp/src/server";
import type { Toolset } from "../../apps/mcp/src/toolsets";

const config = {
  apiOrigin: "https://fixture.test",
  credentialFile: "/unused",
  workspaceIds: ["allowed", "second"],
  defaultWorkspaceId: "allowed",
  expectedActorId: "actor",
};
const credential = {
  version: 1 as const,
  apiOrigin: config.apiOrigin,
  actorId: "actor",
  accessToken: "fixture-token",
  expiresAt: Date.now() + 60000,
};
const access = {
  actorId: "actor",
  workspaces: [{ id: "allowed", capabilities: ["draft.read"] }],
  nextCursor: null,
};
const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of close.splice(0)) await stop();
});

async function connect(
  toolset: Toolset,
  fetcher: typeof fetch,
  credentials = async () => credential,
) {
  const api = new WebCgApi(
    parseConfig({ ...config, toolset }),
    fetcher,
    credentials,
  );
  const server = createWebCgMcp(api);
  const client = new Client({ name: "efficiency-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  close.push(async () => {
    await client.close();
    await server.close();
  });
  return { api, client };
}

it("exposes read/basic/full toolsets and rejects hidden writes before touching the API", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const metadata = [];
  for (const toolset of ["read", "basic", "full"] as const) {
    const { client } = await connect(toolset, fetcher);
    const list = await client.listTools();
    metadata.push({
      toolset,
      count: list.tools.length,
      schemaBytes: Buffer.byteLength(JSON.stringify(list)),
    });
    expect(list.tools).toHaveLength({ read: 5, basic: 6, full: 33 }[toolset]);
    if (toolset === "read")
      expect(list.tools.every((tool) => tool.annotations?.readOnlyHint)).toBe(
        true,
      );
    if (toolset !== "full") {
      await expect(
        client.callTool({ name: "webcg_save_html_draft", arguments: {} }),
      ).rejects.toThrow();
      expect(fetcher).not.toHaveBeenCalled();
    } else {
      for (const name of [
        "webcg_get_operation",
        "webcg_get_html_validation",
        "webcg_get_automation_run",
        "webcg_get_rehearsal_result",
      ])
        expect(list.tools.some((tool) => tool.name === name)).toBe(true);
    }
  }
  console.info("WebCG tool discovery", JSON.stringify(metadata));
});

it("uses one session check per default-workspace list call and refreshes permissions on the next call", async () => {
  let membership = access;
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    return Response.json(
      url.pathname === "/api/v2/session"
        ? membership
        : { items: [], nextCursor: null },
    );
  });
  const { client } = await connect("basic", fetcher);
  const call = () =>
    client.callTool({ name: "webcg_list_grids", arguments: {} });
  const first = await call();
  expect(first.isError).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(
    fetcher.mock.calls.filter(
      ([url]) => new URL(String(url)).pathname === "/api/v2/session",
    ),
  ).toHaveLength(1);
  expect(JSON.stringify(first)).toContain('"nextCursor":null');
  await call();
  expect(fetcher).toHaveBeenCalledTimes(4);
  membership = {
    ...access,
    workspaces: [{ id: "second", capabilities: ["draft.read"] }],
  };
  expect(JSON.stringify(await call())).toContain(
    "default_workspace_unavailable",
  );
  expect(fetcher).toHaveBeenCalledTimes(5);
});

it("keeps parallel requests separate and checks a changed token or actor within the same invocation", async () => {
  let current = credential;
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ ...access, actorId: current.actorId }),
  );
  const { api } = await connect("read", fetcher, async () => current);
  await Promise.all([
    api.withRequest(() => api.context()),
    api.withRequest(() => api.context()),
  ]);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await api.withRequest(async () => {
    await api.context();
    await api.context();
    current = { ...credential, accessToken: "refreshed-fixture-token" };
    await api.context();
  });
  expect(fetcher).toHaveBeenCalledTimes(4);
  await expect(
    api.withRequest(async () => {
      await api.context();
      current = {
        ...credential,
        actorId: "different",
        accessToken: "different-fixture-token",
      };
      await api.context();
    }),
  ).rejects.toThrow("account_mismatch");
});

it("still honors resource authorization after the session was checked", async () => {
  const fetcher = vi.fn<typeof fetch>(async (input) =>
    new URL(String(input)).pathname === "/api/v2/session"
      ? Response.json(access)
      : Response.json({ error: { code: "forbidden" } }, { status: 403 }),
  );
  const { client } = await connect("basic", fetcher);
  const result = await client.callTool({
    name: "webcg_list_grids",
    arguments: {},
  });
  expect(JSON.stringify(result)).toContain("forbidden");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("keeps the legacy composite recovery available in the full toolset", async () => {
  const fetcher = vi.fn<typeof fetch>(async (input) =>
    new URL(String(input)).pathname === "/api/v2/session"
      ? Response.json(access)
      : Response.json({}, { status: 500 }),
  );
  const { client } = await connect("full", fetcher);
  const result = await client.callTool({
    name: "webcg_prepare_disaster_demo",
    arguments: {
      workflowId: "45618efc-9669-4fc9-aa45-d7c869b3f760",
      messages: [
        {
          category: "호우",
          region: "서울",
          headline: "예시 안내",
          instruction: "기상 정보를 확인하세요",
        },
      ],
    },
  });
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result)).toContain("write_outcome_unknown");
  expect(JSON.stringify(result)).toContain(
    "webcg_prepare_disaster_demo with the same workflowId",
  );
  expect(JSON.stringify(result)).not.toContain("webcg_get_operation");
});

it("does not fetch a hidden workspace and does not persist session results after a failed call", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(access));
  const { client } = await connect("read", fetcher);
  const hidden = await client.callTool({
    name: "webcg_list_grids",
    arguments: { workspaceId: "hidden" },
  });
  expect(JSON.stringify(hidden)).toContain("workspace_not_allowed");
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockRejectedValueOnce(new Error("offline"));
  expect(
    JSON.stringify(
      await client.callTool({ name: "webcg_list_grids", arguments: {} }),
    ),
  ).toContain("api_unavailable");
  await client.callTool({ name: "webcg_get_context", arguments: {} });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
