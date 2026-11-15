import { createHash } from "node:crypto";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import {
  automationRunSchema,
  createPlayoutLease,
  createPlayoutOutputSnapshot,
  playoutExecutionSessionSchema,
  playoutOutputSnapshotKey,
} from "@webcg/contracts";
import { expect, it, vi } from "vitest";
import { WebCgApi } from "../../apps/mcp/src/api-client";
import { createWebCgMcp } from "../../apps/mcp/src/server";
import { nativeMotionSessionFixture } from "./fixtures/native-motion-session";

function fixture() {
  const { project, sequence } = nativeMotionSessionFixture();
  const snapshot = createPlayoutOutputSnapshot({
    workspaceId: project.workspaceId,
    projectId: project.id,
    profile: "hd",
  });
  const hash = createHash("sha256")
    .update(playoutOutputSnapshotKey(snapshot))
    .digest("hex");
  const rehearsal = playoutExecutionSessionSchema.parse({
    identity: {
      workspaceId: project.workspaceId,
      projectId: project.id,
      runId: "execution-run",
      sessionId: "rehearsal-session",
      outputId: "rehearsal-output",
      kind: "rehearsal",
      profile: "hd",
      bindingRevision: 1,
    },
    revision: 1,
    sequence: 0,
    progress: 0,
    lease: createPlayoutLease(),
    armedSequence: { id: sequence.id, revision: 1, projectRevision: 1 },
    desired: { hash, snapshot },
    observed: {
      hash,
      snapshot,
      sequence: 0,
      bootId: null,
      confirmedAtMs: null,
    },
    renderer: null,
    pendingCommandId: null,
    reconciliationRequired: false,
    createdAtMs: 1,
  });
  const live = structuredClone(rehearsal);
  live.identity.kind = "live";
  live.identity.sessionId = "live-session";
  live.identity.outputId = "live-output";
  const run = automationRunSchema.parse({
    id: "automation-run",
    workspaceId: project.workspaceId,
    actorId: "editor",
    recipe: { id: "recipe", revision: 1 },
    roundId: "round",
    cuesheetId: project.source.cuesheetId,
    projectId: project.id,
    itemId: "item",
    title: "MCP regression",
    inputs: {},
    inputHash: "a".repeat(64),
    publication: { id: "publication", revision: 1 },
    validationId: null,
    status: "prepared",
    steps: ["cuesheet.create", "playout.create"].map((action) => ({
      action,
      operationKey: action,
      requestHash: null,
      status: "committed",
      result: { id: action, revision: 1 },
    })),
    error: null,
    leaseUntil: null,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  });
  return { project, run, rehearsal, live };
}

it.each(["both", "reversed", "live-only", "rehearsal-only", "empty"])(
  "reads rehearsal context through MCP for %s sessions without exposing live output",
  async (mode) => {
    const f = fixture();
    const sessions =
      mode === "both"
        ? [f.rehearsal, f.live]
        : mode === "reversed"
          ? [f.live, f.rehearsal]
          : mode === "live-only"
            ? [f.live]
            : mode === "rehearsal-only"
              ? [f.rehearsal]
              : [];
    await withClient(f, sessions, async (client) => {
      const result = await client.callTool({
        name: "webcg_get_rehearsal_context",
        arguments: { workspaceId: f.project.workspaceId, runId: f.run.id },
      });
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toMatchObject({
        data: {
          runId: f.run.id,
          sessions: sessions.includes(f.rehearsal)
            ? [{ identity: { sessionId: f.rehearsal.identity.sessionId } }]
            : [],
        },
      });
      expect(JSON.stringify(result)).not.toContain("live-session");
    });
  },
);

it.each(["foreign-workspace", "foreign-project", "duplicate-mode"])(
  "rejects %s sessions even when they would be filtered out",
  async (mode) => {
    const f = fixture();
    if (mode === "foreign-workspace") f.live.identity.workspaceId = "other";
    if (mode === "foreign-project") f.live.identity.projectId = "other";
    if (mode === "duplicate-mode") f.live.identity.kind = "rehearsal";
    await withClient(f, [f.rehearsal, f.live], async (client) => {
      const result = await client.callTool({
        name: "webcg_get_rehearsal_context",
        arguments: { workspaceId: f.project.workspaceId, runId: f.run.id },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain("invalid_response");
    });
  },
);

it("rejects live session creation before making any API request", async () => {
  const f = fixture();
  await withClient(f, [], async (client, fetcher) => {
    const result = await client.callTool({
      name: "webcg_open_rehearsal",
      arguments: {
        workspaceId: f.project.workspaceId,
        runId: f.run.id,
        operationKey: "open-live-rejected",
        request: { expectedRevision: 1, profile: "hd", kind: "live" },
      },
    });
    expect(result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

async function withClient(
  f: ReturnType<typeof fixture>,
  sessions: ReturnType<typeof fixture>["rehearsal"][],
  check: (
    client: Client,
    fetcher: ReturnType<typeof vi.fn<typeof fetch>>,
  ) => Promise<void>,
) {
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    expect(init?.method).toBe("GET");
    const path = new URL(String(input)).pathname;
    if (path === "/api/v2/session")
      return Response.json({
        actorId: "editor",
        workspaces: [],
        nextCursor: null,
      });
    if (path.endsWith("/rehearsal-operations"))
      return Response.json({ items: [], nextCursor: null });
    if (path.endsWith(`/runs/${f.run.id}`)) return Response.json(f.run);
    if (path.endsWith("/sessions"))
      return Response.json({ sessions, serverNowMs: 100 });
    if (path.endsWith(`/playout-projects/${f.project.id}`))
      return Response.json({ project: f.project, conversionRequired: false });
    throw new Error("unexpected fixture route");
  });
  const apiOrigin = "https://fixture.test";
  const api = new WebCgApi(
    {
      apiOrigin,
      credentialFile: "/unused",
      workspaceIds: [f.project.workspaceId],
      allowLocalHttp: false,
      rehearsalProjects: [
        { workspaceId: f.project.workspaceId, projectId: f.project.id },
      ],
    },
    fetcher,
    async () => ({
      version: 1,
      apiOrigin,
      actorId: "editor",
      accessToken: "fixture-token",
      expiresAt: Date.now() + 60000,
    }),
  );
  const server = createWebCgMcp(api);
  const client = new Client({ name: "rehearsal-regression", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    await check(client, fetcher);
  } finally {
    await client.close();
    await server.close();
  }
}
