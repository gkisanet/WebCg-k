import type {
  CommunicationCommand,
  CommunicationContext,
  CommunicationReceipt,
} from "@webcg/contracts";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import type { StudioSession } from "../../services/session";
import { useWorkspaceApi } from "../context";
import { communicationWriter } from "./communication-write";

type Form = { title: string; body: string; effectiveDate: string };
const drafts = new WeakMap<StudioSession, Map<string, Form>>();
export function ResourceConversationComposer({
  context,
  kind,
  close,
  created,
  reload,
  onClosed,
}: {
  context: CommunicationContext;
  kind: "announcement" | "question";
  close: () => void;
  created: (result: CommunicationReceipt) => void;
  reload: () => void;
  onClosed: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const target = context.target,
    key = JSON.stringify([
      api.owner,
      api.workspace,
      target.kind,
      target.id,
      target.source,
      kind,
    ]);
  const cache = useMemo(() => {
    let value = drafts.get(api.session);
    if (!value) {
      value = new Map();
      drafts.set(api.session, value);
    }
    return value;
  }, [api.session]);
  const writer = useMemo(
    () =>
      communicationWriter(
        api,
        `create:${target.kind}:${target.id}:${target.source}:${kind}`,
      ),
    [api, target.kind, target.id, target.source, kind],
  );
  const command = useSyncExternalStore(writer.subscribe, writer.snapshot),
    [form, setForm] = useState<Form>(() => {
      const pending = writer.snapshot().pending?.body as
        | CommunicationCommand
        | undefined;
      return (
        cache.get(key) ??
        (pending?.command === "create"
          ? {
              title: pending.title,
              body: pending.body,
              effectiveDate: pending.effectiveDate ?? "",
            }
          : { title: "", body: "", effectiveDate: "" })
      );
    }),
    lifetime = useRef(true);
  useEffect(() => {
    lifetime.current = true;
    return () => {
      lifetime.current = false;
    };
  }, []);
  const allowed =
      api.allowed("draft.read") &&
      (kind === "question" || (context.canManage && api.allowed("draft.edit"))),
    locked = command.busy || !!command.pending;
  const change = (patch: Partial<Form>) => {
    const next = { ...form, ...patch };
    cache.set(key, next);
    setForm(next);
    writer.clearError();
  };
  const finish = async (operation: Promise<CommunicationReceipt | null>) => {
    const result = await operation;
    if (!result) return;
    cache.delete(key);
    window.dispatchEvent(new Event("focus"));
    if (lifetime.current && api.session.snapshot() === auth) created(result);
  };
  const pending = command.pending?.body as CommunicationCommand | undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="comm-compose"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          onClosed();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {kind === "announcement" ? tr("새 공지") : tr("새 문의")}
          </DialogTitle>
          <DialogDescription>
            {context.title} ·{" "}
            {target.source === "publication"
              ? tr("게시본")
              : target.source === "draft"
                ? tr("원본")
                : tr("자료")}{" "}
            r{target.revision}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!allowed || locked || !form.title.trim() || !form.body.trim())
              return;
            void finish(
              writer.execute(
                "communication.write",
                "/communication/commands",
                "POST",
                {
                  command: "create",
                  target,
                  kind,
                  title: form.title,
                  body: form.body,
                  effectiveDate:
                    kind === "announcement" && form.effectiveDate
                      ? form.effectiveDate
                      : null,
                },
              ),
            );
          }}
        >
          <p className="comm-hint">
            {kind === "question"
              ? tr("문의는 작성자와 현재 담당자만 확인할 수 있습니다.")
              : context.scope === "private"
                ? tr("개인 원본의 공지는 본인에게만 보입니다.")
                : tr("이 자료에 접근 가능한 작업공간 구성원에게 전달합니다.")}
          </p>
          <label htmlFor="resource-conversation-title">
            {kind === "announcement" ? tr("공지 제목") : tr("문의 제목")}
          </label>
          <Input
            id="resource-conversation-title"
            required
            maxLength={160}
            value={form.title}
            disabled={locked || !allowed}
            onChange={(e) => change({ title: e.target.value })}
          />
          <label htmlFor="resource-conversation-body">
            {kind === "announcement" ? tr("공지 내용") : tr("문의 내용")}
          </label>
          <textarea
            id="resource-conversation-body"
            required
            rows={7}
            maxLength={10000}
            value={form.body}
            disabled={locked || !allowed}
            onChange={(e) => change({ body: e.target.value })}
          />
          {kind === "announcement" && (
            <>
              <label htmlFor="resource-conversation-date">
                {tr("적용 예정일 (선택)")}
              </label>
              <Input
                id="resource-conversation-date"
                type="date"
                value={form.effectiveDate}
                disabled={locked || !allowed}
                onChange={(e) => change({ effectiveDate: e.target.value })}
              />
            </>
          )}
          {!allowed && (
            <p role="alert">
              {tr(
                "현재 권한으로 이 글을 작성할 수 없습니다. 입력은 유지됩니다.",
              )}
            </p>
          )}
          {command.error && (
            <p role="alert">
              {command.error}
              {command.conflict &&
                tr(" 입력은 유지됩니다. 대상을 다시 확인한 뒤 게시하세요.")}
            </p>
          )}
          {pending?.command === "create" && (
            <p className="comm-hint">
              {tr(
                "확인 중인 요청은{{value0}}{{value1}} r{{value2}} 기준입니다.",
                {
                  value0: " ",
                  value1:
                    pending.target.source === "publication"
                      ? tr("게시본")
                      : tr("자료"),
                  value2: pending.target.revision,
                },
              )}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {tr("닫기")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={locked}
              onClick={reload}
            >
              {tr("대상 다시 확인")}
            </Button>
            {command.pending?.uncertain ? (
              <Button
                type="button"
                disabled={command.busy || !api.allowed("draft.read")}
                onClick={() =>
                  void finish(
                    command.recovery === "retry"
                      ? writer.retry()
                      : writer.recover(),
                  )
                }
              >
                {command.recovery === "retry"
                  ? tr("같은 요청 재시도")
                  : tr("결과 확인")}
              </Button>
            ) : (
              <Button
                type="submit"
                disabled={
                  locked || !allowed || !form.title.trim() || !form.body.trim()
                }
              >
                {kind === "announcement" ? tr("공지 게시") : tr("문의 보내기")}
              </Button>
            )}
          </DialogFooter>
          <p className="comm-hint">
            {tr("닫아도 작성 중인 입력은 유지됩니다.")}
          </p>
        </form>
      </DialogContent>
    </Dialog>
  );
}
