import { expect, it, vi } from "vitest";
import {
  type CuesheetRecord,
  cuesheetMessageFor,
  type GraphicApi,
  RequestError,
} from "../../apps/studio/src/services/api";
import { CuesheetWrite } from "../../apps/studio/src/services/cuesheet-write";

function fixture() {
  const result = {
    cuesheet: { id: "sheet", revision: 2 },
    items: [],
  } as unknown as CuesheetRecord;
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
it("retains the original creation command when a successful response fails identity validation", async () => {
  const f = fixture();
  f.json.mockResolvedValueOnce({
    ...f.result,
    cuesheet: { ...f.result.cuesheet, id: "other" },
  });
  const write = new CuesheetWrite(
    {
      json: f.json as GraphicApi["json"],
      request: f.request as GraphicApi["request"],
      allowed: f.allowed,
    },
    cuesheetMessageFor,
    (result) => {
      if (result.cuesheet.id !== "sheet") throw new Error("wrong result");
      return result;
    },
  );
  await write.execute("/cuesheets", "POST", { id: "sheet", title: "new" });
  const command = write.snapshot().pending;
  expect(command?.body).toEqual({ id: "sheet", title: "new" });
  await write.execute("/cuesheets", "POST", { id: "replacement" });
  expect(f.json).toHaveBeenCalledTimes(1);
  expect(await write.recover()).toEqual(f.result);
  expect(f.request).toHaveBeenLastCalledWith(
    `/operations/cuesheet.create/${command?.key}`,
  );
  expect(write.snapshot().pending).toBeNull();
});
it.each(["POST", "PUT"] as const)(
  "%s retains an immutable command after response loss and refuses a replacement",
  async (method) => {
    const f = fixture();
    f.json.mockRejectedValueOnce(new TypeError("response lost"));
    const body = { title: "첫 요청", items: [{ id: "one" }] };
    await f.write.execute("/cuesheets", method, body);
    if (body.items[0]) body.items[0].id = "changed";
    await f.write.execute("/other", method, body);
    expect(f.json).toHaveBeenCalledTimes(1);
    expect(await f.write.retry()).toEqual(f.result);
    expect(f.json.mock.calls[1]).toEqual(f.json.mock.calls[0]);
    expect(f.json.mock.calls[1]?.[2]).toEqual({
      title: "첫 요청",
      items: [{ id: "one" }],
    });
    expect(f.write.snapshot().pending).toBeNull();
  },
);
it("unknown and failed operation lookups retain the request, committed lookup does not write again", async () => {
  const f = fixture();
  f.json.mockRejectedValueOnce(new TypeError("lost"));
  await f.write.execute("/cuesheets/sheet", "PUT", { expectedRevision: 1 });
  const pending = f.write.snapshot().pending;
  f.request
    .mockResolvedValueOnce({ status: "unknown" })
    .mockRejectedValueOnce(new RequestError(403, "forbidden"));
  await f.write.recover();
  expect(f.write.snapshot().pending).toBe(pending);
  await f.write.recover();
  expect(f.write.snapshot().pending).toBe(pending);
  expect(await f.write.recover()).toEqual(f.result);
  expect(f.request).toHaveBeenLastCalledWith(
    `/operations/cuesheet.save/${pending?.key}`,
  );
  expect(f.json).toHaveBeenCalledTimes(1);
});
it("conflict is definite and a corrected document starts a new command", async () => {
  const f = fixture();
  f.json.mockRejectedValueOnce(new RequestError(409, "revision_conflict"));
  await f.write.execute("/cuesheets/sheet", "PUT", { expectedRevision: 1 });
  expect(f.write.snapshot().pending).toBeNull();
  expect(f.write.snapshot().error).toContain("다른 곳");
  await f.write.execute("/cuesheets/sheet", "PUT", { expectedRevision: 2 });
  expect(f.json.mock.calls[1]?.[3]).not.toBe(f.json.mock.calls[0]?.[3]);
});
it("offers an identical theme-apply retry only after an unknown receipt", async () => {
  const f = fixture();
  f.json.mockRejectedValueOnce(new TypeError("lost"));
  const body = {
    expectedRevision: 1,
    design: { id: "theme", revision: 3 },
    choices: [],
  };
  await f.write.execute(
    "/cuesheets/sheet/design-apply",
    "POST",
    body,
    "cuesheet.design.apply",
  );
  expect(f.write.snapshot().recovery).toBe("check");
  f.request.mockResolvedValueOnce({ status: "unknown" });
  await f.write.recover();
  expect(f.write.snapshot().recovery).toBe("retry");
  expect(f.json).toHaveBeenCalledTimes(1);
  body.design.revision = 9;
  await f.write.retry();
  expect(f.json.mock.calls[1]).toEqual(f.json.mock.calls[0]);
  expect(f.json.mock.calls[1]?.[2]).toMatchObject({ design: { revision: 3 } });
  expect(f.write.snapshot().pending).toBeNull();
});
it("permission loss after an uncertain create cannot turn its retry into a new create", async () => {
  const f = fixture();
  f.json.mockRejectedValueOnce(new TypeError("lost after commit"));
  await f.write.execute("/cuesheets", "POST", { title: "one" });
  const pending = f.write.snapshot().pending;
  f.json.mockRejectedValueOnce(new RequestError(403, "forbidden"));
  await f.write.retry();
  expect(f.write.snapshot().pending).toBe(pending);
  await f.write.execute("/cuesheets", "POST", { title: "another" });
  expect(f.json).toHaveBeenCalledTimes(2);
  expect(await f.write.recover()).toEqual(f.result);
});
it("serializes rapid retries and waits for edit permission after reauthentication", async () => {
  const f = fixture();
  let finish!: (value: unknown) => void;
  f.json.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = f.write.execute("/cuesheets", "POST", {});
  await f.write.retry();
  await f.write.recover();
  expect(f.json).toHaveBeenCalledTimes(1);
  finish(f.result);
  await first;
  f.json.mockRejectedValueOnce(new RequestError(401, "unauthenticated"));
  await f.write.execute("/cuesheets", "POST", {});
  f.allowed.mockReturnValue(false);
  await f.write.retry();
  expect(f.json).toHaveBeenCalledTimes(2);
  expect(f.write.snapshot().pending).not.toBeNull();
  f.allowed.mockReturnValue(true);
  await f.write.retry();
  expect(f.json).toHaveBeenCalledTimes(3);
});

it("recovers partial saves through their own operation action", async () => {
  const f = fixture();
  f.json.mockRejectedValueOnce(new TypeError("lost"));
  await f.write.execute(
    "/cuesheets/sheet/items",
    "PUT",
    { changes: [] },
    "cuesheet.items.save",
  );
  expect(await f.write.recover()).toEqual(f.result);
  expect(f.request.mock.calls[0]?.[0]).toMatch(
    /^\/operations\/cuesheet\.items\.save\//,
  );
  expect(f.json).toHaveBeenCalledTimes(1);
});

it("restores a scoped pending command without sending it and checks its original receipt", async () => {
  const f = fixture();
  const command = {
    path: "/cuesheets/sheet/items",
    method: "PUT" as const,
    action: "cuesheet.items.save" as const,
    key: "original-command",
    body: { changes: [{ field: "before" }] },
  };
  expect(f.write.restore(command, "/cuesheets/sheet")).toBe(true);
  const change = command.body.changes[0];
  if (!change) throw Error("fixture change");
  change.field = "edited after restore";
  expect(f.json).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
  expect(f.write.snapshot().recovery).toBe("check");
  expect(f.write.snapshot().pending?.body).toEqual({
    changes: [{ field: "before" }],
  });
  expect(await f.write.recover()).toEqual(f.result);
  expect(f.request).toHaveBeenCalledWith(
    "/operations/cuesheet.items.save/original-command",
  );
  expect(f.json).not.toHaveBeenCalled();
});

it("refuses restored commands from another cue, wrong actions or lost edit access", () => {
  const f = fixture();
  const command = {
    path: "/cuesheets/other",
    method: "PUT" as const,
    action: "cuesheet.save" as const,
    key: "key",
    body: {},
  };
  expect(f.write.restore(command, "/cuesheets/sheet")).toBe(false);
  expect(
    f.write.restore(
      { ...command, path: "/cuesheets/sheet", action: "cuesheet.create" },
      "/cuesheets/sheet",
    ),
  ).toBe(false);
  f.allowed.mockReturnValue(false);
  expect(
    f.write.restore(
      { ...command, path: "/cuesheets/sheet" },
      "/cuesheets/sheet",
    ),
  ).toBe(false);
  expect(f.write.snapshot().pending).toBeNull();
});

it("waits for durable command storage before dispatching a write and retains the same key for recovery", async () => {
  const f = fixture();
  let saved: (() => void) | undefined;
  const barrier = new Promise<void>((resolve) => {
    saved = resolve;
  });
  const prepare = vi.fn(async () => {
    await barrier;
  });
  const write = new CuesheetWrite(
    {
      json: f.json as GraphicApi["json"],
      request: f.request as GraphicApi["request"],
      allowed: f.allowed,
    },
    cuesheetMessageFor,
    (value) => value,
    prepare,
  );
  const writing = write.execute("/cuesheets/sheet", "PUT", {
    expectedRevision: 1,
  });
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(f.json).not.toHaveBeenCalled();
  const command = write.snapshot().pending;
  expect(command?.key).toBeTruthy();
  saved?.();
  await writing;
  expect(f.json.mock.calls[0]?.[3]).toBe(command?.key);
});

it("keeps an unsent command recoverable after local storage failure and restores creation without automatically posting", async () => {
  const f = fixture();
  const write = new CuesheetWrite(
    {
      json: f.json as GraphicApi["json"],
      request: f.request as GraphicApi["request"],
      allowed: f.allowed,
    },
    cuesheetMessageFor,
    (value) => value,
    async () => {
      throw Error("storage unavailable");
    },
  );
  await write.execute("/cuesheets", "POST", { id: "sheet" });
  expect(f.json).not.toHaveBeenCalled();
  const command = write.snapshot().pending;
  if (!command) throw Error("fixture pending command");
  expect(f.write.restore(command, "/cuesheets")).toBe(true);
  expect(await f.write.recover()).toEqual(f.result);
  expect(f.json).not.toHaveBeenCalled();
});

it("retains the pending receipt until the verified result is acknowledged locally", async () => {
  const f = fixture();
  let finish: (() => void) | undefined;
  const barrier = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const acknowledge = vi.fn(async () => {
    await barrier;
  });
  const write = new CuesheetWrite(
    {
      json: f.json as GraphicApi["json"],
      request: f.request as GraphicApi["request"],
      allowed: f.allowed,
    },
    cuesheetMessageFor,
    (value) => value,
    async () => {},
    acknowledge,
  );
  const writing = write.execute("/cuesheets/sheet", "PUT", {
    expectedRevision: 1,
  });
  await vi.waitFor(() => expect(acknowledge).toHaveBeenCalledTimes(1));
  const command = write.snapshot().pending;
  expect(command?.key).toBeTruthy();
  expect(write.snapshot().busy).toBe(true);
  expect(acknowledge.mock.calls[0]).toEqual([f.result, command]);
  await write.execute("/cuesheets/sheet", "PUT", { expectedRevision: 2 });
  expect(f.json).toHaveBeenCalledTimes(1);
  finish?.();
  expect(await writing).toEqual(f.result);
  expect(write.snapshot().pending).toBeNull();
});

it("recovers a failed local acknowledgment through the receipt without another write", async () => {
  const f = fixture();
  const acknowledge = vi
    .fn()
    .mockRejectedValueOnce(new RequestError(403, "local_acknowledgment"))
    .mockResolvedValue(undefined);
  const write = new CuesheetWrite(
    {
      json: f.json as GraphicApi["json"],
      request: f.request as GraphicApi["request"],
      allowed: f.allowed,
    },
    cuesheetMessageFor,
    (value) => value,
    async () => {},
    acknowledge,
  );
  expect(
    await write.execute("/cuesheets/sheet", "PUT", { expectedRevision: 1 }),
  ).toBeNull();
  const command = write.snapshot().pending;
  expect(command?.key).toBeTruthy();
  expect(write.snapshot().recovery).toBe("check");
  expect(await write.recover()).toEqual(f.result);
  expect(f.request).toHaveBeenCalledWith(
    `/operations/cuesheet.save/${command?.key}`,
  );
  expect(f.json).toHaveBeenCalledTimes(1);
  expect(acknowledge).toHaveBeenLastCalledWith(f.result, command);
  expect(write.snapshot().pending).toBeNull();
});
