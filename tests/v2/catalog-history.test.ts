import { expect, it, vi } from "vitest";
import { catalogShares } from "../../apps/studio/src/services/catalog-history";

const copy = (revision: number) => ({
  id: `copy-${revision}`,
  workspaceId: "workspace",
  revision: 1,
  value: {
    kind: "grid",
    title: "격자",
    description: "",
    width: 1920,
    height: 1080,
    columns: 12,
    rows: 8,
    safePercent: 5,
  },
  access: { scope: "workspace", ownerActorId: "editor" },
  updatedAt: "2026-10-16T00:00:00.000Z",
  sharedFrom: { id: "source", revision },
});
function fixture(pages: unknown[]) {
  const called = vi.fn(async () => pages.shift());
  const api = {
    workspace: "workspace",
    request: async <T>(path: string, init?: RequestInit) => {
      requests.push({ path, signal: init?.signal });
      return (await called()) as T;
    },
  };
  const requests: { path: string; signal: AbortSignal | null | undefined }[] =
    [];
  return { api, called, requests };
}
it("continues short pages with the original upper bound and preserves ascending order", async () => {
  const f = fixture([
    { items: [copy(1)], nextCursor: 1, throughRevision: 3 },
    { items: [copy(2), copy(3)], nextCursor: null, throughRevision: 3 },
  ]);
  const signal = new AbortController().signal;
  expect(
    (await catalogShares(f.api, "grid", "source", signal)).map(
      (x) => x.sharedFrom?.revision,
    ),
  ).toEqual([1, 2, 3]);
  expect(f.requests).toEqual([
    { path: "/catalog/grid/source/shares/page?limit=100&after=0", signal },
    {
      path: "/catalog/grid/source/shares/page?limit=100&after=1&through=3",
      signal,
    },
  ]);
});
it("rejects malformed continuation and scope instead of returning partial history", async () => {
  for (const page of [
    { items: [copy(2)], nextCursor: null, throughRevision: 3 },
    { items: [copy(2)], nextCursor: null, throughRevision: 4 },
    { items: [copy(1)], nextCursor: null, throughRevision: 3 },
    { items: [], nextCursor: 1, throughRevision: 3 },
    { items: [copy(2)], nextCursor: 1, throughRevision: 3 },
    { items: [copy(4)], nextCursor: null, throughRevision: 3 },
    {
      items: [{ ...copy(2), workspaceId: "other" }],
      nextCursor: null,
      throughRevision: 3,
    },
    {
      items: [{ ...copy(2), sharedFrom: { id: "other", revision: 2 } }],
      nextCursor: null,
      throughRevision: 3,
    },
    {
      items: [{ ...copy(2), revision: 2 }],
      nextCursor: null,
      throughRevision: 3,
    },
  ]) {
    const f = fixture([
      { items: [copy(1)], nextCursor: 1, throughRevision: 3 },
      page,
    ]);
    await expect(
      catalogShares(f.api, "grid", "source", new AbortController().signal),
    ).rejects.toThrow("invalid_response");
  }
});
it("propagates later-page failure and cancellation without a partial success", async () => {
  const f = fixture([{ items: [copy(1)], nextCursor: 1, throughRevision: 3 }]);
  f.called.mockImplementationOnce(async () => ({
    items: [copy(1)],
    nextCursor: 1,
    throughRevision: 3,
  }));
  f.called.mockRejectedValueOnce(Error("forbidden"));
  await expect(
    catalogShares(f.api, "grid", "source", new AbortController().signal),
  ).rejects.toThrow("forbidden");
  const abort = new AbortController();
  const cancelled = fixture([]);
  cancelled.called.mockImplementationOnce(async () => {
    abort.abort();
    return { items: [copy(1)], nextCursor: 1, throughRevision: 3 };
  });
  await expect(
    catalogShares(cancelled.api, "grid", "source", abort.signal),
  ).rejects.toThrow();
  expect(cancelled.called).toHaveBeenCalledTimes(1);
  const never = fixture([]);
  await expect(
    catalogShares(never.api, "grid", "source", abort.signal),
  ).rejects.toThrow();
  expect(never.called).not.toHaveBeenCalled();
});
