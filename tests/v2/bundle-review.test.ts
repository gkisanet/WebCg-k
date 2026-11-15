import type { GraphicBundle, GraphicBundleDraft } from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  type BundleContent,
  makeBundleReview,
  readBundleReviewHead,
  resolveBundleReview,
} from "../../apps/studio/src/connected/bundles/bundle-review";
import {
  type GraphicApi,
  RequestError,
} from "../../apps/studio/src/services/api";
import { authoringFixture } from "./fixtures/authoring";

function fixture() {
  const { usage } = authoringFixture();
  const source: GraphicBundle = {
    schemaVersion: 1,
    workspaceId: usage.workspaceId,
    id: "bundle",
    revision: 1,
    title: "원래 묶음",
    items: [usage],
    slotKeys: { [usage.id]: "headline" },
    programId: "news",
    designRef: { id: "theme", revision: 1 },
    createdAt: "2026-10-06T00:00:00.000Z",
  };
  const content: BundleContent = {
    title: source.title,
    items: structuredClone(source.items),
    slotKeys: { ...source.slotKeys },
  };
  const { createdAt: _, ...body } = source;
  const draft: GraphicBundleDraft = {
    ...body,
    sourceRevision: 1,
    revision: 2,
    updatedAt: source.createdAt,
  };
  return { source, usage, content, draft };
}

it("keeps an independent local title edit and remote addition with its parent and role provenance", () => {
  const f = fixture(),
    mine = { ...f.content, title: "내 이름" },
    child = {
      ...f.usage,
      id: "remote-child",
      title: "동료 자식",
      parentId: f.usage.id,
    },
    review = makeBundleReview(f.content, mine, f.source, {
      ...f.draft,
      items: [...f.content.items, child],
    });
  expect(review.rows.some((r) => !r.choice)).toBe(false);
  expect(resolveBundleReview(review)).toEqual({
    title: mine.title,
    items: [...f.content.items, child],
    slotKeys: f.content.slotKeys,
  });
});

it("requires explicit choices for divergent names and keeps input/photo/ref/parent/role as one item", () => {
  const f = fixture(),
    mine = {
      ...f.content,
      title: "내 이름",
      items: [{ ...f.usage, title: "내 그래픽" }],
    },
    remote = {
      ...f.draft,
      title: "동료 이름",
      items: [
        {
          ...f.usage,
          title: "동료 그래픽",
          data: { ...f.usage.data, values: {} },
        },
      ],
      slotKeys: {},
    },
    review = makeBundleReview(f.content, mine, f.source, remote);
  expect(review.rows.filter((r) => !r.choice).map((r) => r.kind)).toEqual([
    "title",
    "item",
  ]);
  expect(() => resolveBundleReview(review)).toThrow("선택");
  const chosen = {
    ...review,
    rows: review.rows.map((r) => ({
      ...r,
      choice: r.kind === "title" ? ("mine" as const) : ("latest" as const),
    })),
  };
  expect(resolveBundleReview(chosen)).toEqual({
    title: mine.title,
    items: remote.items,
    slotKeys: {},
  });
});

it("selecting either order retains additions from both editors without duplicate IDs", () => {
  const f = fixture(),
    local = { ...f.usage, id: "local", title: "내 추가", parentId: f.usage.id },
    remote = {
      ...f.usage,
      id: "remote",
      title: "동료 추가",
      parentId: f.usage.id,
    },
    review = makeBundleReview(
      f.content,
      { ...f.content, items: [...f.content.items, local] },
      f.source,
      { ...f.draft, items: [...f.content.items, remote] },
    );
  for (const choice of ["mine", "latest"] as const) {
    const resolved = resolveBundleReview({
      ...review,
      rows: review.rows.map((r) => (r.kind === "order" ? { ...r, choice } : r)),
    });
    expect(resolved.items[0]).toEqual(f.usage);
    expect(new Set(resolved.items.map((i) => i.id))).toEqual(
      new Set([f.usage.id, local.id, remote.id]),
    );
    expect(resolved.items).toHaveLength(3);
  }
});

it("rejects a selected deletion that leaves a live child orphaned until that item is also resolved", () => {
  const f = fixture(),
    other = { ...f.usage, id: "free", title: "다른 그래픽" },
    base = { ...f.content, items: [...f.content.items, other] },
    mine = { ...base, items: [other], slotKeys: {} },
    child = {
      ...f.usage,
      id: "child",
      title: "동료 자식",
      parentId: f.usage.id,
    },
    review = makeBundleReview(base, mine, f.source, {
      ...f.draft,
      items: [...base.items, child],
    });
  expect(() =>
    resolveBundleReview({
      ...review,
      rows: review.rows.map((r) =>
        r.kind === "order" ? { ...r, choice: "latest" as const } : r,
      ),
    }),
  ).toThrow();
  const chosen = {
    ...review,
    rows: review.rows.map((r) =>
      r.key === `item:${f.usage.id}`
        ? { ...r, choice: "latest" as const }
        : r.kind === "order"
          ? { ...r, choice: "latest" as const }
          : r,
    ),
  };
  expect(resolveBundleReview(chosen).items).toEqual([...base.items, child]);
});

it("freezes comparison snapshots and rejects duplicate/foreign items before maps can hide them", () => {
  const f = fixture(),
    review = makeBundleReview(f.content, f.content, f.source, f.draft);
  f.draft.title = "늦은 변경";
  f.content.items[0] = { ...f.usage, title: "늦은 항목" };
  expect(review.latest.title).toBe("원래 묶음");
  expect(review.mine.items[0]?.title).not.toBe("늦은 항목");
  expect(() =>
    makeBundleReview(
      review.base,
      { ...review.mine, items: [f.usage, f.usage] },
      f.source,
      null,
    ),
  ).toThrow();
  expect(() =>
    makeBundleReview(
      review.base,
      { ...review.mine, items: [{ ...f.usage, workspaceId: "other" }] },
      f.source,
      null,
    ),
  ).toThrow();
});

it("identical changes need no conflict choices and do not duplicate an addition", () => {
  const f = fixture(),
    items = [...f.content.items, { ...f.usage, id: "same-add" }],
    mine = { ...f.content, items, title: "같은 이름" },
    review = makeBundleReview(f.content, mine, f.source, {
      ...f.draft,
      ...mine,
    });
  expect(review.rows).toEqual([]);
  expect(resolveBundleReview(review)).toEqual(mine);
});

it("validates current revision/workspace/immutable design while reading a comparison head", async () => {
  const f = fixture();
  let draft = f.draft;
  const api = {
    workspace: f.source.workspaceId,
    request: async (path: string) =>
      path.endsWith("/draft") ? { draft } : { bundle: f.source },
  } as unknown as GraphicApi;
  await expect(
    readBundleReviewHead(api, f.source, new AbortController().signal),
  ).resolves.toMatchObject({ source: f.source, draft: f.draft });
  for (const invalid of [
    { ...f.draft, sourceRevision: 2 },
    { ...f.draft, workspaceId: "other" },
    { ...f.draft, designRef: { id: "other", revision: 1 } },
  ]) {
    draft = invalid;
    await expect(
      readBundleReviewHead(api, f.source, new AbortController().signal),
    ).rejects.toThrow("최신본");
  }
});

it("missing draft can be reviewed but403 and aborted reads are not treated as missing", async () => {
  const f = fixture();
  let status = 404;
  const api = {
    workspace: f.source.workspaceId,
    request: async (path: string) => {
      if (path.endsWith("/draft")) throw new RequestError(status, "not_found");
      return { bundle: f.source };
    },
  } as unknown as GraphicApi;
  await expect(
    readBundleReviewHead(api, f.source, new AbortController().signal),
  ).resolves.toMatchObject({ source: f.source, draft: null });
  status = 403;
  await expect(
    readBundleReviewHead(api, f.source, new AbortController().signal),
  ).rejects.toBeInstanceOf(RequestError);
  status = 404;
  const abort = new AbortController();
  abort.abort();
  await expect(
    readBundleReviewHead(api, f.source, abort.signal),
  ).rejects.toThrow();
});

it("a malformed200 draft is rejected instead of being mistaken for an absent404 draft", async () => {
  const f = fixture();
  const api = {
    workspace: f.source.workspaceId,
    request: async (path: string) =>
      path.endsWith("/draft") ? { draft: null } : { bundle: f.source },
  } as unknown as GraphicApi;
  await expect(
    readBundleReviewHead(api, f.source, new AbortController().signal),
  ).rejects.toThrow("최신본");
});
