import {
  type CommunicationNoticeReceipt,
  communicationNoticeCommandSchema,
  communicationNoticePendingSchema,
  communicationNoticeReceiptSchema,
} from "@webcg/contracts";
import type { GraphicApi } from "../../services/api";
import type { GraphicWriteCommand } from "../../services/graphic-write";
import { graphicWriteFor } from "../../services/graphic-writes";

export function validateCommunicationNoticeReceipt(
  value: CommunicationNoticeReceipt,
  command: Readonly<GraphicWriteCommand>,
) {
  const result = communicationNoticeReceiptSchema.parse(value),
    body = communicationNoticeCommandSchema.parse(command.body);
  if (
    command.action !== "communication.notice.write" ||
    command.path !== "/communication/notices/commands" ||
    command.method !== "POST" ||
    (body.command === "create"
      ? result.revision !== 1
      : result.noticeId !== body.noticeId ||
        result.revision !== body.expectedRevision + 1)
  )
    throw Error("invalid_communication_receipt");
  return result;
}
const persisted = new WeakSet<object>();
export function restoredNoticeCommand(
  value: unknown,
  workspace: string,
  actor: string,
  surface: string,
) {
  const parsed = communicationNoticePendingSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.workspaceId !== workspace ||
    parsed.data.actorId !== actor ||
    parsed.data.surface !== surface
  )
    return undefined;
  const body = parsed.data.command.body,
    actual = body.command === "create" ? "create" : `notice:${body.noticeId}`;
  return actual === surface ? parsed.data.command : undefined;
}
export function noticeWriter(api: GraphicApi, surface: string) {
  const storageKey = `webcg:v2:notice-pending:${JSON.stringify([api.owner, api.workspace, surface])}`;
  let restored: GraphicWriteCommand | undefined;
  try {
    const value = sessionStorage.getItem(storageKey);
    if (value)
      restored = restoredNoticeCommand(
        JSON.parse(value),
        api.workspace,
        api.owner,
        surface,
      );
  } catch {}
  const writer = graphicWriteFor<CommunicationNoticeReceipt>(
    api,
    `notice:${surface}`,
    validateCommunicationNoticeReceipt,
    restored,
  );
  if (!persisted.has(writer)) {
    const persist = () => {
      try {
        const command = writer.snapshot().pending;
        if (command?.action === "communication.notice.write")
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
