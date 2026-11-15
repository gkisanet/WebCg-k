import { describe, expect, it } from "vitest";
import {
  type GraphicApi,
  RequestError,
} from "../../apps/studio/src/services/api";
import { GraphicWrite } from "../../apps/studio/src/services/graphic-write";

type Result = { id: string; revision: number };
function setup() {
  const capabilities = new Set(["draft.read", "draft.edit", "graphic.publish"]);
  const sent: { path: string; method: string; body: unknown; key?: string }[] =
    [];
  const lookups: string[] = [];
  let write: () => Promise<unknown> = async () => ({
    id: "draft",
    revision: 2,
  });
  let lookup: () => Promise<unknown> = async () => ({ status: "unknown" });
  const api: Pick<GraphicApi, "allowed" | "json" | "request"> = {
    allowed: (cap = "draft.read") => capabilities.has(cap),
    json: async <T>(
      path: string,
      method: string,
      body: unknown,
      key?: string,
    ) => {
      sent.push({ path, method, body: structuredClone(body), key });
      return (await write()) as T;
    },
    request: async <T>(path: string) => {
      lookups.push(path);
      return (await lookup()) as T;
    },
  };
  const writer = new GraphicWrite<Result>(api, (result) => {
    if (result?.id !== "draft" || !Number.isSafeInteger(result.revision))
      throw new Error("wrong_draft_response");
    return result;
  });
  return {
    writer,
    capabilities,
    sent,
    lookups,
    write: (next: typeof write) => {
      write = next;
    },
    lookup: (next: typeof lookup) => {
      lookup = next;
    },
  };
}
describe("static authoring command outcomes", () => {
  it("retains the exact reviewed snapshot and key across loss, new edits, and replay", async () => {
    const s = setup();
    s.write(async () => {
      throw new TypeError("response lost");
    });
    const body = {
      expectedRevision: 1,
      disclosure: { candidateDigest: "a".repeat(64) },
    };
    expect(
      await s.writer.execute(
        "publication.create",
        "/drafts/draft/publish",
        "POST",
        body,
      ),
    ).toBeNull();
    body.expectedRevision = 9;
    body.disclosure.candidateDigest = "b".repeat(64);
    expect(
      await s.writer.execute("draft.save", "/drafts/another", "PUT", body),
    ).toBeNull();
    expect(s.sent).toHaveLength(1);
    s.write(async () => ({ id: "draft", revision: 2 }));
    expect(await s.writer.retry()).toEqual({ id: "draft", revision: 2 });
    expect(s.sent[1]).toEqual(s.sent[0]);
    expect(s.sent[1]?.body).toEqual({
      expectedRevision: 1,
      disclosure: { candidateDigest: "a".repeat(64) },
    });
  });
  it("accepts a committed receipt without sending a second write", async () => {
    const s = setup();
    s.write(async () => {
      throw new TypeError("response lost");
    });
    await s.writer.execute("draft.create", "/drafts", "POST", { draft: {} });
    const key = s.sent[0]?.key;
    s.lookup(async () => ({
      status: "committed",
      result: { id: "draft", revision: 2 },
    }));
    expect(await s.writer.recover()).toEqual({ id: "draft", revision: 2 });
    expect(s.lookups).toEqual([`/operations/draft.create/${key}`]);
    expect(s.sent).toHaveLength(1);
    expect(s.writer.snapshot().pending).toBeNull();
  });
  it("keeps uncertainty after unknown, failed lookup, or later access loss", async () => {
    const s = setup();
    s.write(async () => {
      throw new TypeError("response lost");
    });
    await s.writer.execute("draft.save", "/drafts/draft", "PUT", {
      expectedRevision: 1,
    });
    const key = s.writer.snapshot().pending?.key;
    expect(await s.writer.recover()).toBeNull();
    s.lookup(async () => {
      throw new RequestError(404, "not_found");
    });
    expect(await s.writer.recover()).toBeNull();
    s.write(async () => {
      throw new RequestError(403, "forbidden");
    });
    expect(await s.writer.retry()).toBeNull();
    expect(s.writer.snapshot().pending?.key).toBe(key);
    expect(s.writer.snapshot().conflict).toBe(false);
  });
  it("releases a certain conflict for explicit review and a new command", async () => {
    const s = setup();
    s.write(async () => {
      throw new RequestError(409, "revision_conflict");
    });
    await s.writer.execute("draft.save", "/drafts/draft", "PUT", {
      expectedRevision: 1,
    });
    expect(s.writer.snapshot()).toMatchObject({
      pending: null,
      busy: false,
      conflict: true,
    });
    s.write(async () => ({ id: "draft", revision: 3 }));
    expect(
      await s.writer.execute("draft.save", "/drafts/draft", "PUT", {
        expectedRevision: 2,
      }),
    ).toEqual({ id: "draft", revision: 3 });
    expect(s.sent[1]?.key).not.toBe(s.sent[0]?.key);
  });
  it("separates publication authority from draft editing", async () => {
    const s = setup();
    s.capabilities.delete("graphic.publish");
    expect(
      await s.writer.execute("publication.create", "/publish", "POST", {}),
    ).toBeNull();
    expect(s.sent).toHaveLength(0);
    s.capabilities.add("graphic.publish");
    s.capabilities.delete("draft.edit");
    expect(
      await s.writer.execute("draft.save", "/drafts/draft", "PUT", {}),
    ).toBeNull();
    expect(
      await s.writer.execute("publication.create", "/publish", "POST", {}),
    ).toEqual({ id: "draft", revision: 2 });
  });
  it("does not show success from an invalid response or after permission recall", async () => {
    const s = setup();
    s.write(async () => ({ id: "another-draft", revision: 2 }));
    await s.writer.execute("draft.save", "/drafts/draft", "PUT", {});
    expect(s.writer.snapshot().pending?.uncertain).toBe(true);
    s.lookup(async () => {
      s.capabilities.delete("draft.edit");
      return { status: "committed", result: { id: "draft", revision: 2 } };
    });
    expect(await s.writer.recover()).toBeNull();
    expect(s.writer.snapshot().pending).not.toBeNull();
    s.capabilities.add("draft.edit");
    s.lookup(async () => ({
      status: "committed",
      result: { id: "draft", revision: 2 },
    }));
    expect(await s.writer.recover()).toEqual({ id: "draft", revision: 2 });
  });
});

it("HTML publication recovery retains the reviewed disclosure and uses publish permission", async () => {
  const s = setup();
  s.capabilities.delete("draft.edit");
  s.write(async () => {
    throw new TypeError("lost HTML publication response");
  });
  const body = {
    expectedRevision: 3,
    programId: null,
    disclosure: { candidateDigest: "a".repeat(64), confirmed: true },
  };
  await s.writer.execute(
    "catalog.html.publish",
    "/catalog/html/source/publications",
    "POST",
    body,
  );
  expect(s.sent).toHaveLength(1);
  body.disclosure.candidateDigest = "b".repeat(64);
  s.lookup(async () => ({
    status: "committed",
    result: { id: "draft", revision: 2 },
  }));
  expect(await s.writer.recover()).toEqual({ id: "draft", revision: 2 });
  expect(s.lookups[0]).toContain("/operations/catalog.html.publish/");
  expect(s.sent).toHaveLength(1);
  const sent = s.sent[0];
  if (!sent) throw new Error("HTML publication request was not sent");
  expect((sent.body as typeof body).disclosure.candidateDigest).toBe(
    "a".repeat(64),
  );
});
