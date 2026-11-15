import { describe, expect, it, vi } from "vitest";
import {
  type BasicInfoPatch,
  basicInfoSave,
  basicInfoValues,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-basic-info";
import {
  type CuesheetHead,
  type CuesheetRecord,
  type GraphicApi,
  RequestError,
} from "../../apps/studio/src/services/api";
import { CuesheetWrite } from "../../apps/studio/src/services/cuesheet-write";

function head(patch: Partial<CuesheetHead> = {}): CuesheetHead {
  return {
    schemaVersion: 1,
    workspaceId: "workspace",
    id: "sheet",
    revision: 4,
    structureRevision: 3,
    title: "저녁 뉴스",
    assigneeActorId: "reporter-a",
    airDate: "2026-10-03",
    airTime: "19:30",
    programId: "program",
    designRef: { id: "design", revision: 2 },
    designExcludedItemIds: ["fixed-item"],
    fieldVersions: {
      "fixed-item": { baseline: 2, context: 3, data: {}, overrides: {} },
    },
    ...patch,
  };
}

function writerFixture() {
  const result: CuesheetRecord = {
    cuesheet: head({ revision: 5 }),
    items: [],
  };
  const json = vi.fn<GraphicApi["json"]>().mockResolvedValue(result);
  const request = vi
    .fn<GraphicApi["request"]>()
    .mockResolvedValue({ status: "committed", result });
  const allowed = vi.fn(() => true);
  return {
    result,
    json,
    request,
    allowed,
    write: new CuesheetWrite({
      json: json as GraphicApi["json"],
      request: request as GraphicApi["request"],
      allowed,
    }),
  };
}

describe("current cuesheet basic information", () => {
  it("normalizes missing legacy assignment and time for the form without editing the head", () => {
    const current = head({ assigneeActorId: undefined, airTime: undefined });
    const before = structuredClone(current);
    expect(basicInfoValues(current)).toEqual({
      title: "저녁 뉴스",
      assigneeActorId: null,
      airDate: "2026-10-03",
      airTime: null,
    });
    expect(
      basicInfoSave(current, { assigneeActorId: null, airTime: null }),
    ).toBeNull();
    expect(current).toEqual(before);
  });

  it("sends only changed fields with the revision reviewed by the operator", () => {
    const current = head();
    const before = structuredClone(current);
    const patch: BasicInfoPatch = {
      title: "  긴급 뉴스  ",
      assigneeActorId: "reporter-a",
      airDate: "2026-10-03",
      airTime: "19:30",
    };
    expect(basicInfoSave(current, patch)).toEqual({
      expectedRevision: 4,
      changes: { title: "긴급 뉴스" },
    });
    expect(current).toEqual(before);
    expect(patch.title).toBe("  긴급 뉴스  ");
  });

  it("does not submit an empty or whitespace-only equivalent edit", () => {
    expect(basicInfoSave(head(), {})).toBeNull();
    expect(basicInfoSave(head(), { title: "  저녁 뉴스  " })).toBeNull();
    expect(basicInfoSave(head(), { title: "   " })).toBeNull();
  });

  it("clears the time with a removed date and rejects a dangling scheduled time", () => {
    expect(basicInfoSave(head(), { airDate: null, airTime: null })).toEqual({
      expectedRevision: 4,
      changes: { airDate: null, airTime: null },
    });
    expect(basicInfoSave(head(), { airDate: null })).toBeNull();
    const unscheduled = head({ airDate: null, airTime: null });
    expect(basicInfoSave(unscheduled, { airTime: "09:00" })).toBeNull();
    expect(
      basicInfoSave(unscheduled, {
        airDate: "2028-02-29",
        airTime: "09:00",
      }),
    ).toEqual({
      expectedRevision: 4,
      changes: { airDate: "2028-02-29", airTime: "09:00" },
    });
  });

  it("validates changed schedules against the retained fields", () => {
    for (const patch of [
      { airDate: "2026-02-29" },
      { airDate: "2026-13-01" },
      { airTime: "24:00" },
      { airTime: "19:60" },
      { airTime: "9:00" },
    ])
      expect(basicInfoSave(head(), patch)).toBeNull();
    expect(basicInfoSave(head(), { airTime: null })).toEqual({
      expectedRevision: 4,
      changes: { airTime: null },
    });
  });

  it("uses actor IDs and preserves an explicit unassignment", () => {
    expect(basicInfoSave(head(), { assigneeActorId: "reporter-b" })).toEqual({
      expectedRevision: 4,
      changes: { assigneeActorId: "reporter-b" },
    });
    expect(basicInfoSave(head(), { assigneeActorId: null })).toEqual({
      expectedRevision: 4,
      changes: { assigneeActorId: null },
    });
  });

  it("rebases edited fields after review without restoring another editor's untouched fields", () => {
    const patch: BasicInfoPatch = { title: "내 회차명" };
    const remote = head({
      revision: 9,
      structureRevision: 8,
      assigneeActorId: "reporter-b",
      airDate: "2026-10-04",
      airTime: "20:00",
    });
    const before = structuredClone(remote);
    const body = basicInfoSave(remote, patch);
    expect(body).toEqual({
      expectedRevision: 9,
      changes: { title: "내 회차명" },
    });
    expect({ ...remote, ...body?.changes }).toMatchObject({
      title: "내 회차명",
      assigneeActorId: "reporter-b",
      airDate: "2026-10-04",
      airTime: "20:00",
      structureRevision: 8,
      programId: "program",
      designRef: before.designRef,
      fieldVersions: before.fieldVersions,
    });
    expect(remote).toEqual(before);
    expect(
      basicInfoSave(head({ title: "내 회차명", revision: 10 }), patch),
    ).toBeNull();
  });
});

describe("basic-information PATCH outcome recovery", () => {
  it("keeps the exact PATCH body, key and action after response loss and rejects a replacement", async () => {
    const f = writerFixture();
    f.json.mockRejectedValueOnce(new TypeError("response lost after commit"));
    const body = basicInfoSave(head(), { title: "첫 변경" });
    if (!body) throw new Error("valid edit expected");
    await f.write.execute(
      "/cuesheets/sheet/basic-info",
      "PATCH",
      body,
      "cuesheet.basic-info",
    );
    const pending = f.write.snapshot().pending;
    expect(pending).toMatchObject({
      path: "/cuesheets/sheet/basic-info",
      method: "PATCH",
      action: "cuesheet.basic-info",
      body: { expectedRevision: 4, changes: { title: "첫 변경" } },
      uncertain: true,
    });
    expect(pending?.key).toBeTruthy();
    body.changes.title = "뒤의 편집";
    await f.write.execute(
      "/cuesheets/another/basic-info",
      "PATCH",
      body,
      "cuesheet.basic-info",
    );
    expect(f.json).toHaveBeenCalledTimes(1);
    expect(await f.write.retry()).toEqual(f.result);
    expect(f.json.mock.calls[1]).toEqual(f.json.mock.calls[0]);
    expect(f.json.mock.calls[1]?.[2]).toEqual({
      expectedRevision: 4,
      changes: { title: "첫 변경" },
    });
    expect(f.write.snapshot().pending).toBeNull();
  });

  it("queries the basic-info operation receipt without repeating a committed PATCH", async () => {
    const f = writerFixture();
    f.json.mockRejectedValueOnce(new TypeError("response lost"));
    await f.write.execute(
      "/cuesheets/sheet/basic-info",
      "PATCH",
      basicInfoSave(head(), { assigneeActorId: null }),
      "cuesheet.basic-info",
    );
    const pending = f.write.snapshot().pending;
    f.request
      .mockResolvedValueOnce({ status: "unknown" })
      .mockRejectedValueOnce(new RequestError(404, "not_found"));
    expect(await f.write.recover()).toBeNull();
    expect(f.write.snapshot().pending).toBe(pending);
    expect(await f.write.recover()).toBeNull();
    expect(f.write.snapshot().pending).toBe(pending);
    expect(await f.write.recover()).toEqual(f.result);
    expect(f.request).toHaveBeenCalledTimes(3);
    for (const call of f.request.mock.calls)
      expect(call[0]).toBe(`/operations/cuesheet.basic-info/${pending?.key}`);
    expect(f.json).toHaveBeenCalledTimes(1);
    expect(f.write.snapshot().pending).toBeNull();
  });

  it("marks a definite 409 for review and submits only retained edits with a fresh reviewed revision and key", async () => {
    const f = writerFixture();
    const patch: BasicInfoPatch = { title: "내 변경" };
    f.json.mockRejectedValueOnce(new RequestError(409, "revision_conflict"));
    await f.write.execute(
      "/cuesheets/sheet/basic-info",
      "PATCH",
      basicInfoSave(head(), patch),
      "cuesheet.basic-info",
    );
    expect(f.write.snapshot()).toMatchObject({
      pending: null,
      busy: false,
      conflict: true,
      errorStatus: 409,
    });
    expect(f.write.snapshot().error).toBeTruthy();
    expect(await f.write.retry()).toBeNull();
    expect(await f.write.recover()).toBeNull();
    expect(f.json).toHaveBeenCalledTimes(1);
    expect(f.request).not.toHaveBeenCalled();
    const reviewed = head({
      revision: 7,
      assigneeActorId: "reporter-b",
      airTime: "20:15",
    });
    f.write.clearError();
    expect(f.write.snapshot()).toEqual({
      pending: null,
      busy: false,
      error: "",
    });
    await f.write.execute(
      "/cuesheets/sheet/basic-info",
      "PATCH",
      basicInfoSave(reviewed, patch),
      "cuesheet.basic-info",
    );
    expect(f.json.mock.calls[1]?.[2]).toEqual({
      expectedRevision: 7,
      changes: { title: "내 변경" },
    });
    expect(f.json.mock.calls[1]?.[3]).not.toBe(f.json.mock.calls[0]?.[3]);
    expect(patch).toEqual({ title: "내 변경" });
  });

  it("retains an uncertain PATCH after a failed replay and waits for edit permission", async () => {
    const f = writerFixture();
    f.json.mockRejectedValueOnce(new TypeError("response lost"));
    await f.write.execute(
      "/cuesheets/sheet/basic-info",
      "PATCH",
      basicInfoSave(head(), { airDate: null, airTime: null }),
      "cuesheet.basic-info",
    );
    const pending = f.write.snapshot().pending;
    f.json.mockRejectedValueOnce(new RequestError(403, "forbidden"));
    await f.write.retry();
    expect(f.write.snapshot().pending).toBe(pending);
    f.write.clearError();
    expect(f.write.snapshot().pending).toBe(pending);
    f.allowed.mockReturnValue(false);
    expect(await f.write.retry()).toBeNull();
    expect(await f.write.recover()).toBeNull();
    expect(f.json).toHaveBeenCalledTimes(2);
    expect(f.request).not.toHaveBeenCalled();
    f.allowed.mockReturnValue(true);
    expect(await f.write.recover()).toEqual(f.result);
    expect(f.json).toHaveBeenCalledTimes(2);
  });
});
