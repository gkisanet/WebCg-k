import {
  type CommunicationReceipt,
  communicationCommandSchema,
  communicationPendingSchema,
  communicationReceiptSchema,
} from "@webcg/contracts";
import type { GraphicApi } from "../../services/api";
import type { GraphicWriteCommand } from "../../services/graphic-write";
import { graphicWriteFor } from "../../services/graphic-writes";

export function validateCommunicationReceipt(
  value: CommunicationReceipt,
  command: Readonly<GraphicWriteCommand>,
) {
  const result = communicationReceiptSchema.parse(value),
    body = communicationCommandSchema.parse(command.body);
  if (
    command.action !== "communication.write" ||
    command.path !== "/communication/commands" ||
    command.method !== "POST" ||
    (body.command === "create"
      ? result.revision !== 1
      : result.threadId !== body.threadId ||
        result.revision !== body.expectedRevision + 1)
  )
    throw Error("invalid_communication_receipt");
  return result;
}
const persisted = new WeakSet<object>();
export function restoredCommunicationCommand(
  value: unknown,
  workspace: string,
  actor: string,
  surface: string,
) {
  const parsed = communicationPendingSchema.safeParse(value);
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
        ? `create:${body.target.kind}:${body.target.id}:${body.target.source}:${body.kind}`
        : `thread:${body.threadId}`;
  return actual === surface ? parsed.data.command : undefined;
}
export function communicationWriter(api: GraphicApi, surface: string) {
  const storageKey = `webcg:v2:communication-pending:${JSON.stringify([api.owner, api.workspace, surface])}`;
  let restored: GraphicWriteCommand | undefined;
  try {
    const value = sessionStorage.getItem(storageKey);
    if (value)
      restored = restoredCommunicationCommand(
        JSON.parse(value),
        api.workspace,
        api.owner,
        surface,
      );
  } catch {}
  const writer = graphicWriteFor<CommunicationReceipt>(
    api,
    `communication:${surface}`,
    validateCommunicationReceipt,
    restored,
  );
  if (!persisted.has(writer)) {
    const persist = () => {
      try {
        const command = writer.snapshot().pending;
        if (command?.action === "communication.write")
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
