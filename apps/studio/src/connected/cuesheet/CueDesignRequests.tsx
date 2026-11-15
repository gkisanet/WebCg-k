import {
  type DesignTaskCommand,
  type DesignTaskReceipt,
  type DesignTaskSummary,
  designTaskPageSchema,
  isCuesheetSection,
  type WorkspaceMember,
  workspaceMemberDirectorySchema,
} from "@webcg/contracts";
import { MessageSquare, Plus } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Status } from "../../components/Status";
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
import { type CuesheetRecord, messageFor } from "../../services/api";
import type { StudioSession } from "../../services/session";
import {
  DesignTaskDetail,
  designTaskLabel,
} from "../communication/DesignTaskDetail";
import { designTaskWriter } from "../communication/design-task-write";
import { useWorkspaceApi } from "../context";
import { containingSection } from "./cuesheet-library";

type Form = { body: string; assigneeId: string; due: string };
const drafts = new WeakMap<StudioSession, Map<string, Form>>();
function localDate(iso: string | null) {
  if (!iso) return "";
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
function RequestComposer({
  record,
  selection,
  close,
  created,
  closed,
}: {
  record: CuesheetRecord;
  selection: string;
  close: () => void;
  created: (result: DesignTaskReceipt) => void;
  closed: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot),
    target = record.items.find((i) => i.id === selection),
    kind = target && isCuesheetSection(target) ? "section" : "entry",
    surface = `create:${JSON.stringify([record.cuesheet.id, kind, selection])}`,
    key = JSON.stringify([api.owner, api.workspace, surface]);
  const writer = useMemo(() => designTaskWriter(api, surface), [api, surface]),
    state = useSyncExternalStore(writer.subscribe, writer.snapshot),
    cache = useMemo(() => {
      let v = drafts.get(api.session);
      if (!v) {
        v = new Map();
        drafts.set(api.session, v);
      }
      return v;
    }, [api.session]);
  const [form, setForm] = useState<Form>(() => {
      const pending = writer.snapshot().pending?.body as
        | DesignTaskCommand
        | undefined;
      return pending?.command === "create"
        ? {
            body: pending.body,
            assigneeId: pending.assigneeId ?? "",
            due: localDate(pending.due),
          }
        : (cache.get(key) ?? { body: "", assigneeId: "", due: "" });
    }),
    [members, setMembers] = useState<WorkspaceMember[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    life = useRef(true);
  useEffect(() => {
    life.current = true;
    return () => {
      life.current = false;
    };
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      const all: WorkspaceMember[] = [],
        seen = new Set<string>();
      let after: string | null = null;
      for (let page = 0; page < 100; page++) {
        const v = workspaceMemberDirectorySchema.parse(
          await api.request(
            `/members?limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
            { signal: abort.signal },
          ),
        );
        for (const m of v.items) {
          if (seen.has(m.actorId))
            throw Error("담당자 목록을 확인하지 못했습니다.");
          seen.add(m.actorId);
          all.push(m);
        }
        if (!v.nextCursor) {
          if (!abort.signal.aborted && api.session.snapshot() === auth)
            setMembers(all.filter((m) => m.jobRole === "designer"));
          return;
        }
        if (v.nextCursor === after)
          throw Error("담당자 목록을 확인하지 못했습니다.");
        after = v.nextCursor;
      }
      throw Error("담당자 목록을 모두 확인하지 못했습니다.");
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
  const locked = state.busy || !!state.pending,
    allowed = api.allowed("cuesheet.edit") && !!target;
  const change = (patch: Partial<Form>) => {
    const next = { ...form, ...patch };
    setForm(next);
    cache.set(key, next);
    writer.clearError();
  };
  const finish = async (p: Promise<DesignTaskReceipt | null>) => {
    const r = await p;
    if (!r) return;
    cache.delete(key);
    window.dispatchEvent(new Event("focus"));
    if (life.current && api.session.snapshot() === auth) created(r);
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
          closed();
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("디자인 요청")}</DialogTitle>
          <DialogDescription>
            {tr("{{value0}} · {{value1}}에 필요한 내용을 전달합니다.", {
              value0: record.cuesheet.title,
              value1: target?.title ?? tr("삭제된 항목"),
            })}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!allowed || locked || loading || error) return;
            void finish(
              writer.execute(
                "design.task.write",
                "/communication/tasks/commands",
                "POST",
                {
                  command: "create",
                  cuesheetId: record.cuesheet.id,
                  expectedCuesheetRevision: record.cuesheet.revision,
                  target: { kind, id: selection },
                  body: form.body,
                  assigneeId: form.assigneeId || null,
                  due: form.due ? new Date(form.due).toISOString() : null,
                },
              ),
            );
          }}
        >
          <label htmlFor="design-request-body">{tr("요청 내용")}</label>
          <textarea
            id="design-request-body"
            required
            rows={5}
            maxLength={2000}
            value={form.body}
            disabled={locked || !allowed}
            placeholder={tr(
              "어떤 그래픽이 필요하거나, 무엇을 수정하면 될까요?",
            )}
            onChange={(e) => change({ body: e.target.value })}
          />
          <details>
            <summary>{tr("담당자·마감 지정")}</summary>
            <label htmlFor="design-request-assignee">{tr("담당자")}</label>
            <select
              id="design-request-assignee"
              value={form.assigneeId}
              disabled={locked || !allowed || loading}
              onChange={(e) => change({ assigneeId: e.target.value })}
            >
              <option value="">{tr("디자인팀 대기")}</option>
              {members.map((m) => (
                <option key={m.actorId} value={m.actorId}>
                  {m.label}
                </option>
              ))}
              {form.assigneeId &&
                !members.some((m) => m.actorId === form.assigneeId) && (
                  <option value={form.assigneeId}>
                    {tr("기존 선택 · {{value0}}", { value0: form.assigneeId })}
                  </option>
                )}
            </select>
            <label htmlFor="design-request-due">{tr("작업 마감")}</label>
            <Input
              id="design-request-due"
              type="datetime-local"
              value={form.due}
              disabled={locked || !allowed}
              onChange={(e) => change({ due: e.target.value })}
            />
          </details>
          {loading && <p role="status">{tr("담당자를 불러오는 중…")}</p>}
          {error && <p role="alert">{tr(error)}</p>}
          {state.error && <p role="alert">{state.error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {tr("취소")}
            </Button>
            <Button
              type={state.pending ? "button" : "submit"}
              disabled={
                state.busy ||
                !allowed ||
                (!state.pending && (!form.body.trim() || loading || !!error))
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
              {state.pending
                ? state.recovery === "retry"
                  ? tr("같은 요청 재시도")
                  : tr("결과 확인")
                : tr("요청 보내기")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
export function CueDesignRequests({
  record,
  selection,
  disabled,
  onCuesheetApplied,
}: {
  record: CuesheetRecord;
  selection: string;
  disabled: boolean;
  onCuesheetApplied?: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot),
    [items, setItems] = useState<DesignTaskSummary[]>([]),
    [error, setError] = useState(""),
    [attempt, retry] = useState(0),
    [compose, setCompose] = useState(false),
    [opened, setOpened] = useState<string | null>(null),
    opener = useRef<HTMLElement | null>(null),
    button = useRef<HTMLButtonElement>(null),
    section = containingSection(record, selection);
  useEffect(() => {
    const refresh = () => retry((n) => n + 1);
    const timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    void (async () => {
      const all: DesignTaskSummary[] = [],
        seen = new Set<string>();
      let before: string | null = null;
      for (let page = 0; page < 100; page++) {
        const v = designTaskPageSchema.parse(
          await api.request(
            `/communication/tasks?subset=all&cuesheetId=${encodeURIComponent(record.cuesheet.id)}${before ? `&before=${before}` : ""}`,
            { signal: abort.signal },
          ),
        );
        if (v.workspaceId !== api.workspace || v.actorId !== api.owner)
          throw Error("디자인 요청의 공간과 계정을 확인하지 못했습니다.");
        for (const item of v.items) {
          if (seen.has(item.id))
            throw Error("디자인 요청 페이지를 확인하지 못했습니다.");
          seen.add(item.id);
          all.push(item);
        }
        if (!v.nextCursor) {
          if (!abort.signal.aborted && api.session.snapshot() === auth) {
            setItems(all);
            setError("");
          }
          return;
        }
        if (before === v.nextCursor)
          throw Error("디자인 요청 페이지를 확인하지 못했습니다.");
        before = v.nextCursor;
      }
      throw Error("요청 목록이 너무 큽니다.");
    })().catch((e) => {
      if (!abort.signal.aborted && api.session.snapshot() === auth) {
        setError(messageFor(e));
        setItems([]);
      }
    });
    return () => abort.abort();
  }, [api, auth, record.cuesheet.id, attempt]);
  return (
    <section className="cue-requests" aria-label={tr("관련 디자인 요청")}>
      <div className="comm-section-title">
        <h3>
          <MessageSquare size={15} />
          {tr("디자인 요청")}
        </h3>
        {api.allowed("cuesheet.edit") && (
          <Button
            ref={button}
            variant="outline"
            size="sm"
            disabled={disabled}
            title={
              disabled ? tr("입력을 저장한 뒤 요청을 보내세요.") : undefined
            }
            onClick={() => setCompose(true)}
          >
            <Plus size={14} />
            {tr("요청 보내기")}
          </Button>
        )}
      </div>
      {items
        .filter(
          (t) =>
            t.entryId === selection || (!t.entryId && t.sectionId === section),
        )
        .map((t) => (
          <button
            type="button"
            key={t.id}
            className="comm-task-link"
            onClick={(e) => {
              opener.current = e.currentTarget;
              setOpened(t.id);
            }}
          >
            <span>{t.body}</span>
            <Status>
              {t.needsReview ? tr("재확인 필요") : designTaskLabel[t.status]}
            </Status>
          </button>
        ))}
      {error && <p role="alert">{tr(error)}</p>}
      {compose && (
        <RequestComposer
          record={record}
          selection={selection}
          close={() => setCompose(false)}
          closed={() => button.current?.focus({ preventScroll: true })}
          created={(r) => {
            setCompose(false);
            setOpened(r.taskId);
            retry((n) => n + 1);
          }}
        />
      )}
      <Dialog
        open={!!opened}
        onOpenChange={(open) => {
          if (!open) setOpened(null);
        }}
      >
        <DialogContent
          className="comm-detail"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            (opener.current?.isConnected
              ? opener.current
              : button.current
            )?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader>
            <DialogTitle>{tr("디자인 요청")}</DialogTitle>
            <DialogDescription>{record.cuesheet.title}</DialogDescription>
          </DialogHeader>
          {opened && (
            <DesignTaskDetail
              key={opened}
              id={opened}
              changed={() => retry((n) => n + 1)}
              onCuesheetApplied={onCuesheetApplied}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
