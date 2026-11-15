import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type GraphicResourceInfo,
  GraphicResourceInfoAutosave,
  graphicResourceInfoAutosave,
} from "../../apps/studio/src/connected/graphic-editor/graphic-resource-info";
import {
  type GraphicApi,
  RequestError,
} from "../../apps/studio/src/services/api";

type Body = { expectedRevision: number; changes: { description: string } };
const info = (description: string, revision = 1): GraphicResourceInfo => ({
  description,
  revision,
  updatedAt: revision ? "2026-10-03T00:00:00.000Z" : null,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
function setup() {
  const capabilities = new Set(["draft.read", "draft.edit"]);
  const sent: { path: string; body: Body; key: string }[] = [];
  const events: string[] = [];
  let read: () => Promise<unknown> = async () => info("", 0);
  let write: (body: Body, key: string) => Promise<unknown> = async (body) =>
    info(body.changes.description, body.expectedRevision + 1);
  let receipt: (key: string) => Promise<unknown> = async () => ({
    status: "unknown",
  });
  const api: Pick<GraphicApi, "allowed" | "json" | "request"> = {
    allowed: (cap = "draft.read") => capabilities.has(cap),
    request: async <T>(path: string) => {
      events.push(path);
      return (await (path.startsWith("/operations/")
        ? receipt(path.split("/").at(-1) ?? "")
        : read())) as T;
    },
    json: async <T>(
      path: string,
      _method: string,
      body: unknown,
      key?: string,
    ) => {
      events.push("PUT");
      sent.push({ path, body: structuredClone(body) as Body, key: key ?? "" });
      return (await write(body as Body, key ?? "")) as T;
    },
  };
  const buffer = new GraphicResourceInfoAutosave(api, "actual/draft");
  return {
    api,
    buffer,
    capabilities,
    sent,
    events,
    write: (next: typeof write) => {
      write = next;
    },
    receipt: (next: typeof receipt) => {
      receipt = next;
    },
    read: (next: typeof read) => {
      read = next;
    },
  };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("actual graphic description autosave", () => {
  it("coalesces newer input and saves it against the confirmed previous revision", async () => {
    const s = setup();
    await s.buffer.load();
    const first = deferred<GraphicResourceInfo>();
    s.write(async (body) =>
      s.sent.length === 1
        ? first.promise
        : info(body.changes.description, body.expectedRevision + 1),
    );
    s.buffer.change("처음 입력");
    const saving = s.buffer.flush();
    s.buffer.change("두 번째 입력");
    s.buffer.change("최신 입력");
    expect(s.sent).toHaveLength(1);
    expect(s.buffer.snapshot().description).toBe("최신 입력");
    first.resolve(info("처음 입력"));
    await saving;
    expect(s.sent.map((entry) => entry.body)).toEqual([
      { expectedRevision: 0, changes: { description: "처음 입력" } },
      { expectedRevision: 1, changes: { description: "최신 입력" } },
    ]);
    expect(s.sent[0]?.path).toBe("/drafts/actual%2Fdraft/resource-info");
    expect(s.sent[0]?.key).not.toBe(s.sent[1]?.key);
    expect(s.buffer.snapshot().info).toEqual(info("최신 입력", 2));
    expect(s.buffer.snapshot().pending).toBeNull();
  });
  it("checks the exact receipt before sending newer input after a lost response", async () => {
    const s = setup();
    await s.buffer.load();
    const proof = deferred<unknown>();
    s.write(async (body) => {
      if (s.sent.length === 1) throw new TypeError("lost response");
      return info(body.changes.description, body.expectedRevision + 1);
    });
    s.receipt(async () => proof.promise);
    s.buffer.change("전송한 문구");
    const saving = s.buffer.flush();
    s.buffer.change("추가한 문구");
    await Promise.resolve();
    const key = s.sent[0]?.key;
    expect(key).toBeTruthy();
    proof.resolve({
      status: "committed",
      action: "graphic.resource.metadata",
      key,
      result: info("전송한 문구"),
    });
    await saving;
    expect(s.events).toEqual([
      "/drafts/actual%2Fdraft/resource-info",
      "PUT",
      `/operations/graphic.resource.metadata/${key}`,
      "PUT",
    ]);
    expect(s.sent).toHaveLength(2);
    expect(s.sent[1]?.body).toEqual({
      expectedRevision: 1,
      changes: { description: "추가한 문구" },
    });
  });
  it("replays only the identical command after an unknown receipt", async () => {
    const s = setup();
    await s.buffer.load();
    s.write(async (body) => {
      if (s.sent.length === 1) throw new TypeError("lost response");
      return info(body.changes.description, body.expectedRevision + 1);
    });
    s.buffer.change("저장할 문구");
    await s.buffer.flush();
    expect(s.sent).toHaveLength(2);
    expect(s.sent[1]).toEqual(s.sent[0]);
    expect(s.events[2]).toBe(
      `/operations/graphic.resource.metadata/${s.sent[0]?.key}`,
    );
    expect(s.buffer.snapshot().info).toEqual(info("저장할 문구"));
  });
  it("keeps a conflict buffer when the panel returns and never rebases it automatically", async () => {
    const s = setup();
    await s.buffer.load();
    s.write(async () => {
      throw new RequestError(409, "revision_conflict");
    });
    s.buffer.change("내 설명");
    await s.buffer.flush();
    s.read(async () => info("다른 사람이 저장한 설명", 3));
    await s.buffer.load();
    s.buffer.change("내 추가 설명");
    await vi.advanceTimersByTimeAsync(10000);
    expect(s.buffer.snapshot()).toMatchObject({
      description: "내 추가 설명",
      conflict: true,
      pending: null,
      info: info("", 0),
    });
    expect(s.sent).toHaveLength(1);
    expect(
      s.events.filter((event) => event.startsWith("/drafts/")),
    ).toHaveLength(1);
  });
  it("stops on a server permission rejection without probing or replaying", async () => {
    const s = setup();
    await s.buffer.load();
    s.write(async () => {
      throw new RequestError(403, "forbidden");
    });
    s.buffer.change("권한 확인 전 입력");
    await s.buffer.flush();
    await vi.advanceTimersByTimeAsync(10000);
    await s.buffer.flush();
    expect(s.buffer.snapshot()).toMatchObject({
      description: "권한 확인 전 입력",
      stopped: true,
      pending: null,
    });
    expect(s.sent).toHaveLength(1);
    expect(s.events.some((event) => event.startsWith("/operations/"))).toBe(
      false,
    );
  });
  it("does not apply a late response after authority changes, and resumes with a receipt", async () => {
    const s = setup();
    await s.buffer.load();
    const first = deferred<GraphicResourceInfo>();
    s.write(async () => first.promise);
    s.buffer.change("전송한 설명");
    const saving = s.buffer.flush();
    s.buffer.change("최신 설명");
    s.capabilities.delete("draft.edit");
    first.resolve(info("전송한 설명"));
    await saving;
    expect(s.buffer.snapshot()).toMatchObject({
      description: "최신 설명",
      info: info("", 0),
      pending: { uncertain: true },
    });
    expect(s.sent).toHaveLength(1);
    s.capabilities.add("draft.edit");
    s.receipt(async (key) => ({
      status: "committed",
      action: "graphic.resource.metadata",
      key,
      result: info("전송한 설명"),
    }));
    s.write(async (body) =>
      info(body.changes.description, body.expectedRevision + 1),
    );
    await s.buffer.flush();
    expect(s.buffer.snapshot().info).toEqual(info("최신 설명", 2));
    expect(s.events[2]).toBe(
      `/operations/graphic.resource.metadata/${s.sent[0]?.key}`,
    );
  });
  it("rejects a mismatched receipt instead of changing the queued CAS base", async () => {
    const s = setup();
    await s.buffer.load();
    s.write(async () => {
      throw new TypeError("lost response");
    });
    s.receipt(async () => ({
      status: "committed",
      action: "graphic.resource.metadata",
      key: "another-request",
      result: info("wrong response", 5),
    }));
    s.buffer.change("내 설명");
    await s.buffer.flush();
    expect(s.sent).toHaveLength(1);
    expect(s.buffer.snapshot()).toMatchObject({
      description: "내 설명",
      info: info("", 0),
      pending: { uncertain: true },
    });
  });
  it("keeps buffers within the exact API identity and resource", () => {
    const s = setup();
    const own = s.api as GraphicApi;
    const other = { ...s.api } as GraphicApi;
    expect(graphicResourceInfoAutosave(own, "draft")).toBe(
      graphicResourceInfoAutosave(own, "draft"),
    );
    expect(graphicResourceInfoAutosave(other, "draft")).not.toBe(
      graphicResourceInfoAutosave(own, "draft"),
    );
    expect(graphicResourceInfoAutosave(own, "another")).not.toBe(
      graphicResourceInfoAutosave(own, "draft"),
    );
  });
  it("preserves deletion to an empty description and refuses an invalid initial document", async () => {
    const s = setup();
    s.read(async () => info("이전 설명", 2));
    await s.buffer.load();
    s.buffer.change("");
    await s.buffer.flush();
    expect(s.buffer.snapshot().info).toEqual(info("", 3));
    const invalid = setup();
    invalid.read(async () => ({
      description: "unknown",
      revision: -1,
      updatedAt: null,
    }));
    await invalid.buffer.load();
    invalid.buffer.change("새 입력");
    await invalid.buffer.flush();
    expect(invalid.buffer.snapshot().info).toBeNull();
    expect(invalid.sent).toHaveLength(0);
  });
  it("locks an already loaded description while refreshing its CAS base", async () => {
    const s = setup();
    await s.buffer.load();
    const refresh = deferred<GraphicResourceInfo>();
    s.read(async () => refresh.promise);
    const loading = s.buffer.load();
    expect(s.buffer.snapshot().loading).toBe(true);
    s.buffer.change("입력할 수 없는 준비 중 상태");
    expect(s.buffer.snapshot().description).toBe("");
    refresh.resolve(info("서버 설명", 2));
    await loading;
    s.buffer.change("읽은 뒤 입력");
    await s.buffer.flush();
    expect(s.sent[0]?.body).toEqual({
      expectedRevision: 2,
      changes: { description: "읽은 뒤 입력" },
    });
  });
});
