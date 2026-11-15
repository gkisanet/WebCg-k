import { Link } from "@tanstack/react-router";
import {
  type DesignTaskCommand,
  type DesignTaskReceipt,
  type DesignTaskDetail as Detail,
  designTaskDetailSchema,
} from "@webcg/contracts";
import { ArrowUpRight } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Status } from "../../components/Status";
import { Button } from "../../components/ui/button";
import { formatLocale, tr, useLocale } from "../../i18n";
import { messageFor, RequestError } from "../../services/api";
import type { StudioSession } from "../../services/session";
import { useWorkspaceApi } from "../context";
import { DesignTaskResult } from "./DesignTaskResult";
import { designTaskWriter } from "./design-task-write";

export const designTaskLabel = {
  requested: "요청됨",
  working: "작업 중",
  review: "확인 요청",
  applied: "반영 완료",
  cancelled: "취소됨",
};
const comments = new WeakMap<StudioSession, Map<string, string>>();
export function DesignTaskDetail({
  id,
  changed,
  onCuesheetApplied,
}: {
  id: string;
  changed: () => void;
  onCuesheetApplied?: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot),
    key = JSON.stringify([api.owner, api.workspace, id]);
  const writer = useMemo(() => designTaskWriter(api, `task:${id}`), [api, id]),
    state = useSyncExternalStore(writer.subscribe, writer.snapshot);
  const cache = useMemo(() => {
    let value = comments.get(api.session);
    if (!value) {
      value = new Map();
      comments.set(api.session, value);
    }
    return value;
  }, [api.session]);
  const [detail, setDetail] = useState<Detail | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false),
    [attempt, retry] = useState(0),
    [comment, setComment] = useState(() => {
      const pending = writer.snapshot().pending?.body as
        | DesignTaskCommand
        | undefined;
      return pending?.command === "comment" || pending?.command === "revise"
        ? pending.body
        : (cache.get(key) ?? "");
    });
  const callback = useRef(changed),
    appliedCallback = useRef(onCuesheetApplied),
    life = useRef(true);
  callback.current = changed;
  appliedCallback.current = onCuesheetApplied;
  useEffect(() => {
    life.current = true;
    return () => {
      life.current = false;
    };
  }, []);
  const parse = useCallback(
    (raw: unknown) => {
      const value = designTaskDetailSchema.parse(raw);
      if (
        value.workspaceId !== api.workspace ||
        value.actorId !== api.owner ||
        value.task.id !== id
      )
        throw Error("요청의 작업공간과 대상을 확인하지 못했습니다.");
      return value;
    },
    [api, id],
  );
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void api
      .request(`/communication/tasks/${id}`, { signal: abort.signal })
      .then((raw) => {
        if (!abort.signal.aborted && api.session.snapshot() === auth)
          setDetail(parse(raw));
      })
      .catch((e) => {
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        setError(messageFor(e));
        if (
          e instanceof RequestError &&
          (e.status === 403 || e.status === 404)
        ) {
          setDetail(null);
          if (e.status === 403)
            void api.session.refreshAccess().catch(() => {});
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, auth, id, attempt, parse]);
  useEffect(() => {
    if (!detail || detail.nextCursor || detail.task.read) return;
    const abort = new AbortController();
    void api
      .json<{ read: boolean }>(`/communication/tasks/${id}/read`, "PUT", {
        revision: detail.task.revision,
      })
      .then((r) => {
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        if (r.read !== true) throw Error("읽음 표시를 확인하지 못했습니다.");
        setDetail((old) =>
          old && old.task.revision === detail.task.revision
            ? { ...old, task: { ...old.task, read: true } }
            : old,
        );
        callback.current();
        window.dispatchEvent(new Event("focus"));
      })
      .catch((e) => {
        if (!abort.signal.aborted && api.session.snapshot() === auth)
          setError(messageFor(e));
      });
    return () => abort.abort();
  }, [api, auth, id, detail]);
  const finish = async (p: Promise<DesignTaskReceipt | null>) => {
    const body = writer.snapshot().pending?.body as
        | DesignTaskCommand
        | undefined,
      result = await p;
    if (!life.current || api.session.snapshot() !== auth) return null;
    if (result) {
      if (body?.command === "comment" || body?.command === "revise") {
        setComment("");
        cache.delete(key);
      }
      retry((n) => n + 1);
      callback.current();
      if (body?.command === "apply") appliedCallback.current?.();
      window.dispatchEvent(new Event("focus"));
    } else if (writer.snapshot().conflict) retry((n) => n + 1);
    return result;
  };
  const command = (value: "start" | "cancel" | "comment" | "revise") => {
    if (!detail) return;
    void finish(
      writer.execute(
        "design.task.write",
        "/communication/tasks/commands",
        "POST",
        {
          command: value,
          taskId: id,
          expectedRevision: detail.task.revision,
          ...(value === "comment" || value === "revise"
            ? { body: comment }
            : {}),
        },
      ),
    );
  };
  const more = async () => {
    if (!detail?.nextCursor || loading) return;
    setLoading(true);
    setError("");
    try {
      const value = parse(
        await api.request(
          `/communication/tasks/${id}?after=${detail.nextCursor}`,
        ),
      );
      if (!life.current || api.session.snapshot() !== auth) return;
      if (value.task.revision !== detail.task.revision) {
        setDetail(value);
        retry((n) => n + 1);
        throw Error("대화가 바뀌었습니다. 최신 대화를 확인하세요.");
      }
      const known = new Set(detail.messages.map((m) => m.id));
      if (value.messages.some((m) => known.has(m.id)))
        throw Error("대화 페이지를 확인하지 못했습니다.");
      setDetail({
        ...value,
        messages: [...detail.messages, ...value.messages],
      });
    } catch (e) {
      if (life.current && api.session.snapshot() === auth)
        setError(messageFor(e));
    } finally {
      if (life.current) setLoading(false);
    }
  };
  const locked =
    loading || state.busy || !!state.pending || !!detail?.nextCursor;
  return (
    <div className="comm-task-detail">
      {loading && <p role="status">{tr("요청을 확인하는 중…")}</p>}
      {detail && (
        <>
          <div className="comm-context">
            <Status>
              {detail.task.needsReview
                ? tr("재확인 필요")
                : designTaskLabel[detail.task.status]}
            </Status>
            <span>{detail.task.cuesheetTitle}</span>
            <Link
              to={`/cuesheets/${detail.task.cuesheetId}/`}
              search={{
                workspace: api.workspace,
                selection:
                  detail.task.entryId ?? detail.task.sectionId ?? undefined,
              }}
              className="quiet-link"
            >
              {tr("큐시트에서 보기 ")}
              <ArrowUpRight size={14} />
            </Link>
          </div>
          <h3>{detail.task.title}</h3>
          <p className="comm-body">{detail.task.body}</p>
          <div className="comm-meta">
            <span>
              {tr("요청 · {{value0}}", { value0: detail.task.author.label })}
            </span>
            <span>
              {tr("담당 · {{value0}}", {
                value0: detail.task.assignee?.label ?? tr("디자인팀 대기"),
              })}
            </span>
            <span>
              {tr("마감 ·{{value0}}{{value1}}", {
                value0: " ",
                value1: detail.task.due
                  ? new Date(detail.task.due).toLocaleString("ko-KR")
                  : tr("미지정"),
              })}
            </span>
          </div>
          {detail.task.targetMissing && (
            <p role="alert">
              {tr(
                "요청 대상이 삭제되었습니다. 기록과 대화는 보존되며 새 작업을 시작할 수 없습니다.",
              )}
            </p>
          )}
          <div className="comm-actions">
            {detail.task.canStart && (
              <Button disabled={locked} onClick={() => command("start")}>
                {tr("작업 맡기")}
              </Button>
            )}
            {detail.task.canCancel && (
              <Button
                variant="outline"
                disabled={locked}
                onClick={() => {
                  if (
                    window.confirm(
                      "이 디자인 요청을 취소할까요? 대화와 기록은 유지됩니다.",
                    )
                  )
                    command("cancel");
                }}
              >
                {tr("요청 취소")}
              </Button>
            )}
          </div>
          {["working", "review", "applied"].includes(detail.task.status) && (
            <DesignTaskResult
              key={`${id}:${detail.task.result?.id ?? "initial"}`}
              task={detail.task}
              epoch={attempt}
              locked={locked}
              busy={state.busy}
              pending={!!state.pending}
              recoveryLabel={
                state.recovery === "retry"
                  ? tr("같은 요청 재시도")
                  : tr("결과 확인")
              }
              execute={async (body) =>
                !!(await finish(
                  writer.execute(
                    "design.task.write",
                    "/communication/tasks/commands",
                    "POST",
                    body,
                  ),
                ))
              }
              recover={async () =>
                !!(await finish(
                  state.recovery === "retry"
                    ? writer.retry()
                    : writer.recover(),
                ))
              }
              refresh={() => retry((n) => n + 1)}
            />
          )}
          <ol className="comm-messages" aria-label={tr("요청 대화")}>
            {detail.messages.map((m) => (
              <li key={m.id} className={m.system ? "system" : ""}>
                <small>
                  {m.author.label} ·{" "}
                  {new Date(m.createdAt).toLocaleString(formatLocale())}
                </small>
                <p className="comm-body">{m.body}</p>
              </li>
            ))}
          </ol>
          {detail.nextCursor && (
            <Button
              variant="outline"
              disabled={loading || state.busy || !!state.pending}
              onClick={() => void more()}
            >
              {tr("대화 더 보기")}
            </Button>
          )}
          {detail.task.canComment && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!locked && comment.trim()) command("comment");
              }}
            >
              <label htmlFor="design-task-comment">{tr("댓글")}</label>
              <textarea
                id="design-task-comment"
                rows={3}
                maxLength={4000}
                value={comment}
                disabled={locked}
                placeholder={tr("의견을 남겨 주세요.")}
                onChange={(e) => {
                  setComment(e.target.value);
                  cache.set(key, e.target.value);
                  writer.clearError();
                }}
              />
              <div className="comm-actions">
                {detail.task.canReview && detail.task.status === "review" && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={locked || !comment.trim()}
                    onClick={() => command("revise")}
                  >
                    {tr("수정 요청")}
                  </Button>
                )}
                <Button type="submit" disabled={locked || !comment.trim()}>
                  {tr("댓글 보내기")}
                </Button>
              </div>
            </form>
          )}
        </>
      )}
      {state.pending && (
        <Button
          disabled={state.busy}
          onClick={() =>
            void finish(
              state.recovery === "retry" ? writer.retry() : writer.recover(),
            )
          }
        >
          {state.recovery === "retry"
            ? tr("같은 요청 재시도")
            : tr("결과 확인")}
        </Button>
      )}
      {error && <p role="alert">{tr(error)}</p>}
      {state.error && <p role="alert">{state.error}</p>}
      <Button
        variant="ghost"
        disabled={state.busy || !!state.pending || loading}
        onClick={() => retry((n) => n + 1)}
      >
        {tr("최신 요청 확인")}
      </Button>
    </div>
  );
}
