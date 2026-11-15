import {
  type CommunicationNoticeCommand,
  type CommunicationNoticeProgram,
  type CommunicationNoticeReceipt,
  communicationNoticeProgramsSchema,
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
import { messageFor } from "../../services/api";
import type { StudioSession } from "../../services/session";
import { useWorkspaceApi } from "../context";
import { noticeWriter } from "./notice-write";

type Form = Extract<CommunicationNoticeCommand, { command: "create" }>;
const blank = (): Form => ({
  command: "create",
  title: "",
  body: "",
  programId: null,
  pinned: true,
});
const drafts = new WeakMap<StudioSession, Map<string, Form>>();
export function NoticeComposer({
  close,
  created,
  onClosed,
}: {
  close: () => void;
  created: (r: CommunicationNoticeReceipt) => void;
  onClosed: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const key = JSON.stringify([api.owner, api.workspace]);
  const cache = useMemo(() => {
    let v = drafts.get(api.session);
    if (!v) {
      v = new Map();
      drafts.set(api.session, v);
    }
    return v;
  }, [api.session]);
  const writer = useMemo(() => noticeWriter(api, "create"), [api]);
  const state = useSyncExternalStore(writer.subscribe, writer.snapshot);
  const [form, setForm] = useState<Form>(() => {
    const body = writer.snapshot().pending?.body as
      | CommunicationNoticeCommand
      | undefined;
    return body?.command === "create" ? body : (cache.get(key) ?? blank());
  });
  const [programs, setPrograms] = useState<CommunicationNoticeProgram[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const life = useRef(true);
  useEffect(() => {
    life.current = true;
    return () => {
      life.current = false;
    };
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      const rows: CommunicationNoticeProgram[] = [],
        seen = new Set<string>();
      let after: string | null = null;
      for (let page = 0; page < 100; page++) {
        const value = communicationNoticeProgramsSchema.parse(
          await api.request(
            `/programs?limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
            { signal: abort.signal },
          ),
        );
        for (const p of value.items) {
          if (p.workspaceId !== api.workspace || seen.has(p.id))
            throw Error("프로그램 목록을 확인하지 못했습니다.");
          seen.add(p.id);
          rows.push(p);
        }
        if (!value.nextCursor) {
          if (!abort.signal.aborted && api.session.snapshot() === auth)
            setPrograms(rows);
          return;
        }
        if (value.nextCursor === after)
          throw Error("프로그램 목록을 확인하지 못했습니다.");
        after = value.nextCursor;
      }
      throw Error("프로그램 목록이 너무 큽니다. 검색 범위를 확인해 주세요.");
    })()
      .catch((e) => {
        if (!abort.signal.aborted && api.session.snapshot() === auth)
          setError(messageFor(e));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, auth]);
  const allowed =
      api.allowed("draft.read") &&
      (api.allowed("draft.edit") || api.allowed("cuesheet.edit")),
    locked = state.busy || !!state.pending;
  const change = (patch: Partial<Form>) => {
    const next = { ...form, ...patch };
    setForm(next);
    cache.set(key, next);
    writer.clearError();
  };
  const finish = async (p: Promise<CommunicationNoticeReceipt | null>) => {
    const result = await p;
    if (!result) return;
    cache.delete(key);
    window.dispatchEvent(new Event("focus"));
    if (life.current && api.session.snapshot() === auth) created(result);
  };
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
          <DialogTitle>{tr("새 공지")}</DialogTitle>
          <DialogDescription>
            {tr("작업공간이나 프로그램에 공통으로 전달할 내용을 작성합니다.")}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (allowed && !locked)
              void finish(
                writer.execute(
                  "communication.notice.write",
                  "/communication/notices/commands",
                  "POST",
                  form,
                ),
              );
          }}
        >
          <label htmlFor="notice-title">{tr("공지 제목")}</label>
          <Input
            id="notice-title"
            value={form.title}
            maxLength={160}
            required
            disabled={locked || !allowed}
            onChange={(e) => change({ title: e.target.value })}
          />
          <label htmlFor="notice-program">{tr("공지 대상")}</label>
          <select
            id="notice-program"
            value={form.programId ?? ""}
            disabled={locked || !allowed || loading}
            onChange={(e) => change({ programId: e.target.value || null })}
          >
            <option value="">{tr("작업공간 전체")}</option>
            {programs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
            {form.programId &&
              !programs.some((p) => p.id === form.programId) && (
                <option value={form.programId}>
                  {tr("기존 선택 · {{value0}}", { value0: form.programId })}
                </option>
              )}
          </select>
          {loading && <p role="status">{tr("프로그램을 불러오는 중…")}</p>}
          <label htmlFor="notice-body">{tr("공지 내용")}</label>
          <textarea
            id="notice-body"
            rows={7}
            value={form.body}
            maxLength={10000}
            required
            disabled={locked || !allowed}
            onChange={(e) => change({ body: e.target.value })}
          />
          <label className="comm-check">
            <input
              type="checkbox"
              checked={form.pinned}
              disabled={locked || !allowed}
              onChange={(e) => change({ pinned: e.target.checked })}
            />
            {tr("게시판 상단에 고정")}
          </label>
          {error && <p role="alert">{tr(error)}</p>}
          {state.error && <p role="alert">{state.error}</p>}
          {!allowed && (
            <p role="alert">{tr("현재 공지를 작성할 권한이 없습니다.")}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {tr("취소")}
            </Button>
            <Button
              type={state.pending ? "button" : "submit"}
              disabled={
                state.busy ||
                !allowed ||
                (!state.pending &&
                  (!form.title.trim() ||
                    !form.body.trim() ||
                    loading ||
                    !!error))
              }
              onClick={
                state.pending
                  ? () =>
                      void finish(
                        state.recovery === "retry"
                          ? writer.retry()
                          : writer.recover(),
                      )
                  : undefined
              }
            >
              {state.busy
                ? tr("확인 중…")
                : state.pending
                  ? state.recovery === "retry"
                    ? tr("같은 요청 재시도")
                    : tr("결과 확인")
                  : tr("공지 게시")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
