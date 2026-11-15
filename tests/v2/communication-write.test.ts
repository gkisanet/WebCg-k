import type { CommunicationReceipt } from "@webcg/contracts";
import { expect, it } from "vitest";
import { validateCommunicationReceipt } from "../../apps/studio/src/connected/communication/communication-write";
import {
  type GraphicApi,
  RequestError,
} from "../../apps/studio/src/services/api";
import {
  GraphicWrite,
  type GraphicWriteCommand,
} from "../../apps/studio/src/services/graphic-write";

const threadId = "c5904a26-37d4-41c3-b530-1f464623b00b";
const command: GraphicWriteCommand = {
  action: "communication.write",
  path: "/communication/commands",
  method: "POST",
  body: { command: "reply", threadId, expectedRevision: 2, body: "답변" },
  key: "request-key",
  uncertain: false,
};
it("checks that a recovered reply belongs to the submitted thread and revision", () => {
  expect(
    validateCommunicationReceipt({ threadId, revision: 3 }, command),
  ).toEqual({ threadId, revision: 3 });
  for (const value of [
    { threadId: "d09b60ab-ac10-4524-9da2-cb3d2b86956b", revision: 3 },
    { threadId, revision: 4 },
  ])
    expect(() => validateCommunicationReceipt(value, command)).toThrow(
      "invalid_communication_receipt",
    );
});
it("allows a current reader to submit a question and recovers a committed result without duplicating it", async () => {
  const sent: Array<{ body: unknown; key?: string }> = [];
  let committed = false;
  const api: Pick<GraphicApi, "allowed" | "request" | "json"> = {
    allowed: (cap = "draft.read") => cap === "draft.read",
    json: async <_T>(
      _path: string,
      _method: "POST" | "PUT",
      body: unknown,
      key?: string,
    ) => {
      sent.push({ body, key });
      committed = true;
      throw new TypeError("response lost");
    },
    request: async <T>() =>
      ({
        status: committed ? "committed" : "unknown",
        result: { threadId, revision: 1 },
      }) as T,
  };
  const writer = new GraphicWrite<CommunicationReceipt>(
    api,
    validateCommunicationReceipt,
  );
  const body = {
    command: "create",
    target: { kind: "grid", id: "grid-a", source: "catalog", revision: 1 },
    kind: "question",
    title: "문의",
    body: "확인 부탁드립니다",
    effectiveDate: null,
  };
  expect(
    await writer.execute(
      "communication.write",
      "/communication/commands",
      "POST",
      body,
    ),
  ).toBeNull();
  expect(writer.snapshot().pending?.uncertain).toBe(true);
  expect(await writer.recover()).toEqual({ threadId, revision: 1 });
  expect(sent).toHaveLength(1);
  expect(writer.snapshot().pending).toBeNull();
  expect(await writer.execute("draft.save", "/drafts/a", "PUT", {})).toBeNull();
  expect(sent).toHaveLength(1);
});
it("replays an unknown request with the original body/key and preserves certain conflicts for editing", async () => {
  const sent: Array<{ body: unknown; key?: string }> = [];
  let mode = "lost";
  const api: Pick<GraphicApi, "allowed" | "request" | "json"> = {
    allowed: () => true,
    request: async <T>() => ({ status: "unknown" }) as T,
    json: async <T>(
      _path: string,
      _method: "POST" | "PUT",
      body: unknown,
      key?: string,
    ) => {
      sent.push({ body: structuredClone(body), key });
      if (mode === "lost") throw new TypeError("not delivered");
      if (mode === "conflict") throw new RequestError(409, "revision_conflict");
      return { threadId, revision: 3 } as T;
    },
  };
  const writer = new GraphicWrite<CommunicationReceipt>(
      api,
      validateCommunicationReceipt,
    ),
    body = structuredClone(command.body) as { body: string };
  await writer.execute("communication.write", command.path, "POST", body);
  body.body = "새로운 입력";
  await writer.recover();
  mode = "ok";
  expect(await writer.retry()).toEqual({ threadId, revision: 3 });
  expect(sent[1]).toEqual(sent[0]);
  mode = "conflict";
  expect(
    await writer.execute(
      "communication.write",
      command.path,
      "POST",
      command.body,
    ),
  ).toBeNull();
  expect(writer.snapshot()).toMatchObject({ conflict: true, pending: null });
});

it("restores only the same actor/workspace/surface and checks a prior result before allowing a new post", async () => {
  const { restoredCommunicationCommand } = await import(
    "../../apps/studio/src/connected/communication/communication-write"
  );
  const surface = `thread:${threadId}`,
    saved = {
      workspaceId: "workspace-a",
      actorId: "actor-a",
      surface,
      command: {
        ...command,
        key: "d09b60ab-ac10-4524-9da2-cb3d2b86956b",
        uncertain: true,
      },
    };
  const restored = restoredCommunicationCommand(
    saved,
    "workspace-a",
    "actor-a",
    surface,
  );
  expect(restored?.key).toBe(saved.command.key);
  expect(
    restoredCommunicationCommand(saved, "workspace-b", "actor-a", surface),
  ).toBeUndefined();
  expect(
    restoredCommunicationCommand(saved, "workspace-a", "actor-b", surface),
  ).toBeUndefined();
  expect(
    restoredCommunicationCommand(
      { ...saved, surface: "thread:other" },
      "workspace-a",
      "actor-a",
      "thread:other",
    ),
  ).toBeUndefined();
  let writes = 0;
  const api: Pick<GraphicApi, "allowed" | "request" | "json"> = {
    allowed: () => true,
    json: async <T>() => {
      writes++;
      return { threadId, revision: 3 } as T;
    },
    request: async <T>() =>
      ({ status: "committed", result: { threadId, revision: 3 } }) as T,
  };
  const writer = new GraphicWrite<CommunicationReceipt>(
    api,
    validateCommunicationReceipt,
    restored,
  );
  expect(writer.snapshot()).toMatchObject({
    pending: { key: saved.command.key, uncertain: true },
    recovery: "check",
  });
  expect(
    await writer.execute(
      "communication.write",
      command.path,
      "POST",
      command.body,
    ),
  ).toBeNull();
  expect(writes).toBe(0);
  expect(await writer.recover()).toEqual({ threadId, revision: 3 });
  expect(writes).toBe(0);
  expect(writer.snapshot().pending).toBeNull();
});
