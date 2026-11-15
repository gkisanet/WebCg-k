import { chmod, mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readJson, WebCgApi } from "../../apps/mcp/src/api-client";
import {
  configFromEnvironment,
  parseConfig,
  resourceId,
} from "../../apps/mcp/src/config";
import {
  type Credential,
  readCredential,
  saveCredential,
} from "../../apps/mcp/src/credentials";
import { login } from "../../apps/mcp/src/login";
import { createWebCgMcp } from "../../apps/mcp/src/server";
import { workbenchGrid } from "../../apps/studio/src/connected/graphic-editor/graphic-workbench-resources";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { authoringFixture } from "./fixtures/authoring";

const config = parseConfig({
  apiOrigin: "https://api.example.test",
  credentialFile: "/tmp/webcg-test-token",
  workspaceIds: ["workspace-a"],
});
const credential: Credential = {
  version: 1,
  apiOrigin: config.apiOrigin,
  actorId: "editor",
  accessToken: "private-test-token",
  expiresAt: Date.now() + 3600000,
};
const session = {
  actorId: "editor",
  workspaces: [
    { id: "workspace-a", capabilities: ["draft.read"] },
    { id: "hidden", capabilities: [] },
  ],
  nextCursor: null,
};
const mcpGridFixture = {
  id: "grid-a",
  workspaceId: "workspace-a",
  revision: 1,
  updatedAt: "2026-10-15T00:00:00.000Z",
  access: { scope: "workspace" as const, ownerActorId: null },
  value: {
    kind: "grid" as const,
    title: "뉴스 그리드",
    description: "",
    width: 1920,
    height: 1080,
    columns: 2,
    rows: 1,
    safePercent: 5,
  },
};
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function connect(
  responder: (url: URL) => unknown = sessionResponder,
  getCredential = async () => credential,
) {
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${(await getCredential()).accessToken}`,
    );
    const data = responder(new URL(String(input)));
    return data instanceof Response ? data : Response.json(data);
  });
  const server = createWebCgMcp(new WebCgApi(config, fetcher, getCredential));
  const client = new Client({ name: "mcp-test", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  cleanup.push(async () => {
    await client.close();
    await server.close();
  });
  return {
    client,
    fetcher,
    call: (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args }),
  };
}
function sessionResponder(url: URL) {
  if (url.pathname === "/api/v2/session") return session;
  return mcpGridFixture;
}
const textOf = (result: unknown) => JSON.stringify(result);

describe("configuration and credentials", () => {
  it.each([
    "http://example.test",
    "http://localhost:4182",
    "https://user:password@example.test",
    "https://example.test/path",
    "https://example.test?query=1",
  ])("rejects unsafe API origin %s", (apiOrigin) => {
    expect(() =>
      parseConfig({ ...config, apiOrigin, allowLocalHttp: true }),
    ).toThrow("invalid_config");
  });
  it("requires explicit loopback HTTP opt-in and prevents dot path segments", () => {
    expect(() =>
      parseConfig({ ...config, apiOrigin: "http://127.0.0.1:4182" }),
    ).toThrow();
    expect(
      parseConfig({
        ...config,
        apiOrigin: "http://127.0.0.1:4182",
        allowLocalHttp: true,
      }).apiOrigin,
    ).toContain("127.0.0.1");
    expect(resourceId.safeParse("..").success).toBe(false);
  });
  it("disables rehearsal without a configured destination and rejects malformed or cross-workspace configuration", () => {
    const api = new WebCgApi(config);
    expect(() => api.assertRehearsalProject("workspace-a", "project")).toThrow(
      "rehearsal_project_not_allowed",
    );
    expect(() =>
      parseConfig({
        ...config,
        rehearsalProjects: [{ workspaceId: "hidden", projectId: "project" }],
      }),
    ).toThrow("invalid_config");
    expect(() =>
      configFromEnvironment({
        WEBCG_MCP_REHEARSAL_PROJECTS: "private-bad-json",
      }),
    ).toThrow("invalid_config");
    const permitted = new WebCgApi(
      parseConfig({
        ...config,
        rehearsalProjects: [
          { workspaceId: "workspace-a", projectId: "project" },
        ],
      }),
    );
    expect(() =>
      permitted.assertRehearsalProject("workspace-a", "project"),
    ).not.toThrow();
    expect(() =>
      permitted.assertRehearsalProject("workspace-a", "different"),
    ).toThrow("rehearsal_project_not_allowed");
  });
  it("stores only a short-lived credential, checks owner mode, expiry, origin and symlinks", async () => {
    const dir = await mkdtemp(join(tmpdir(), "webcg-mcp-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const local = { ...config, credentialFile: join(dir, "credential.json") };
    await saveCredential(local.credentialFile, credential);
    expect((await stat(local.credentialFile)).mode & 0o777).toBe(0o600);
    expect(await readCredential(local)).toEqual(credential);
    await expect(
      readCredential({ ...local, apiOrigin: "https://other.test" }),
    ).rejects.toThrow("credential_origin_mismatch");
    await chmod(local.credentialFile, 0o644);
    await expect(readCredential(local)).rejects.toThrow(
      "unsafe_credential_file",
    );
    await saveCredential(local.credentialFile, { ...credential, expiresAt: 1 });
    await expect(readCredential(local)).rejects.toThrow("login_required");
    await symlink(local.credentialFile, join(dir, "link"));
    await expect(
      readCredential({ ...local, credentialFile: join(dir, "link") }),
    ).rejects.toThrow("login_required");
  });
  it("login verifies API identity and persists no password or refresh token", async () => {
    const dir = await mkdtemp(join(tmpdir(), "webcg-mcp-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const local = { ...config, credentialFile: join(dir, "credential.json") };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          access_token: credential.accessToken,
          expires_in: 3600,
          refresh_token: "never-store-this",
          user: { id: "editor" },
        }),
      )
      .mockResolvedValueOnce(Response.json(session));
    await login(
      local,
      {
        authOrigin: "https://auth.example.test",
        publicKey: "public-key",
        email: "test@example.test",
        password: "private-password",
      },
      fetcher,
    );
    const saved = await readFile(local.credentialFile, "utf8");
    expect(saved).not.toContain("private-password");
    expect(saved).not.toContain("never-store-this");
    expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe("error");
  });
  it("rejects a different account login without overwriting a pinned profile credential", async () => {
    const dir = await mkdtemp(join(tmpdir(), "webcg-profile-login-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const local = {
      ...config,
      credentialFile: join(dir, "credential.json"),
      expectedActorId: "editor",
    };
    await saveCredential(local.credentialFile, credential);
    const previous = await readFile(local.credentialFile, "utf8");
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          access_token: "other-private-token",
          expires_in: 3600,
          user: { id: "other" },
        }),
      )
      .mockResolvedValueOnce(Response.json({ ...session, actorId: "other" }));
    await expect(
      login(
        local,
        {
          authOrigin: "https://auth.example.test",
          publicKey: "public-key",
          email: "other@example.test",
          password: "private-password",
        },
        fetcher,
      ),
    ).rejects.toThrow("account_mismatch");
    expect(await readFile(local.credentialFile, "utf8")).toBe(previous);
  });
});

describe("MCP SDK tool calls", () => {
  it("preserves the result transfer conflict code without exposing upstream details", async () => {
    const api = new WebCgApi(
      config,
      async (input) =>
        new URL(String(input)).pathname === "/api/v2/session"
          ? Response.json(session)
          : Response.json(
              {
                error: { code: "operation_result_changed", detail: "private" },
              },
              { status: 409 },
            ),
      async () => credential,
    );
    await expect(
      api.get("workspace-a", [
        "operations",
        "cuesheet.items.save",
        "key",
        "result",
        "chunks",
      ]),
    ).rejects.toMatchObject({
      code: "operation_result_changed",
      message: "operation_result_changed",
    });
  });
  it("returns HTML field keys, stable IDs and defaults but no source code", async () => {
    const document = createHtmlDocument();
    document.html = "<p>source-only-marker</p>";
    document.fields = [
      { id: "stable-title", key: "headline", label: "제목", type: "text" },
    ];
    document.values = { headline: "기본 문구" };
    const publication = {
      id: "html-a",
      workspaceId: "workspace-a",
      revision: 2,
      sourceVersion: 3,
      programId: null,
      title: "HTML",
      document,
      createdAt: "2026-10-15T00:00:00.000Z",
    };
    const { call } = await connect((url) =>
      url.pathname === "/api/v2/session" ? session : publication,
    );
    const result = await call("webcg_get_graphic_contract", {
      workspaceId: "workspace-a",
      kind: "html",
      id: "html-a",
      revision: 2,
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      data: { fields: document.fields, defaults: { headline: "기본 문구" } },
    });
    expect(textOf(result)).not.toContain("source-only-marker");
    expect(
      (
        await call("webcg_get_graphic_contract", {
          workspaceId: "workspace-a",
          kind: "html",
          id: "html-a",
          revision: 1,
        })
      ).isError,
    ).toBe(true);
  });
  it("preserves the next cursor when the allowed workspace is on a later session page", async () => {
    const { call } = await connect((url) => ({
      ...session,
      workspaces: url.searchParams.has("after")
        ? session.workspaces
        : [session.workspaces[1]],
      nextCursor: url.searchParams.has("after") ? null : "hidden",
    }));
    expect((await call("webcg_get_context")).structuredContent).toMatchObject({
      data: { workspaces: [], nextCursor: "hidden" },
    });
    expect(
      (await call("webcg_get_context", { after: "hidden" })).structuredContent,
    ).toMatchObject({
      data: { workspaces: [session.workspaces[0]], nextCursor: null },
    });
  });
  it("does not leak malformed upstream content or network errors", async () => {
    const { call } = await connect(
      () => new Response("private-upstream-token", { status: 200 }),
    );
    const result = await call("webcg_get_context");
    expect(result.isError).toBe(true);
    expect(textOf(result)).not.toContain("private-upstream-token");
    const api = new WebCgApi(
      config,
      async () => {
        throw new Error("private-network-token");
      },
      async () => credential,
    );
    await expect(api.context()).rejects.toThrow("api_unavailable");
  });
  it("bounds response bodies even without content-length", async () => {
    await expect(readJson(new Response("0123456789"), 5)).rejects.toThrow(
      "response_too_large",
    );
    await expect(
      readJson(new Response("{}", { headers: { "content-length": "999" } }), 5),
    ).rejects.toThrow("response_too_large");
  });
  it("discovers eighteen read tools and fifteen explicit write tools and filters session workspaces", async () => {
    const { client, call } = await connect();
    const { tools } = await client.listTools();
    expect(
      tools.find((tool) => tool.name === "webcg_resume_automation_run")
        ?.annotations,
    ).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    expect(tools).toHaveLength(33);
    expect(tools.filter((tool) => tool.annotations?.readOnlyHint)).toHaveLength(
      18,
    );
    expect(
      tools.find((tool) => tool.name === "webcg_save_html_draft")?.annotations
        ?.destructiveHint,
    ).toBe(true);
    const result = await call("webcg_get_context");
    expect(textOf(result)).toContain("workspace-a");
    expect(textOf(result)).not.toContain("hidden");
    expect(textOf(result)).not.toContain(credential.accessToken);
  });
  it("preserves API cursors, filters, list shape and kind separation", async () => {
    const { call, fetcher } = await connect((url) =>
      url.pathname === "/api/v2/session"
        ? session
        : url.pathname.endsWith("/grid")
          ? {
              items: [{ ...mcpGridFixture, ...mcpGridFixture.value }],
              nextCursor: "cursor-1",
            }
          : { items: [], nextCursor: null },
    );
    expect(
      textOf(
        await call("webcg_list_grids", {
          workspaceId: "workspace-a",
          after: "a & b",
          limit: 1,
        }),
      ),
    ).toContain("cursor-1");
    expect(
      new URL(String(fetcher.mock.calls.at(-1)?.[0])).searchParams.get("after"),
    ).toBe("a & b");
    for (const kind of ["native", "html"]) {
      await call("webcg_list_graphics", {
        workspaceId: "workspace-a",
        kind,
        q: "뉴스",
        programId: "weekend",
      });
      expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain(
        kind === "html" ? "html-publications" : "/publications",
      );
    }
  });
  it("matches Studio legacy geometry and checks revision and selection", async () => {
    const { call } = await connect();
    const studio = workbenchGrid(mcpGridFixture, {
      workspaceId: "workspace-a",
      ownerId: "editor",
    }).grid;
    if (studio.root.kind !== "layout") throw new Error("expected layout");
    const result = await call("webcg_get_grid_context", {
      workspaceId: "workspace-a",
      gridId: "grid-a",
    });
    expect(result.structuredContent).toMatchObject({
      data: { cells: studio.root.cells },
    });
    for (const input of [
      { expectedRevision: 2 },
      { selectedIds: ["missing"] },
      { selectedIds: ["row-1-column-1", "row-1-column-1"] },
    ]) {
      expect(
        (
          await call("webcg_get_grid_context", {
            workspaceId: "workspace-a",
            gridId: "grid-a",
            ...input,
          })
        ).isError,
      ).toBe(true);
    }
  });
  it("returns native contract without full scene or asset URLs", async () => {
    const publication = authoringFixture().publication;
    const { call } = await connect((url) =>
      url.pathname === "/api/v2/session" ? session : publication,
    );
    const result = await call("webcg_get_graphic_contract", {
      workspaceId: "workspace-a",
      kind: "native",
      id: publication.definition.id,
      revision: publication.definition.revision,
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      data: { fields: publication.definition.base.fields },
    });
    expect(textOf(result)).not.toContain('"elements"');
    expect(textOf(result)).not.toContain('"url"');
  });
  it("rejects extra inputs before HTTP and disallowed workspaces without a request", async () => {
    const { call, fetcher } = await connect();
    expect(
      (
        await call("webcg_list_grids", {
          workspaceId: "workspace-a",
          url: "https://evil.test",
        })
      ).isError,
    ).toBe(true);
    expect(
      (await call("webcg_list_grids", { workspaceId: "hidden" })).isError,
    ).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([
    [401, "login_required"],
    [403, "forbidden"],
    [404, "not_found"],
    [500, "api_unavailable"],
  ])("sanitizes HTTP %i into %s", async (status, code) => {
    const { call } = await connect(
      () =>
        new Response(`secret ${credential.accessToken}`, {
          status: Number(status),
        }),
    );
    const result = await call("webcg_get_context");
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(code);
    expect(textOf(result)).not.toContain(credential.accessToken);
  });
  it("pins the verified actor and requires restart after account change", async () => {
    let actorId = "editor";
    const { call } = await connect(
      () => ({ ...session, actorId }),
      async () => ({ ...credential, actorId }),
    );
    await call("webcg_get_context");
    actorId = "someone-else";
    expect(textOf(await call("webcg_get_context"))).toContain(
      "account_changed_restart_required",
    );
  });
});
