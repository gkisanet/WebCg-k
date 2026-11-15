import { afterEach, expect, it, vi } from "vitest";
import { accountRequest } from "../../apps/studio/src/services/account";
import type { StudioSession } from "../../apps/studio/src/services/session";

function fixture() {
  let ownerId = "owner-a",
    phase = "ready";
  const lock = vi.fn(() => {
    phase = "reauth";
  });
  const session = {
    snapshot: () => ({ ownerId, phase }),
    accessToken: async () => "verified-token",
    lock,
  } as unknown as StudioSession;
  return {
    session,
    lock,
    switch: () => {
      ownerId = "owner-b";
    },
    expire: () => {
      phase = "reauth";
    },
  };
}
afterEach(() => vi.unstubAllGlobals());
it("never dispatches an onboarding command for a different or locked actor", async () => {
  const f = fixture(),
    fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await expect(
    accountRequest(f.session, "owner-b", "/workspaces", {}, "fixed-key"),
  ).rejects.toMatchObject({ code: "session" });
  f.expire();
  await expect(
    accountRequest(f.session, "owner-a", "/workspaces", {}, "fixed-key"),
  ).rejects.toMatchObject({ code: "session" });
  expect(fetcher).not.toHaveBeenCalled();
});
it("discards a late successful response after switching identities", async () => {
  const f = fixture();
  let finish!: (r: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((r) => {
          finish = r;
        }),
    ),
  );
  const pending = accountRequest(
    f.session,
    "owner-a",
    "/workspaces",
    { name: "private" },
    "fixed-key",
  );
  await Promise.resolve();
  f.switch();
  finish(Response.json({ workspaceId: "private" }));
  await expect(pending).rejects.toMatchObject({
    code: "session",
    uncertain: true,
  });
});
it("marks response loss as uncertain and reuses the caller's frozen key and body", async () => {
  const f = fixture();
  const fetcher = vi
    .fn()
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce(Response.json({ workspaceId: "created" }));
  vi.stubGlobal("fetch", fetcher);
  const body = { name: "news", outlet: "channel", jobRole: "reporter" };
  await expect(
    accountRequest(f.session, "owner-a", "/workspaces", body, "same-key"),
  ).rejects.toMatchObject({ uncertain: true });
  expect(
    await accountRequest(f.session, "owner-a", "/workspaces", body, "same-key"),
  ).toEqual({ workspaceId: "created" });
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
    body: JSON.stringify(body),
    headers: { "Idempotency-Key": "same-key" },
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
  });
  expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
    body: JSON.stringify(body),
    headers: { "Idempotency-Key": "same-key" },
  });
});
it("locks 401 and distinguishes a definite rejection from ambiguous server failure", async () => {
  const f = fixture();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: "revision_conflict" } },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: "temporarily_unavailable" } },
          { status: 503 },
        ),
      )
      .mockResolvedValueOnce(Response.json({}, { status: 401 })),
  );
  await expect(
    accountRequest(f.session, "owner-a", "/workspaces", {}, "key"),
  ).rejects.toMatchObject({ code: "revision_conflict", uncertain: false });
  await expect(
    accountRequest(f.session, "owner-a", "/workspaces", {}, "key"),
  ).rejects.toMatchObject({ uncertain: true });
  await expect(
    accountRequest(f.session, "owner-a", "/workspaces", {}, "key"),
  ).rejects.toMatchObject({ code: "session", uncertain: true });
  expect(f.lock).toHaveBeenCalledOnce();
});
