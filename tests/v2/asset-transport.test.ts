import { expect, it, vi } from "vitest";
import { workspaceAssetFetcher } from "../../apps/studio/src/services/workspace-assets";

it("keeps credentials out of asset URLs/keys and fetches only the scoped API path", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response("bytes"));
  const transport = workspaceAssetFetcher({
    apiOrigin: "https://studio.example.test",
    workspaceId: "방송",
    accessToken: async () => "opaque-token",
    fetch: fetcher,
  });
  const signal = new AbortController().signal;
  await transport(
    `/api/v2/workspaces/${encodeURIComponent("방송")}/assets/image-id/revisions/1/content`,
    { signal },
  );
  expect(fetcher).toHaveBeenCalledWith(expect.any(URL), {
    signal,
    headers: { Authorization: "Bearer opaque-token" },
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
  });
  expect(String(fetcher.mock.calls[0]?.[0])).not.toContain("opaque-token");
});

it.each([
  "https://foreign.example/api/v2/workspaces/ws/assets/a/revisions/1/content",
  "/api/v2/workspaces/other/assets/a/revisions/1/content",
  "/api/v2/workspaces/ws/assets/a/revisions/1/content?redirect=https://foreign.example",
  "/api/v2/workspaces/ws/assets/a/../../elsewhere",
  "https://user:password@studio.example.test/api/v2/workspaces/ws/assets/a/revisions/1/content",
])(
  "rejects untrusted targets before even acquiring a token: %s",
  async (url) => {
    const token = vi.fn(async () => "opaque-token");
    const fetcher = vi.fn<typeof fetch>();
    const transport = workspaceAssetFetcher({
      apiOrigin: "https://studio.example.test",
      workspaceId: "ws",
      accessToken: token,
      fetch: fetcher,
    });
    await expect(
      transport(url, { signal: new AbortController().signal }),
    ).rejects.toThrow("scope mismatch");
    expect(token).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  },
);

it("fails closed without a session and preserves cancellation", async () => {
  const url = "/api/v2/workspaces/ws/assets/a/revisions/1/content";
  const controller = new AbortController();
  const fetcher = vi.fn<typeof fetch>();
  const options = {
    apiOrigin: "https://studio.example.test",
    workspaceId: "ws",
    fetch: fetcher,
  };
  await expect(
    workspaceAssetFetcher({ ...options, accessToken: async () => null })(url, {
      signal: controller.signal,
    }),
  ).rejects.toThrow("authentication required");
  controller.abort();
  await expect(
    workspaceAssetFetcher({ ...options, accessToken: async () => "token" })(
      url,
      { signal: controller.signal },
    ),
  ).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});
