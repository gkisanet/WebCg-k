import type { CommunicationNoticeReceipt } from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  restoredNoticeCommand,
  validateCommunicationNoticeReceipt,
} from "../../apps/studio/src/connected/communication/notice-write";
import type { GraphicApi } from "../../apps/studio/src/services/api";
import {
  GraphicWrite,
  type GraphicWriteCommand,
} from "../../apps/studio/src/services/graphic-write";

const noticeId = "c5904a26-37d4-41c3-b530-1f464623b00b";
const command: GraphicWriteCommand = {
  action: "communication.notice.write",
  path: "/communication/notices/commands",
  method: "POST",
  body: { command: "pin", noticeId, expectedRevision: 2, pinned: false },
  key: "b6f23865-545c-4a31-ab17-4d48959f4b57",
  uncertain: false,
};
it("accepts only the exact notice and resulting revision when recovering a pin receipt", () => {
  expect(
    validateCommunicationNoticeReceipt({ noticeId, revision: 3 }, command),
  ).toEqual({ noticeId, revision: 3 });
  for (const value of [
    { noticeId: "d09b60ab-ac10-4524-9da2-cb3d2b86956b", revision: 3 },
    { noticeId, revision: 2 },
  ])
    expect(() => validateCommunicationNoticeReceipt(value, command)).toThrow();
  expect(() =>
    validateCommunicationNoticeReceipt(
      { noticeId, revision: 3 },
      { ...command, path: "/communication/commands" },
    ),
  ).toThrow();
});
it("refuses recovery buffers from another account, workspace, notice, action or path", () => {
  const value = {
    workspaceId: "space",
    actorId: "actor",
    surface: `notice:${noticeId}`,
    command,
  };
  expect(restoredNoticeCommand(value, "space", "actor", value.surface)).toEqual(
    command,
  );
  for (const [workspace, actor, surface] of [
    ["other", "actor", value.surface],
    ["space", "other", value.surface],
    ["space", "actor", "create"],
  ])
    expect(
      restoredNoticeCommand(value, workspace ?? "", actor ?? "", surface ?? ""),
    ).toBeUndefined();
  for (const patch of [
    { action: "communication.write" },
    { path: "/communication/commands" },
    {
      body: {
        command: "pin",
        noticeId: "d09b60ab-ac10-4524-9da2-cb3d2b86956b",
        expectedRevision: 2,
        pinned: false,
      },
    },
  ])
    expect(
      restoredNoticeCommand(
        { ...value, command: { ...command, ...patch } },
        "space",
        "actor",
        value.surface,
      ),
    ).toBeUndefined();
});
it("restores a committed request as uncertain and recovers without resending or reversing the reviewed pin value", async () => {
  let posts = 0;
  const api: Pick<GraphicApi, "allowed" | "json" | "request"> = {
    allowed: () => true,
    json: async <T>() => {
      posts++;
      return { noticeId, revision: 3 } as T;
    },
    request: async <T>() =>
      ({ status: "committed", result: { noticeId, revision: 3 } }) as T,
  };
  const writer = new GraphicWrite<CommunicationNoticeReceipt>(
    api,
    validateCommunicationNoticeReceipt,
    command,
  );
  expect(writer.snapshot().pending?.uncertain).toBe(true);
  expect(
    await writer.execute("communication.notice.write", command.path, "POST", {
      ...(command.body as object),
      pinned: true,
    }),
  ).toBeNull();
  expect(await writer.recover()).toEqual({ noticeId, revision: 3 });
  expect(posts).toBe(0);
  expect(writer.snapshot().pending).toBeNull();
});
