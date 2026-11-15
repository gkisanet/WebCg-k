import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { CentralClient } from "../../apps/output-client/src/central";

afterEach(() => vi.restoreAllMocks());

it.each(["rotated", "current-denied", "replacement-denied", "binding-changed"])(
  "reauthenticates an in-flight hint only after its own same-scope grant rotation: %s",
  async (scenario) => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const scope = {
      workspaceId: "workspace",
      clientId: "client",
      bindingRevision: 2,
      projectId: "project",
      sessionId: "session",
      profile: "hd",
    };
    let issued = 0;
    const eventTokens: string[] = [];
    let begin = () => {},
      deny = () => {};
    const began = new Promise<void>((resolve) => {
      begin = resolve;
    });
    const cursor = randomUUID();
    const client = new CentralClient(
      "http://127.0.0.1/api/v2",
      "fixture-registration",
      async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/binding"))
          return Response.json({
            id: scope.clientId,
            workspaceId: scope.workspaceId,
            label: "fixture",
            ownerActorId: "owner",
            outlets: ["1TV"],
            revision: scope.bindingRevision,
            revoked: false,
            expiresAtMs: now + 3_600_000,
            binding: {
              projectId: scope.projectId,
              projectRevision: 1,
              sessionId: scope.sessionId,
              outlet: "1TV",
              profile: scope.profile,
            },
          });
        if (url.pathname.endsWith("/sync-grants"))
          return Response.json({
            token: String(++issued).repeat(43),
            expiresAtMs: now + 90_000,
            scope,
          });
        expect(url.pathname).toBe("/api/v2/output-client/sync/events");
        expect(url.searchParams.get("after")).toBe(cursor);
        const token = new Headers(init?.headers).get("authorization");
        eventTokens.push(token ?? "");
        if (token === `Bearer ${"1".repeat(43)}`)
          return new Promise<Response>((resolve) => {
            deny = () => resolve(new Response(null, { status: 401 }));
            begin();
          });
        return scenario === "replacement-denied"
          ? new Response(null, { status: 401 })
          : Response.json({ scope, cursor, changed: true });
      },
    );
    await client.credential(new AbortController().signal);
    const pending = client.events(cursor, new AbortController().signal, 0);
    await began;
    if (scenario !== "current-denied") {
      now += 31_000;
      if (scenario === "binding-changed") scope.bindingRevision++;
      await client.credential(new AbortController().signal);
    }
    const result =
      scenario === "rotated"
        ? expect(pending).resolves.toMatchObject({ changed: true, scope })
        : expect(pending).rejects.toThrow("unauthenticated");
    deny();
    await result;
    expect(issued).toBe(scenario === "current-denied" ? 1 : 2);
    expect(eventTokens).toEqual(
      ["rotated", "replacement-denied"].includes(scenario)
        ? [`Bearer ${"1".repeat(43)}`, `Bearer ${"2".repeat(43)}`]
        : [`Bearer ${"1".repeat(43)}`],
    );
  },
);
