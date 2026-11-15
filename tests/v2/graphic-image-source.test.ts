import { expect, it, vi } from "vitest";
import {
  validGraphicImageDimensions,
  validGraphicImageFile,
} from "../../apps/studio/src/features/graphic-editor/GraphicImageDialogSurface";
import {
  GraphicImageSourceStore,
  graphicImageAssetPath,
} from "../../apps/studio/src/features/graphic-editor/graphic-image-source";
import {
  GraphicApi,
  type StoredAsset,
} from "../../apps/studio/src/services/api";
import type {
  SessionState,
  StudioSession,
} from "../../apps/studio/src/services/session";

const canonical = "/api/v2/workspaces/ws/assets/image-a/revisions/1/content";
function fixture() {
  let state: SessionState = {
    phase: "ready",
    ownerId: "actor-a",
    access: {
      actorId: "actor-a",
      nextCursor: null,
      workspaces: [{ id: "ws", capabilities: ["draft.read", "asset.use"] }],
    },
  };
  const listeners = new Set<() => void>();
  const session = {
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    accessToken: vi.fn(async () =>
      state.phase === "ready" ? "synthetic-token" : null,
    ),
    lock: () => {
      state = { phase: "reauth", ownerId: state.ownerId, access: null };
      for (const listener of listeners) listener();
    },
  } as unknown as StudioSession;
  const asset: StoredAsset = {
    id: "image-a",
    revision: 1,
    name: "사진",
    workspaceId: "ws",
    byteLength: 4,
    kind: "image",
    width: 1920,
    height: 1080,
    access: {
      scope: "private",
      ownerActorId: "actor-a",
      workspaceUsable: false,
    },
    descriptor: { id: "image-a", revision: 1, url: canonical },
  };
  const fetcher = vi.fn<typeof fetch>(async (path) =>
    String(path).endsWith("/content")
      ? new Response(new Blob(["png"], { type: "image/png" }))
      : Response.json(asset),
  );
  const api = new GraphicApi(session, "actor-a", "ws", fetcher);
  let nextUrl = 0;
  const urls = {
    createObjectURL: vi.fn(() => `blob:preview-${++nextUrl}`),
    revokeObjectURL: vi.fn(),
  };
  const store = new GraphicImageSourceStore(
    api,
    "https://studio.example.test",
    urls,
  );
  const unsubscribe = store.subscribe(vi.fn());
  const change = (next: SessionState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    state,
    session,
    asset,
    fetcher,
    api,
    urls,
    store,
    unsubscribe,
    change,
    listenerCount: () => listeners.size,
  };
}

it("resolves canonical private addresses once for multiple previews and releases display URLs after the final subscriber", async () => {
  const f = fixture();
  const second = f.store.subscribe(vi.fn());
  const document = { node: { source: canonical } };
  f.store.load(document.node.source);
  f.store.load(document.node.source);
  await vi.waitFor(() =>
    expect(f.store.snapshot(canonical)).toEqual({
      status: "ready",
      source: "blob:preview-1",
    }),
  );
  expect(document.node.source).toBe(canonical);
  expect(f.fetcher).toHaveBeenCalledTimes(2);
  for (const [path, init] of f.fetcher.mock.calls) {
    expect(String(path)).toMatch(
      /^\/api\/v2\/workspaces\/ws\/assets\/image-a\/revisions\/1(?:\/content)?$/,
    );
    expect(init).toMatchObject({
      headers: { Authorization: "Bearer synthetic-token" },
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
    });
  }
  f.unsubscribe();
  expect(f.urls.revokeObjectURL).not.toHaveBeenCalled();
  second();
  expect(f.urls.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(
    "blob:preview-1",
  );
  expect(f.listenerCount()).toBe(0);
});

it.each([
  "https://foreign.example/api/v2/workspaces/ws/assets/image-a/revisions/1/content",
  "/api/v2/workspaces/other/assets/image-a/revisions/1/content",
  `${canonical}?token=untrusted`,
  `${canonical}#fragment`,
  "https://user:password@studio.example.test/api/v2/workspaces/ws/assets/image-a/revisions/1/content",
  "/image-examples/media-hd.png",
  "blob:unregistered",
  "/api/v2/workspaces/ws/assets/image-a/revisions/0/content",
])("rejects an unscoped display source before token/fetch: %s", (source) => {
  const f = fixture();
  f.store.load(source);
  expect(f.store.snapshot(source)).toEqual({ status: "error", source: "" });
  expect(f.session.accessToken).not.toHaveBeenCalled();
  expect(f.fetcher).not.toHaveBeenCalled();
  f.unsubscribe();
});

it("revokes ready previews on permission/actor loss and cancels an ignored late response", async () => {
  const f = fixture();
  f.store.load(canonical);
  await vi.waitFor(() =>
    expect(f.store.snapshot(canonical).status).toBe("ready"),
  );
  f.change({
    ...f.state,
    access: {
      actorId: "actor-a",
      nextCursor: null,
      workspaces: [{ id: "ws", capabilities: ["draft.read"] }],
    },
  });
  expect(f.store.snapshot(canonical)).toEqual({ status: "error", source: "" });
  expect(f.urls.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(
    "blob:preview-1",
  );
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.fetcher.mockImplementation(async (path) => {
    if (String(path).endsWith("/content")) {
      await gate;
      return new Response(new Blob(["png"], { type: "image/png" }));
    }
    return Response.json(f.asset);
  });
  f.change(f.state);
  f.store.load(canonical);
  await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(4));
  f.change({ ...f.state, ownerId: "actor-b" });
  for (const [, init] of f.fetcher.mock.calls.slice(2))
    expect(init?.signal?.aborted).toBe(true);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(f.urls.createObjectURL).toHaveBeenCalledTimes(1);
  expect(f.store.snapshot(canonical).source).toBe("");
  f.unsubscribe();
});

it("retry recovers a failed download and unmount aborts remaining requests without publishing a stale URL", async () => {
  const f = fixture();
  f.fetcher.mockRejectedValueOnce(new Error("offline"));
  f.store.load(canonical);
  await vi.waitFor(() =>
    expect(f.store.snapshot(canonical).status).toBe("error"),
  );
  f.store.retry(canonical);
  await vi.waitFor(() =>
    expect(f.store.snapshot(canonical).status).toBe("ready"),
  );
  f.store.retry(canonical);
  f.unsubscribe();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(f.urls.createObjectURL).toHaveBeenCalledTimes(1);
  expect(f.urls.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(
    "blob:preview-1",
  );
});

it("releases a replaced source after its last preview while other images remain mounted", async () => {
  const f = fixture();
  const first = f.store.subscribe(vi.fn(), canonical);
  const duplicate = f.store.subscribe(vi.fn(), canonical);
  const otherSource = canonical.replace("image-a", "image-b");
  const other = f.store.subscribe(vi.fn(), otherSource);
  f.store.load(canonical);
  await vi.waitFor(() =>
    expect(f.store.snapshot(canonical).status).toBe("ready"),
  );
  first();
  expect(f.urls.revokeObjectURL).not.toHaveBeenCalled();
  duplicate();
  expect(f.urls.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(
    "blob:preview-1",
  );
  expect(f.listenerCount()).toBe(1);
  expect(f.store.snapshot(canonical)).toEqual({
    status: "loading",
    source: "",
  });
  other();
  f.unsubscribe();
});

it("cancels a replaced source immediately even when another preview keeps the provider active", async () => {
  const f = fixture();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.fetcher.mockImplementation(async () => {
    await gate;
    return Response.json(f.asset);
  });
  const first = f.store.subscribe(vi.fn(), canonical);
  f.store.load(canonical);
  await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(1));
  first();
  expect(f.fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(f.urls.createObjectURL).not.toHaveBeenCalled();
  f.unsubscribe();
});

it("validates metadata identity before exposing pixels; local file candidates never receive credentials", async () => {
  const f = fixture();
  f.asset.id = "wrong-image";
  f.store.load(canonical);
  await vi.waitFor(() =>
    expect(f.store.snapshot(canonical).status).toBe("error"),
  );
  expect(f.urls.createObjectURL).not.toHaveBeenCalled();
  const data = "data:image/png;base64,cG5n";
  f.store.load(data);
  expect(f.store.snapshot(data)).toEqual({ status: "ready", source: data });
  expect(f.fetcher).toHaveBeenCalledTimes(1);
  f.unsubscribe();
});

it("uses an explicitly granted original for editing while keeping output content canonical and rejects a foreign original", async () => {
  const f = fixture();
  f.asset.original = {
    url: canonical.replace(/content$/, "original"),
    fileName: "raw.jpg",
    mimeType: "image/jpeg",
    byteLength: 4,
    sha256: "a".repeat(64),
    width: 8000,
    height: 5000,
  };
  f.fetcher.mockImplementation(async (path) =>
    String(path).endsWith("/original")
      ? new Response(new Blob(["jpeg"], { type: "image/jpeg" }))
      : Response.json(f.asset),
  );
  f.store.load(canonical);
  await vi.waitFor(() =>
    expect(f.store.snapshot(canonical).status).toBe("ready"),
  );
  expect(f.fetcher.mock.calls.map(([path]) => String(path))).toEqual([
    canonical.replace(/\/content$/, ""),
    canonical.replace(/content$/, "original"),
  ]);
  expect(f.asset.descriptor.url).toBe(canonical);
  f.asset.original.url = `https://foreign.example${canonical.replace(/content$/, "original")}`;
  f.store.retry(canonical);
  await vi.waitFor(() =>
    expect(f.store.snapshot(canonical).status).toBe("error"),
  );
  expect(f.fetcher).toHaveBeenCalledTimes(3);
  f.unsubscribe();
});

it("preserves the original 8MB/40MP image-selection boundaries and accepts an equivalent absolute canonical address", () => {
  expect(
    validGraphicImageFile({ type: "image/webp", size: 8 * 1024 * 1024 }),
  ).toBe(true);
  expect(
    validGraphicImageFile({ type: "image/png", size: 8 * 1024 * 1024 + 1 }),
  ).toBe(false);
  expect(validGraphicImageFile({ type: "image/svg+xml", size: 10 })).toBe(true);
  expect(
    validGraphicImageFile({ type: "image/svg+xml", size: 256 * 1024 + 1 }),
  ).toBe(false);
  expect(validGraphicImageDimensions(8000, 5000)).toBe(true);
  expect(validGraphicImageDimensions(8001, 5000)).toBe(false);
  expect(validGraphicImageDimensions(0, 5000)).toBe(false);
  expect(
    graphicImageAssetPath(
      `https://studio.example.test${canonical}`,
      "/api/v2/workspaces/ws",
      "https://studio.example.test",
    ),
  ).toEqual({
    id: "image-a",
    revision: 1,
    path: "/assets/image-a/revisions/1",
  });
});

it("previews an SVG asset's prepared PNG without downloading its source", async () => {
  const f = fixture();
  f.asset.original = {
    fileName: "logo.svg",
    mimeType: "image/svg+xml",
    byteLength: 100,
    sha256: "a".repeat(64),
    width: 130,
    height: 136,
    url: canonical.replace(/content$/, "original"),
  };
  f.store.load(canonical);
  await vi.waitFor(() =>
    expect(f.store.snapshot(canonical).status).toBe("ready"),
  );
  expect(f.fetcher.mock.calls.map(([path]) => String(path))).toEqual([
    canonical.replace(/\/content$/, ""),
    canonical,
  ]);
  f.unsubscribe();
});
