import type { DesignTaskReceipt } from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  restoredDesignTaskCommand,
  validateDesignTaskReceipt,
} from "../../apps/studio/src/connected/communication/design-task-write";
import type { GraphicApi } from "../../apps/studio/src/services/api";
import {
  GraphicWrite,
  type GraphicWriteCommand,
} from "../../apps/studio/src/services/graphic-write";
import { authoringFixture } from "./fixtures/authoring";

const taskId = "c5904a26-37d4-41c3-b530-1f464623b00b";
const command: GraphicWriteCommand = {
  action: "design.task.write",
  path: "/communication/tasks/commands",
  method: "POST",
  body: { command: "start", taskId, expectedRevision: 2 },
  key: "b6f23865-545c-4a31-ab17-4d48959f4b57",
  uncertain: false,
};
it("recovers creates only for the exact typed target and accepts its first revision", () => {
  const body = {
    command: "create",
    cuesheetId: "cue:section",
    expectedCuesheetRevision: 2,
    target: { kind: "entry", id: "item:one" },
    body: "배경 수정 요청",
    assigneeId: null,
    due: null,
  };
  const surface = `create:${JSON.stringify([body.cuesheetId, body.target.kind, body.target.id])}`;
  const request = { ...command, body };
  const value = {
    workspaceId: "space",
    actorId: "actor",
    surface,
    command: request,
  };
  expect(restoredDesignTaskCommand(value, "space", "actor", surface)).toEqual(
    request,
  );
  expect(
    restoredDesignTaskCommand(
      value,
      "space",
      "actor",
      `create:${JSON.stringify(["cue", "section", "section:item:one"])}`,
    ),
  ).toBeUndefined();
  expect(validateDesignTaskReceipt({ taskId, revision: 1 }, request)).toEqual({
    taskId,
    revision: 1,
  });
  expect(() =>
    validateDesignTaskReceipt({ taskId, revision: 2 }, request),
  ).toThrow();
});
it("accepts only the exact task and resulting revision when recovering a start receipt", () => {
  expect(validateDesignTaskReceipt({ taskId, revision: 3 }, command)).toEqual({
    taskId,
    revision: 3,
  });
  for (const value of [
    { taskId: "d09b60ab-ac10-4524-9da2-cb3d2b86956b", revision: 3 },
    { taskId, revision: 2 },
  ])
    expect(() => validateDesignTaskReceipt(value, command)).toThrow();
  expect(() =>
    validateDesignTaskReceipt(
      { taskId, revision: 3 },
      { ...command, path: "/communication/commands" },
    ),
  ).toThrow();
});
it("restores the complete detached submission and refuses a mismatched receipt or damaged design stamp", () => {
  const { usage } = authoringFixture();
  const body = {
    command: "submit",
    taskId,
    expectedRevision: 3,
    result: {
      designStamp: "a".repeat(64),
      baseline: [usage],
      drafts: [
        {
          ...usage,
          instance: {
            ...usage.instance,
            overrides: { "title-color": "#ff0000" },
          },
        },
      ],
    },
  };
  const request = { ...command, body },
    surface = `task:${taskId}`,
    value = {
      workspaceId: "space",
      actorId: "actor",
      surface,
      command: request,
    };
  expect(
    restoredDesignTaskCommand(
      JSON.parse(JSON.stringify(value)),
      "space",
      "actor",
      surface,
    ),
  ).toEqual(request);
  expect(validateDesignTaskReceipt({ taskId, revision: 4 }, request)).toEqual({
    taskId,
    revision: 4,
  });
  expect(() =>
    validateDesignTaskReceipt({ taskId, revision: 3 }, request),
  ).toThrow();
  expect(
    restoredDesignTaskCommand(
      {
        ...value,
        command: {
          ...request,
          body: { ...body, result: { ...body.result, designStamp: "invalid" } },
        },
      },
      "space",
      "actor",
      surface,
    ),
  ).toBeUndefined();
});
it("refuses recovery buffers from another account, workspace, task, action or path", () => {
  const value = {
    workspaceId: "space",
    actorId: "actor",
    surface: `task:${taskId}`,
    command,
  };
  expect(
    restoredDesignTaskCommand(value, "space", "actor", value.surface),
  ).toEqual(command);
  for (const [workspace, actor, surface] of [
    ["other", "actor", value.surface],
    ["space", "other", value.surface],
    ["space", "actor", "create"],
  ])
    expect(
      restoredDesignTaskCommand(
        value,
        workspace ?? "",
        actor ?? "",
        surface ?? "",
      ),
    ).toBeUndefined();
  for (const patch of [
    { action: "communication.write" },
    { path: "/communication/commands" },
    {
      body: {
        command: "start",
        taskId: "d09b60ab-ac10-4524-9da2-cb3d2b86956b",
        expectedRevision: 2,
      },
    },
  ])
    expect(
      restoredDesignTaskCommand(
        { ...value, command: { ...command, ...patch } },
        "space",
        "actor",
        value.surface,
      ),
    ).toBeUndefined();
});
it("restores a committed request as uncertain and recovers without resending or replacing the reviewed start command", async () => {
  let posts = 0;
  const api: Pick<GraphicApi, "allowed" | "json" | "request"> = {
    allowed: () => true,
    json: async <T>() => {
      posts++;
      return { taskId, revision: 3 } as T;
    },
    request: async <T>() =>
      ({ status: "committed", result: { taskId, revision: 3 } }) as T,
  };
  const writer = new GraphicWrite<DesignTaskReceipt>(
    api,
    validateDesignTaskReceipt,
    command,
  );
  expect(writer.snapshot().pending?.uncertain).toBe(true);
  expect(
    await writer.execute("design.task.write", command.path, "POST", {
      ...(command.body as object),
      command: "cancel",
    }),
  ).toBeNull();
  expect(await writer.recover()).toEqual({ taskId, revision: 3 });
  expect(posts).toBe(0);
  expect(writer.snapshot().pending).toBeNull();
});
