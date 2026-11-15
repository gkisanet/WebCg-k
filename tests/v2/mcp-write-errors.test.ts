import { expect, it, vi } from "vitest";
import { WebCgApi } from "../../apps/mcp/src/api-client";

const config = {
  apiOrigin: "https://api.example.test",
  credentialFile: "/unused",
  workspaceIds: ["allowed"],
  allowLocalHttp: false,
};
function api(response: () => Promise<Response>) {
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith("/session"))
      return Response.json({
        actorId: "actor",
        workspaces: [],
        nextCursor: null,
      });
    expect(String(url)).toBe(
      "https://api.example.test/api/v2/workspaces/allowed/catalog/html/draft",
    );
    expect(init?.method).toBe("PUT");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("idempotency-key")).toBe("fixed-key");
    expect(JSON.parse(String(init?.body))).toEqual({ expectedRevision: 1 });
    return response();
  });
  return new WebCgApi(config, fetcher, async () => ({
    version: 1,
    apiOrigin: config.apiOrigin,
    actorId: "actor",
    accessToken: "private-token",
    expiresAt: Date.now() + 60000,
  }));
}
it.each(["network", "malformed", "empty", "oversize", "server_error"])(
  "reports uncertain write outcome for %s without leaking response details",
  async (kind) => {
    const client = api(async () => {
      if (kind === "network") throw new Error("private-token in network error");
      if (kind === "malformed") return new Response("private-token");
      if (kind === "empty") return new Response(null, { status: 204 });
      if (kind === "oversize")
        return new Response("{}", {
          headers: { "content-length": "40000000" },
        });
      return new Response("private-token", { status: 503 });
    });
    await expect(
      client.saveHtml("allowed", "draft", "update", "fixed-key", {
        expectedRevision: 1,
      }),
    ).rejects.toThrow(/^write_outcome_unknown$/);
  },
);
it.each(["revision_conflict", "idempotency_conflict"])(
  "preserves safe %s details",
  async (code) => {
    const client = api(async () =>
      Response.json(
        { error: { code, currentRevision: 7, private: "private-token" } },
        { status: 409 },
      ),
    );
    await expect(
      client.saveHtml("allowed", "draft", "update", "fixed-key", {
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ code, currentRevision: 7 });
  },
);
it("rejects an unconfigured workspace before authenticating or writing", async () => {
  const client = api(async () => {
    throw new Error("must not be called");
  });
  await expect(
    client.saveHtml("other", "draft", "update", "fixed-key", {
      expectedRevision: 1,
    }),
  ).rejects.toThrow("workspace_not_allowed");
});
