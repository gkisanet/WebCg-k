import { Link } from "@tanstack/react-router";
import {
  type DesignTaskCommand,
  type DesignTaskContext,
  type DesignTaskSummary,
  designTaskContextSchema,
  type GraphicPublication,
  type GraphicUsage,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
  parseGraphicPublication,
} from "@webcg/contracts";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetRecord,
  messageFor,
  RequestError,
} from "../../services/api";
import type { StudioSession } from "../../services/session";
import { useWorkspaceApi } from "../context";
import { CuesheetItemEditor } from "../cuesheet/CuesheetItemEditor";
import {
  createItemEditorSession,
  type ItemEditorSession,
} from "../cuesheet/cuesheet-item-session";

type Draft = { designStamp: string; session: ItemEditorSession };
const drafts = new WeakMap<StudioSession, Map<string, Draft>>();
function candidateUsages(context: DesignTaskContext, task: DesignTaskSummary) {
  let section: string | null = null;
  return context.items
    .filter((item) => {
      if (isCuesheetSection(item)) section = item.id;
      return (
        isCuesheetGraphic(item) &&
        section === task.sectionId &&
        (!task.entryId || item.id === task.entryId)
      );
    })
    .filter(isCuesheetGraphic);
}
function ReviewPreview({
  usage,
  stamp,
  publications,
  onReady,
}: {
  usage: GraphicUsage;
  stamp: string;
  publications: Map<string, GraphicPublication>;
  onReady: (id: string, stamp: string, ready: boolean) => void;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    ready = useCallback(
      (value: boolean) => onReady(usage.id, stamp, value),
      [usage.id, stamp, onReady],
    );
  return (
    <UsagePreview
      api={api}
      blocks={[{ id: usage.id, usage }]}
      publications={publications}
      label={tr("검토 그래픽: {{value0}}", { value0: usage.title })}
      onReady={ready}
    />
  );
}
export function DesignTaskResult({
  task,
  epoch,
  locked,
  busy,
  pending,
  recoveryLabel,
  execute,
  recover,
  refresh,
}: {
  task: DesignTaskSummary;
  epoch: number;
  locked: boolean;
  busy: boolean;
  pending: boolean;
  recoveryLabel: string;
  execute: (body: DesignTaskCommand) => Promise<boolean>;
  recover: () => Promise<boolean>;
  refresh: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot),
    alive = useRef(true);
  const cache = useMemo(() => {
    let m = drafts.get(api.session);
    if (!m) {
      m = new Map();
      drafts.set(api.session, m);
    }
    return m;
  }, [api.session]);
  const key = JSON.stringify([
    api.owner,
    api.workspace,
    task.id,
    task.result?.id ?? "initial",
  ]);
  const [context, setContext] = useState<DesignTaskContext | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false),
    [attempt, retry] = useState(0),
    [target, select] = useState(task.entryId ?? ""),
    [session, setSession] = useState<ItemEditorSession | null>(
      () => cache.get(key)?.session ?? null,
    ),
    [publications, setPublications] = useState(
      new Map<string, GraphicPublication>(),
    ),
    [checked, check] = useState(""),
    [ready, setReady] = useState<
      Record<string, { stamp: string; ready: boolean }>
    >({});
  const callback = useRef(refresh);
  callback.current = refresh;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    void epoch;
    void attempt;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void api
      .request(`/communication/tasks/${task.id}/result-context`, {
        signal: abort.signal,
      })
      .then(async (raw) => {
        const value = designTaskContextSchema.parse(raw);
        if (
          value.workspaceId !== api.workspace ||
          value.actorId !== api.owner ||
          value.taskId !== task.id ||
          value.cue.id !== task.cuesheetId ||
          value.cue.workspaceId !== api.workspace
        )
          throw Error("결과의 작업공간과 대상을 확인하지 못했습니다.");
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        if (value.taskRevision !== task.revision) {
          callback.current();
          throw Error("요청이 바뀌었습니다. 최신 요청을 다시 확인하세요.");
        }
        const graphics = [
            ...candidateUsages(value, task),
            ...(value.review?.items ?? []),
            ...value.items
              .filter(isCuesheetGraphic)
              .filter((item) =>
                task.applied?.items.some((before) => before.id === item.id),
              ),
          ],
          refs = new Map(
            graphics.map((item) => [
              `${item.instance.definitionRef.id}@${item.instance.definitionRef.revision}`,
              item.instance.definitionRef,
            ]),
          );
        const loaded = await Promise.all(
          [...refs].map(async ([key, ref]) => {
            const pub = parseGraphicPublication(
              await api.request(
                `/publications/${ref.id}/revisions/${ref.revision}`,
                { signal: abort.signal },
              ),
            );
            if (
              pub.workspaceId !== api.workspace ||
              pub.definition.id !== ref.id ||
              pub.definition.revision !== ref.revision
            )
              throw Error("결과 게시본의 고정 버전을 확인하지 못했습니다.");
            return [key, pub] as const;
          }),
        );
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        setPublications(new Map(loaded));
        setContext(value);
      })
      .catch((cause) => {
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        setError(messageFor(cause));
        setContext(null);
        if (cause instanceof RequestError && cause.status === 403)
          void api.session.refreshAccess().catch(() => {});
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, auth, task, epoch, attempt]);
  const onReady = useCallback(
    (id: string, stamp: string, value: boolean) =>
      setReady((previous) =>
        previous[id]?.stamp === stamp && previous[id]?.ready === value
          ? previous
          : { ...previous, [id]: { stamp, ready: value } },
      ),
    [],
  );
  const record: CuesheetRecord | undefined = context
    ? { cuesheet: context.cue, items: context.items }
    : undefined;
  const candidates = context ? candidateUsages(context, task) : [],
    active = candidates.find((item) => item.id === target) ?? candidates[0];
  const createSession = () => {
    if (!record || !context || !active)
      throw Error("편집할 그래픽을 확인하세요.");
    const next = createItemEditorSession(record, candidates, active.id);
    if (task.entryId) {
      next.baseline = next.baseline.filter((item) => item.id === task.entryId);
      next.drafts = structuredClone(next.baseline);
    }
    if (task.result)
      next.drafts = next.drafts.map((item) => {
        const submitted = task.result?.drafts.find(
          (draft) => draft.id === item.id,
        );
        return submitted
          ? {
              ...item,
              instance: {
                ...item.instance,
                overrides: structuredClone(submitted.instance.overrides),
                editorOverrides: structuredClone(
                  submitted.instance.editorOverrides ?? {},
                ),
              },
            }
          : item;
      });
    cache.set(key, { designStamp: context.designStamp, session: next });
    return next;
  };
  const updateSession = (next: ItemEditorSession | null) => {
    setSession(next);
    if (next && context)
      cache.set(key, {
        designStamp: cache.get(key)?.designStamp ?? context.designStamp,
        session: next,
      });
    else cache.delete(key);
  };
  const send = async (body: DesignTaskCommand) => {
    const saved = await execute(body);
    if (!alive.current) return saved;
    if (saved) {
      cache.delete(key);
      setSession(null);
      check("");
      retry((n) => n + 1);
    } else retry((n) => n + 1);
    return saved;
  };
  const reviewItems =
      task.status === "review"
        ? (context?.review?.items ?? [])
        : task.status === "applied"
          ? (context?.items
              .filter(isCuesheetGraphic)
              .filter((item) =>
                task.applied?.items.some((before) => before.id === item.id),
              ) ?? [])
          : [],
    stamp =
      task.status === "applied"
        ? context?.applicationStamp
        : context?.review?.stamp;
  const allReady =
    !!stamp &&
    reviewItems.length > 0 &&
    reviewItems.every(
      (item) => ready[item.id]?.stamp === stamp && ready[item.id]?.ready,
    );
  const staleDraft =
    !!context &&
    !!cache.get(key) &&
    cache.get(key)?.designStamp !== context.designStamp;
  const html = context?.items.find(
    (item) => isCuesheetHtml(item) && item.id === task.entryId,
  );
  return (
    <div className="comm-result">
      {loading && (
        <p role="status">{tr("현재 방송 내용과 디자인 결과를 확인하는 중…")}</p>
      )}
      {error && <p role="alert">{tr(error)}</p>}
      {context && task.status === "working" && context.canSubmit && (
        <>
          <h4>{tr("제출할 그래픽")}</h4>
          {context.review?.error || staleDraft ? (
            <>
              <p role="alert">
                {context.review?.error ||
                  tr(
                    "편집 기준이 바뀌었습니다. 최신 게시본과 보정으로 다시 준비하세요.",
                  )}
              </p>
              <Button
                variant="outline"
                disabled={locked || loading}
                onClick={() =>
                  void send({
                    command: "prepare",
                    taskId: task.id,
                    expectedRevision: task.revision,
                  })
                }
              >
                {tr("최신 기준으로 다시 준비")}
              </Button>
            </>
          ) : active && record ? (
            <>
              <label htmlFor="design-task-result-target">
                {tr("대상 그래픽")}
              </label>
              <select
                id="design-task-result-target"
                disabled={locked || loading}
                value={active.id}
                onChange={(event) => select(event.target.value)}
              >
                {candidates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </select>
              <CuesheetItemEditor
                api={api}
                record={record}
                item={active}
                items={candidates}
                publications={publications}
                disabled={locked || loading}
                session={session ?? undefined}
                onSession={updateSession}
                apply={() => undefined}
                delivery={{
                  createSession,
                  pending,
                  busy,
                  recoveryLabel,
                  recover,
                  submit: (next) =>
                    send({
                      command: "submit",
                      taskId: task.id,
                      expectedRevision: task.revision,
                      result: {
                        designStamp:
                          cache.get(key)?.designStamp ?? context.designStamp,
                        baseline: next.baseline,
                        drafts: next.drafts,
                      },
                    }),
                }}
              />
            </>
          ) : html && isCuesheetHtml(html) ? (
            <p>
              {tr(
                "HTML 디자인은 원본 편집기에서 수정하고 게시한 뒤 큐시트 디자인 변경을 확인하세요.",
              )}{" "}
              <Link
                className="quiet-link"
                to={`/html-graphics/${html.ref.id}/edit`}
                search={{ workspace: api.workspace }}
              >
                {tr("HTML 원본 열기")}
              </Link>
            </p>
          ) : (
            <p>
              {tr(
                "큐시트의 요청 섹션에 그래픽을 담은 뒤 결과를 제출해 주세요.",
              )}
            </p>
          )}
        </>
      )}
      {context && ["review", "applied"].includes(task.status) && (
        <>
          <h4>
            {task.status === "review"
              ? tr("현재 방송 내용으로 결과 확인")
              : context.needsReview
                ? tr("내용 변경 후 재확인 필요")
                : tr("큐시트에 반영되었습니다")}
          </h4>
          {task.status === "review" && context.review?.error && (
            <p role="alert">{context.review.error}</p>
          )}
          {reviewItems.map((usage) => (
            <ReviewPreview
              key={`${usage.id}:${stamp}`}
              usage={usage}
              stamp={stamp ?? ""}
              publications={publications}
              onReady={onReady}
            />
          ))}
          {task.status === "applied" &&
            task.applied &&
            reviewItems.length !== task.applied.items.length && (
              <p role="alert">
                {tr(
                  "적용했던 항목이 삭제되었습니다. 기록은 유지되며 재확인할 수 없습니다.",
                )}
              </p>
            )}
          {task.status === "review" && context.review?.contentChanged && (
            <label className="comm-check">
              <input
                type="checkbox"
                disabled={locked || loading || !allReady}
                checked={checked === stamp}
                onChange={(event) =>
                  check(event.target.checked ? (stamp ?? "") : "")
                }
              />
              {tr("요청 이후 바뀐 문구·사진으로 결과를 확인했습니다.")}
            </label>
          )}
          {task.canReview && task.status === "review" && (
            <Button
              disabled={
                locked ||
                loading ||
                !allReady ||
                !!context.review?.error ||
                (context.review?.contentChanged && checked !== stamp)
              }
              onClick={() => {
                if (stamp)
                  void send({
                    command: "apply",
                    taskId: task.id,
                    expectedRevision: task.revision,
                    stamp,
                  });
              }}
            >
              {tr("큐시트에 적용")}
            </Button>
          )}
          {task.canReview &&
            task.status === "applied" &&
            context.needsReview && (
              <Button
                disabled={
                  locked ||
                  loading ||
                  !allReady ||
                  reviewItems.length !== task.applied?.items.length
                }
                onClick={() => {
                  if (stamp)
                    void send({
                      command: "recheck",
                      taskId: task.id,
                      expectedRevision: task.revision,
                      stamp,
                    });
                }}
              >
                {tr("변경된 항목 다시 확인")}
              </Button>
            )}
        </>
      )}
    </div>
  );
}
