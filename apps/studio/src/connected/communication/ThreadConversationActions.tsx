import type { CommunicationCommand, ThreadDetail } from "@webcg/contracts";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import type { StudioSession } from "../../services/session";
import { useWorkspaceApi } from "../context";
import { communicationWriter } from "./communication-write";

const drafts = new WeakMap<StudioSession, Map<string, string>>();
export function ThreadConversationActions({
  detail,
  onSaved,
  onLockChange,
}: {
  detail: ThreadDetail;
  onSaved: () => void;
  onLockChange: (locked: boolean) => void;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const key = JSON.stringify([api.owner, api.workspace, detail.thread.id]);
  const cache = useMemo(() => {
    let value = drafts.get(api.session);
    if (!value) {
      value = new Map();
      drafts.set(api.session, value);
    }
    return value;
  }, [api.session]);
  const writer = useMemo(
    () => communicationWriter(api, `thread:${detail.thread.id}`),
    [api, detail.thread.id],
  );
  const command = useSyncExternalStore(writer.subscribe, writer.snapshot);
  const [body, setBody] = useState(() => {
      const pending = writer.snapshot().pending?.body as
        | CommunicationCommand
        | undefined;
      return (
        cache.get(key) ?? (pending?.command === "reply" ? pending.body : "")
      );
    }),
    lifetime = useRef(true);
  useEffect(() => {
    lifetime.current = true;
    return () => {
      lifetime.current = false;
    };
  }, []);
  const locked = command.busy || !!command.pending;
  useEffect(() => {
    onLockChange(locked);
    return () => onLockChange(false);
  }, [locked, onLockChange]);
  const canWrite =
    api.allowed("draft.read") &&
    detail.thread.kind === "question" &&
    (detail.thread.canManage || detail.thread.isAuthor);
  const finish = async (operation: Promise<unknown>, clearBody: boolean) => {
    const result = await operation;
    if (!result) return;
    if (clearBody) cache.delete(key);
    if (lifetime.current && api.session.snapshot() === auth) {
      if (clearBody) setBody("");
      onSaved();
    }
  };
  const send = (value: CommunicationCommand) =>
    void finish(
      writer.execute(
        "communication.write",
        "/communication/commands",
        "POST",
        value,
      ),
      value.command === "reply",
    );
  if (!canWrite && !command.pending) return null;
  return (
    <form
      className="thread-reply"
      onSubmit={(event) => {
        event.preventDefault();
        if (
          canWrite &&
          !detail.nextCursor &&
          detail.thread.status !== "resolved" &&
          body.trim()
        )
          send({
            command: "reply",
            threadId: detail.thread.id,
            expectedRevision: detail.thread.revision,
            body,
          });
      }}
    >
      {canWrite && detail.thread.status !== "resolved" && (
        <>
          <label htmlFor={`reply-${detail.thread.id}`}>
            {detail.thread.canManage ? tr("답변 내용") : tr("추가 문의")}
          </label>
          <textarea
            id={`reply-${detail.thread.id}`}
            rows={4}
            maxLength={10000}
            required
            value={body}
            disabled={locked || !!detail.nextCursor}
            onChange={(e) => {
              setBody(e.target.value);
              cache.set(key, e.target.value);
              writer.clearError();
            }}
          />
        </>
      )}
      {detail.nextCursor && (
        <p className="comm-hint">
          {tr("남은 대화를 확인한 뒤 답변하거나 상태를 변경할 수 있습니다.")}
        </p>
      )}
      {command.error && (
        <p role="alert">
          {command.error}
          {command.conflict &&
            tr(" 입력은 유지됩니다. 최신 대화를 확인한 뒤 다시 보내세요.")}
        </p>
      )}
      <div className="handoff-toolbar">
        {command.pending?.uncertain ? (
          <Button
            type="button"
            disabled={command.busy || !api.allowed("draft.read")}
            onClick={() => {
              const pending = command.pending?.body as CommunicationCommand;
              void finish(
                command.recovery === "retry"
                  ? writer.retry()
                  : writer.recover(),
                pending.command === "reply",
              );
            }}
          >
            {command.recovery === "retry"
              ? tr("같은 요청 재시도")
              : tr("결과 확인")}
          </Button>
        ) : (
          <>
            {canWrite && detail.thread.status !== "resolved" && (
              <Button
                type="submit"
                disabled={locked || !!detail.nextCursor || !body.trim()}
              >
                {detail.thread.canManage
                  ? tr("답변 등록")
                  : tr("추가 문의 보내기")}
              </Button>
            )}
            {canWrite && (
              <Button
                type="button"
                variant="outline"
                disabled={locked || !!detail.nextCursor}
                onClick={() =>
                  send({
                    command: "status",
                    threadId: detail.thread.id,
                    expectedRevision: detail.thread.revision,
                    status:
                      detail.thread.status === "resolved"
                        ? "waiting"
                        : "resolved",
                  })
                }
              >
                {detail.thread.status === "resolved"
                  ? tr("다시 열기")
                  : tr("해결로 표시")}
              </Button>
            )}
          </>
        )}
      </div>
      <p className="comm-hint">
        {tr(
          "닫아도 작성 중인 입력은 유지됩니다. 해결 상태와 읽음은 별도로 저장합니다.",
        )}
      </p>
    </form>
  );
}
