import {
  type DesignTaskReceipt,
  designTaskCommandSchema,
  designTaskPendingSchema,
  designTaskReceiptSchema,
} from "@webcg/contracts";
import type { GraphicApi } from "../../services/api";
import type { GraphicWriteCommand } from "../../services/graphic-write";
import { graphicWriteFor } from "../../services/graphic-writes";

export function validateDesignTaskReceipt(
  value: DesignTaskReceipt,
  command: Readonly<GraphicWriteCommand>,
) {
  const result = designTaskReceiptSchema.parse(value),
    body = designTaskCommandSchema.parse(command.body);
  if (
    command.action !== "design.task.write" ||
    command.path !== "/communication/tasks/commands" ||
    command.method !== "POST" ||
    (body.command === "create"
      ? result.revision !== 1
      : result.taskId !== body.taskId ||
        result.revision !== body.expectedRevision + 1)
  )
    throw Error("invalid_communication_receipt");
  return result;
}
const persisted = new WeakSet<object>();
export function restoredDesignTaskCommand(
  value: unknown,
  workspace: string,
  actor: string,
  surface: string,
) {
  const parsed = designTaskPendingSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.workspaceId !== workspace ||
    parsed.data.actorId !== actor ||
    parsed.data.surface !== surface
  )
    return undefined;
  const body = parsed.data.command.body,
    actual =
      body.command === "create"
        ? `create:${JSON.stringify([body.cuesheetId, body.target.kind, body.target.id])}`
        : `task:${body.taskId}`;
  return actual === surface ? parsed.data.command : undefined;
}
export function designTaskWriter(api: GraphicApi, surface: string) {
  const storageKey = `webcg:v2:design-task-pending:${JSON.stringify([api.owner, api.workspace, surface])}`;
  let restored: GraphicWriteCommand | undefined;
  try {
    const value = sessionStorage.getItem(storageKey);
    if (value)
      restored = restoredDesignTaskCommand(
        JSON.parse(value),
        api.workspace,
        api.owner,
        surface,
      );
  } catch {}
  const writer = graphicWriteFor<DesignTaskReceipt>(
    api,
    `design-task:${surface}`,
    validateDesignTaskReceipt,
    restored,
  );
  if (!persisted.has(writer)) {
    const persist = () => {
      try {
        const command = writer.snapshot().pending;
        if (command?.action === "design.task.write")
          sessionStorage.setItem(
            storageKey,
            JSON.stringify({
              workspaceId: api.workspace,
              actorId: api.owner,
              surface,
              command,
            }),
          );
        else sessionStorage.removeItem(storageKey);
      } catch {}
    };
    writer.subscribe(persist);
    persist();
    persisted.add(writer);
  }
  return writer;
}
