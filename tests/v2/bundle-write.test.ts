import type { GraphicBundle, GraphicBundleDraft } from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  type BundleResult,
  BundleWrite,
  bundleEditorBufferFor,
  bundleWriteFor,
} from "../../apps/studio/src/connected/bundles/bundle-write";
import {
  type GraphicApi,
  RequestError,
} from "../../apps/studio/src/services/api";
import { authoringFixture } from "./fixtures/authoring";

function fixture(loss: string | null = null, before = false) {
  const { usage } = authoringFixture();
  const source: GraphicBundle = {
    schemaVersion: 1,
    id: "recipe",
    workspaceId: usage.workspaceId,
    revision: 1,
    title: "원래",
    programId: "news",
    designRef: { id: "theme", revision: 1 },
    slotKeys: { [usage.id]: "headline" },
    items: [usage],
    createdAt: "2026-10-06T00:00:00.000Z",
  };
  let draft: GraphicBundleDraft | null = null,
    latest = source,
    lost = false;
  const calls: {
    path: string;
    method: string;
    body: unknown;
    key: string | undefined;
  }[] = [];
  const receipts = new Map<string, BundleResult>();
  const capabilities = new Set(["draft.read", "draft.edit", "graphic.publish"]);
  const action = (path: string, method: string) =>
    path.endsWith("/releases")
      ? "bundle.release.publish"
      : path.endsWith("/draft")
        ? method === "PUT"
          ? "bundle.draft.save"
          : "bundle.draft.open"
        : "bundle.publish";
  const api = {
    owner: "editor",
    workspace: source.workspaceId,
    session: {},
    allowed: (cap = "draft.read") => capabilities.has(cap),
    request: async (path: string) => {
      const pieces = path.split("/");
      const result = receipts.get(`${pieces[2]}:${pieces[3]}`);
      return result ? { status: "committed", result } : { status: "unknown" };
    },
    json: async (
      path: string,
      method: string,
      body: Record<string, unknown>,
      key: string,
    ) => {
      calls.push({ path, method, body: structuredClone(body), key });
      const kind = action(path, method),
        identity = `${kind}:${key}`;
      if (kind === loss && !lost && before) {
        lost = true;
        throw TypeError("not sent");
      }
      const recorded = receipts.get(identity);
      if (recorded) return structuredClone(recorded);
      let result: BundleResult;
      if (kind === "bundle.publish") {
        latest = {
          ...source,
          ...body,
          id: body.id,
          revision: 1,
        } as GraphicBundle;
        result = { bundle: latest };
      } else if (kind === "bundle.draft.open") {
        if (draft) throw new RequestError(409, "revision_conflict");
        const { createdAt: _, ...content } = source;
        draft = {
          ...content,
          sourceRevision: source.revision,
          revision: 1,
          updatedAt: source.createdAt,
        };
        result = { draft };
      } else if (kind === "bundle.draft.save") {
        if (!draft || draft.revision !== body.expectedRevision)
          throw new RequestError(409, "revision_conflict");
        draft = {
          ...draft,
          ...body,
          revision: draft.revision + 1,
        } as GraphicBundleDraft;
        delete (draft as unknown as Record<string, unknown>).expectedRevision;
        result = { draft };
      } else {
        if (!draft || draft.revision !== body.expectedDraftRevision)
          throw new RequestError(409, "revision_conflict");
        const { updatedAt: _, sourceRevision: __, ...content } = draft;
        latest = {
          ...content,
          revision: latest.revision + 1,
          createdAt: source.createdAt,
        };
        draft = {
          ...draft,
          sourceRevision: latest.revision,
          revision: draft.revision + 1,
        };
        result = { bundle: latest, draft };
      }
      receipts.set(identity, structuredClone(result));
      if (kind === loss && !lost) {
        lost = true;
        throw TypeError("response lost");
      }
      return structuredClone(result);
    },
  } as unknown as GraphicApi;
  const writer = new BundleWrite(api);
  const input = {
    source,
    id: source.id,
    title: "새 이름",
    items: structuredClone(source.items),
    draft: null,
  };
  return {
    api,
    source,
    input,
    writer,
    calls,
    capabilities,
    receipts,
    draft: () => draft,
    setDraft: (value: GraphicBundleDraft) => {
      draft = structuredClone(value);
    },
    latest: () => latest,
  };
}

for (const stage of ["open", "save", "publish"] as const)
  it(`retains the ${stage} conflict baseline and requires review before another write`, async () => {
    const f = fixture(),
      { createdAt: _, ...content } = f.source,
      opened: GraphicBundleDraft = {
        ...content,
        revision: 1,
        sourceRevision: 1,
        updatedAt: f.source.createdAt,
      };
    if (stage === "open") f.setDraft(opened);
    else {
      const json = f.api.json.bind(f.api);
      let changed = false;
      f.api.json = async (path, method, body, key) => {
        if (
          !changed &&
          (stage === "save" ? method === "PUT" : path.endsWith("/releases"))
        ) {
          const current = f.draft();
          if (!current) throw Error("missing current draft");
          changed = true;
          f.setDraft({
            ...current,
            title: "동료 입력",
            revision: current.revision + 1,
          });
        }
        return json(path, method, body, key);
      };
    }
    expect(await f.writer.submit(f.input)).toBeNull();
    const conflict = f.writer.snapshot().conflictPlan;
    expect(conflict).toMatchObject({
      step: stage,
      title: f.input.title,
      items: f.input.items,
    });
    expect(conflict?.draft?.revision ?? null).toBe(
      stage === "open" ? null : stage === "save" ? 1 : 2,
    );
    const count = f.calls.length;
    expect(await f.writer.submit(f.input)).toBeNull();
    expect(f.calls).toHaveLength(count);
    expect(f.latest()).toEqual(f.source);
    f.writer.acceptReview();
    expect(
      (await f.writer.submit({ ...f.input, draft: f.draft() }))?.revision,
    ).toBe(2);
    expect(f.writer.snapshot().conflictPlan).toBeNull();
  });

for (const action of [
  "bundle.draft.open",
  "bundle.draft.save",
  "bundle.release.publish",
])
  it(`recovers ${action} without repeating earlier stages or changing the reviewed recipe`, async () => {
    const f = fixture(action),
      reviewed = structuredClone(f.input);
    expect(await f.writer.submit(f.input)).toBeNull();
    expect(f.writer.snapshot().plan).not.toBeNull();
    f.input.title = "나중 입력";
    const item = f.input.items[0];
    if (!item) throw Error("missing fixture item");
    item.title = "나중 항목";
    expect(await f.writer.submit(f.input)).toBeNull();
    const pub = await f.writer.recover();
    expect(pub).toMatchObject({
      revision: 2,
      title: reviewed.title,
      items: reviewed.items,
      slotKeys: f.source.slotKeys,
    });
    expect(f.calls.map((c) => c.method)).toEqual(["POST", "PUT", "POST"]);
    expect(f.writer.snapshot()).toMatchObject({
      plan: null,
      pending: null,
      running: false,
    });
    expect(f.writer.snapshot().draft?.sourceRevision).toBe(2);
    expect(f.source.title).toBe("원래");
  });

it("an unknown save receipt retains the exact body/key and replays only that stage", async () => {
  const f = fixture("bundle.draft.save", true);
  await f.writer.submit(f.input);
  expect(await f.writer.recover()).toBeNull();
  expect(f.writer.snapshot().recovery).toBe("retry");
  expect((await f.writer.retry())?.revision).toBe(2);
  expect(f.calls).toHaveLength(4);
  expect(f.calls[2]).toEqual(f.calls[1]);
  expect(f.calls[0]?.method).toBe("POST");
  expect(f.calls[3]?.path).toContain("/releases");
});

it("a new bundle publication recovers without a second create", async () => {
  const f = fixture("bundle.publish");
  expect(
    await f.writer.submit({ ...f.input, source: null, id: "new" }),
  ).toBeNull();
  expect((await f.writer.recover())?.id).toBe("new");
  expect(f.calls).toHaveLength(1);
});

it("section creation freezes program/design/role provenance through a lost response", async () => {
  const f = fixture("bundle.publish"),
    creation = {
      programId: f.source.programId,
      designRef: structuredClone(f.source.designRef),
      slotKeys: { ...f.source.slotKeys },
    },
    original = structuredClone(creation);
  expect(
    await f.writer.submit({
      ...f.input,
      source: null,
      id: "section-recipe",
      creation,
    }),
  ).toBeNull();
  creation.programId = "other";
  creation.designRef = null;
  creation.slotKeys = {};
  expect(await f.writer.recover()).toMatchObject({
    id: "section-recipe",
    ...original,
  });
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0]?.body).toMatchObject(original);
});

it("rejects mismatched receipt content and retains its request for a trustworthy lookup", async () => {
  const f = fixture("bundle.draft.save");
  await f.writer.submit(f.input);
  const pending = f.writer.snapshot().pending;
  if (!pending) throw Error("missing pending command");
  const key = `${pending.action}:${pending.key}`;
  const stored = f.receipts.get(key);
  if (!stored?.draft) throw Error("missing receipt");
  const receipt = structuredClone(stored);
  f.receipts.set(key, { draft: { ...stored.draft, title: "다른 결과" } });
  expect(await f.writer.recover()).toBeNull();
  expect(f.writer.snapshot().pending?.key).toBe(pending.key);
  expect(f.calls).toHaveLength(2);
  f.receipts.set(key, receipt);
  expect((await f.writer.recover())?.title).toBe(f.input.title);
});

it("uses publication permission for bundle publications and edit permission for draft stages", async () => {
  const f = fixture();
  f.capabilities.delete("graphic.publish");
  expect(
    await f.writer.submit({ ...f.input, source: null, id: "new" }),
  ).toBeNull();
  expect(f.calls).toHaveLength(0);
  f.capabilities.add("graphic.publish");
  f.capabilities.delete("draft.edit");
  expect(await f.writer.submit(f.input)).toBeNull();
  expect(f.calls).toHaveLength(0);
});

it("isolates pending plans by session, actor and workspace while retaining same-owner route recovery", () => {
  const f = fixture();
  expect(bundleWriteFor(f.api, "recipe")).toBe(bundleWriteFor(f.api, "recipe"));
  expect(
    bundleWriteFor({ ...f.api, owner: "other" } as GraphicApi, "recipe"),
  ).not.toBe(bundleWriteFor(f.api, "recipe"));
  expect(
    bundleWriteFor({ ...f.api, workspace: "other" } as GraphicApi, "recipe"),
  ).not.toBe(bundleWriteFor(f.api, "recipe"));
});

it("retains a completed publication through remount until the editor acknowledges it", async () => {
  const f = fixture();
  const published = await f.writer.submit(f.input);
  expect(f.writer.snapshot().completed).toBe(published);
  expect(await f.writer.submit(f.input)).toBeNull();
  expect(f.calls).toHaveLength(3);
  f.writer.acknowledge();
  expect(f.writer.snapshot().completed).toBeNull();
});

it("copies an earlier recipe into a new release and restores its removed role keys", async () => {
  const f = fixture(),
    original = structuredClone(f.source),
    usage = f.input.items[0];
  if (!usage) throw Error("missing fixture item");
  const second = await f.writer.submit({
    ...f.input,
    items: [{ ...usage, id: "free-graphic" }],
  });
  if (!second) throw Error("missing second release");
  expect(second.slotKeys).toEqual({});
  f.writer.acknowledge();
  const third = await f.writer.submit({
    ...f.input,
    source: second,
    draft: f.writer.snapshot().draft,
    items: original.items,
    slotKeys: original.slotKeys,
  });
  expect(third).toMatchObject({
    revision: 3,
    items: original.items,
    slotKeys: original.slotKeys,
  });
  expect(second.revision).toBe(2);
  expect(second.slotKeys).toEqual({});
  expect(f.source).toEqual(original);
});

it("retains editor buffers through dock/sheet remounts and isolates other identities", () => {
  const f = fixture(),
    buffer = bundleEditorBufferFor(f.api, "recipe");
  buffer.current = {
    id: "recipe",
    open: true,
    title: "입력 중",
    items: structuredClone(f.source.items),
    source: "",
    draft: null,
    ready: true,
  };
  expect(
    bundleEditorBufferFor({ ...f.api } as GraphicApi, "recipe").current,
  ).toBe(buffer.current);
  for (const [api, surface] of [
    [{ ...f.api, owner: "other" }, "recipe"],
    [{ ...f.api, workspace: "other" }, "recipe"],
    [{ ...f.api, session: {} }, "recipe"],
    [f.api, "another-recipe"],
  ] as const)
    expect(
      bundleEditorBufferFor(api as GraphicApi, surface).current,
    ).toBeNull();
});

it("recovers a saved draft after publication permission is revoked and stops before publishing", async () => {
  const f = fixture("bundle.draft.save");
  await f.writer.submit(f.input);
  f.capabilities.delete("graphic.publish");
  expect(await f.writer.recover()).toBeNull();
  expect(f.calls).toHaveLength(2);
  expect(f.latest().revision).toBe(1);
  expect(f.writer.snapshot()).toMatchObject({ plan: null, pending: null });
  expect(f.writer.snapshot().draft?.revision).toBe(2);
  f.capabilities.add("graphic.publish");
  expect(
    (await f.writer.submit({ ...f.input, draft: f.writer.snapshot().draft }))
      ?.revision,
  ).toBe(2);
  expect(f.calls.filter((c) => c.path.endsWith("/releases"))).toHaveLength(1);
});
