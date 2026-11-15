import type { CatalogRecord } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { validateCatalogSave } from "../../apps/studio/src/connected/library/catalog-write";
import {
  type GraphicApi,
  RequestError,
  type ResourceAccess,
} from "../../apps/studio/src/services/api";
import { GraphicWrite } from "../../apps/studio/src/services/graphic-write";

const record = (revision = 2): CatalogRecord => ({
  id: "grid-a",
  workspaceId: "space-a",
  revision,
  updatedAt: "2026-10-15T00:00:00Z",
  access: { scope: "workspace", ownerActorId: null },
  value: {
    kind: "grid",
    title: "방송 가이드",
    description: "",
    width: 1920,
    height: 1080,
    columns: 2,
    rows: 1,
    safePercent: 5,
  },
});
function fixture() {
  const sent: { body: unknown; key?: string }[] = [];
  const reads: string[] = [];
  const access = {
    workspace: "space-a",
    owner: "actor-a",
    validAccess: (value: ResourceAccess | undefined): value is ResourceAccess =>
      value?.scope === "workspace",
  };
  let write: () => Promise<CatalogRecord> = async () => {
    throw new TypeError("response lost");
  };
  let receipt: unknown = { status: "unknown" };
  const api: Pick<GraphicApi, "allowed" | "json" | "request"> = {
    allowed: () => true,
    json: async <T>(
      _path: string,
      _method: string,
      body: unknown,
      key?: string,
    ) => {
      sent.push({ body: structuredClone(body), key });
      return (await write()) as T;
    },
    request: async <T>(path: string) => {
      reads.push(path);
      return receipt as T;
    },
  };
  const writer = new GraphicWrite<CatalogRecord>(api, (value, command) =>
    validateCatalogSave(access, "grid", "grid-a", value, command),
  );
  return {
    writer,
    sent,
    reads,
    setReceipt: (v: unknown) => {
      receipt = v;
    },
    setWrite: (v: typeof write) => {
      write = v;
    },
  };
}
describe("catalog save recovery", () => {
  it("retains a lost save while later edits cannot replace its body or key", async () => {
    const f = fixture(),
      body = { expectedRevision: 1, value: record().value };
    expect(
      await f.writer.execute(
        "catalog.save",
        "/catalog/grid/grid-a",
        "PUT",
        body,
      ),
    ).toBeNull();
    body.value.title = "추가 편집";
    expect(
      await f.writer.execute(
        "catalog.save",
        "/catalog/grid/grid-a",
        "PUT",
        body,
      ),
    ).toBeNull();
    expect(f.sent).toHaveLength(1);
    expect(await f.writer.recover()).toBeNull();
    expect(f.writer.snapshot().recovery).toBe("retry");
    f.setWrite(async () => record());
    expect((await f.writer.retry())?.revision).toBe(2);
    expect(f.sent[1]).toEqual(f.sent[0]);
    expect(f.reads[0]).toBe(`/operations/catalog.save/${f.sent[0]?.key}`);
  });
  it("recovers an acknowledged receipt without replaying the write", async () => {
    const f = fixture();
    await f.writer.execute("catalog.save", "/catalog/grid/grid-a", "PUT", {
      expectedRevision: 1,
      value: record().value,
    });
    f.setReceipt({ status: "committed", result: record() });
    expect(await f.writer.recover()).toEqual(record());
    expect(f.sent).toHaveLength(1);
    expect(f.writer.snapshot().pending).toBeNull();
  });
  it.each([
    { ...record(), id: "another" },
    { ...record(), workspaceId: "another" },
    record(3),
    { ...record(), value: { ...record().value, title: "other request" } },
  ])("keeps a mismatched receipt unresolved", async (result) => {
    const f = fixture();
    await f.writer.execute("catalog.save", "/catalog/grid/grid-a", "PUT", {
      expectedRevision: 1,
      value: record().value,
    });
    f.setReceipt({ status: "committed", result });
    expect(await f.writer.recover()).toBeNull();
    expect(f.writer.snapshot().pending?.uncertain).toBe(true);
  });
  it("treats a real revision conflict as resolved rejection, allowing explicit rebase", async () => {
    const f = fixture();
    f.setWrite(async () => {
      throw new RequestError(409, "revision_conflict");
    });
    await f.writer.execute("catalog.save", "/catalog/grid/grid-a", "PUT", {
      expectedRevision: 1,
      value: record().value,
    });
    expect(f.writer.snapshot()).toMatchObject({
      pending: null,
      conflict: true,
    });
  });
});
