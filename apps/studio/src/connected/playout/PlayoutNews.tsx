import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  type CommunicationNewsCutoff,
  type CommunicationNewsItem,
  communicationNewsPageSchema,
  communicationNoticeDetailSchema,
} from "@webcg/contracts";
import { Bell, CheckCheck, ExternalLink, Pin, Search } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { formatLocale, tr, useLocale } from "../../i18n";
import { messageFor, RequestError } from "../../services/api";
import { DesignTaskDetail } from "../communication/DesignTaskDetail";
import { NoticeComposer } from "../communication/NoticeComposer";
import { NoticeDetail } from "../communication/NoticeDetail";
import { ThreadNewsDetail } from "../communication/ThreadNewsDetail";
import { useWorkspaceApi } from "../context";
import { ResourceTable } from "../library/ResourceTable";
import { connectedSearchParams } from "../shell/route-search";

const newsTitle = (n: CommunicationNewsItem) =>
  n.type === "playout"
    ? `${n.projectTitle} · 큐시트 변경`
    : n.type === "notice"
      ? n.notice.title
      : n.type === "task"
        ? `디자인 요청 · ${n.task.title}`
        : n.thread.title;
const eventTitle = (n: Extract<CommunicationNewsItem, { type: "thread" }>) =>
  ({
    announcement: "공지",
    question: "문의",
    reply: "답변",
    status: "상태 변경",
  })[n.event];

export function PlayoutNews({
  compose = false,
  closeComposer = () => {},
  onComposerClosed,
}: {
  compose?: boolean;
  closeComposer?: () => void;
  onComposerClosed?: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const allowed = api.allowed("draft.read");
  const params = connectedSearchParams(
    useLocation({ select: (l) => l.searchStr }),
  );
  const rawSelectedId = params.get("item");
  const selectedId =
    rawSelectedId && /^[1-9]\d*$/.test(rawSelectedId)
      ? `source:${rawSelectedId}`
      : rawSelectedId;
  const navigate = useNavigate();
  const opener = useRef<HTMLElement | null>(null);
  const region = useRef<HTMLElement | null>(null);
  const [pinned, setPinned] = useState<CommunicationNewsItem[]>([]);
  const [canManageNotices, setCanManageNotices] = useState(false);
  const [items, setItems] = useState<CommunicationNewsItem[]>([]);
  const [detail, setDetail] = useState<CommunicationNewsItem | null>(null);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState("all");
  const [unread, setUnread] = useState(false);
  const [before, setBefore] = useState<string | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [through, setThrough] = useState<CommunicationNewsCutoff | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [marking, setMarking] = useState(false);
  const [loadedKey, setLoadedKey] = useState("");
  const filters = new URLSearchParams({
    q: query.trim(),
    ...(target !== "all" ? { target } : {}),
  });
  const filterKey = filters.toString();
  const listKey = JSON.stringify([
    api.workspace,
    api.owner,
    filterKey,
    unread,
    before,
  ]);
  const parse = useCallback(
    (value: unknown) => {
      const response = communicationNewsPageSchema.parse(value);
      if (
        response.workspaceId !== api.workspace ||
        response.actorId !== api.owner
      )
        throw Error("알림의 작업공간과 계정을 확인하지 못했습니다.");
      return response;
    },
    [api],
  );
  useEffect(() => {
    void attempt;
    if (!allowed) return;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void api
      .request(
        `/communication/news?${filterKey}&unread=${unread}${before ? `&before=${before}` : ""}`,
        { signal: abort.signal },
      )
      .then((value) => {
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        const data = parse(value);
        setItems(data.items);
        setPinned(data.pinned);
        setCanManageNotices(data.canManageNotices);
        setNext(data.nextCursor);
        setThrough(data.through);
        setLoadedKey(listKey);
      })
      .catch((e) => {
        if (!abort.signal.aborted && api.session.snapshot() === auth) {
          setError(messageFor(e));
          if (e instanceof RequestError && e.status === 403) {
            setItems([]);
            setPinned([]);
            setCanManageNotices(false);
            setDetail(null);
            void api.session.refreshAccess().catch(() => {});
          }
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, auth, allowed, filterKey, unread, before, attempt, parse, listKey]);
  useEffect(() => {
    setDetail(null);
    if (!selectedId || !allowed) return;
    const abort = new AbortController();
    void api
      .request(`/communication/news?item=${encodeURIComponent(selectedId)}`, {
        signal: abort.signal,
      })
      .then((value) => {
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        const data = parse(value);
        if (data.items.length !== 1 || data.items[0]?.id !== selectedId)
          throw Error("소식이 삭제되었거나 현재 권한으로 확인할 수 없습니다.");
        setDetail(data.items[0]);
      })
      .catch((e) => {
        if (!abort.signal.aborted && api.session.snapshot() === auth)
          setError(messageFor(e));
      });
    return () => abort.abort();
  }, [api, auth, allowed, selectedId, parse]);
  useEffect(() => {
    if (!allowed) return;
    const refresh = () => retry((n) => n + 1);
    const timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [allowed]);
  const mark = async (item?: CommunicationNewsItem) => {
    if (
      marking ||
      !allowed ||
      (item && item.type !== "playout") ||
      (!item && (!through || loading || loadedKey !== listKey))
    )
      return;
    setMarking(true);
    setError("");
    try {
      const result = await api.json<{ read: boolean }>(
        item
          ? `/playout-source-notifications/${item.id.slice(7)}/read`
          : "/communication/news/read",
        "PUT",
        item
          ? {}
          : {
              through,
              q: query.trim(),
              ...(target !== "all" ? { target } : {}),
            },
      );
      if (api.session.snapshot() !== auth) return;
      if (result.read !== true)
        throw Error("읽음 표시 결과를 확인하지 못했습니다.");
      if (item)
        setItems((old) =>
          old.map((n) => (n.id === item.id ? { ...n, read: true } : n)),
        );
      if (item)
        setDetail((old) =>
          old?.id === item.id ? { ...old, read: true } : old,
        );
      window.dispatchEvent(new Event("focus"));
    } catch (e) {
      if (api.session.snapshot() === auth) {
        setError(messageFor(e));
        if (e instanceof RequestError && e.status === 403) {
          setItems([]);
          setPinned([]);
          setCanManageNotices(false);
          setDetail(null);
          void api.session.refreshAccess().catch(() => {});
        }
      }
    } finally {
      setMarking(false);
    }
  };
  if (!allowed)
    return (
      <section className="panel connected-empty" aria-label={tr("소식")}>
        <Bell size={24} />
        <p>{tr("소식을 확인할 권한이 없습니다.")}</p>
      </section>
    );
  return (
    <section
      className="playout-news"
      aria-label={tr("소식 목록")}
      ref={region}
      tabIndex={-1}
    >
      <div className="comm-toolbar">
        <div className="comm-filters">
          <Button
            size="sm"
            variant={!unread ? "secondary" : "ghost"}
            aria-pressed={!unread}
            onClick={() => {
              setUnread(false);
              setBefore(null);
            }}
          >
            {tr("전체")}
          </Button>
          <Button
            size="sm"
            variant={unread ? "secondary" : "ghost"}
            aria-pressed={unread}
            onClick={() => {
              setUnread(true);
              setBefore(null);
            }}
          >
            {tr("안 읽음")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={
              marking ||
              loading ||
              loadedKey !== listKey ||
              !through ||
              ![...items, ...pinned].some((n) => !n.read)
            }
            onClick={() => void mark()}
          >
            <CheckCheck size={15} />
            {tr("모두 읽음")}
          </Button>
        </div>
        <div className="comm-search">
          <Search size={16} />
          <Input
            aria-label={tr("알림·소통 검색")}
            placeholder={tr("제목·대상 검색")}
            maxLength={160}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setBefore(null);
            }}
          />
          <select
            aria-label={tr("소통 대상 필터")}
            value={target}
            onChange={(e) => {
              setTarget(e.target.value);
              setBefore(null);
            }}
          >
            <option value="all">{tr("모든 대상")}</option>
            {Array.from(
              new Map(
                [...pinned, ...items].map((n) =>
                  n.type === "playout"
                    ? [`project:${n.projectId}`, n.projectTitle]
                    : n.type === "notice"
                      ? [
                          n.notice.programId
                            ? `program:${n.notice.programId}`
                            : `workspace:${api.workspace}`,
                          n.notice.programTitle ?? "작업공간 전체",
                        ]
                      : n.type === "task"
                        ? [
                            `cuesheet:${n.task.cuesheetId}`,
                            n.task.cuesheetTitle,
                          ]
                        : [
                            `${n.thread.target.kind}:${n.thread.target.id}`,
                            n.thread.targetTitle,
                          ],
                ),
              ),
            ).map(([id, title]) => (
              <option key={id} value={id}>
                {title}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="comm-hint">
        {tr(
          "공지·문의·답변·디자인 요청과 송출 프로젝트의 큐시트 변경 소식입니다. 읽음은 작업 완료·문의 해결·프로젝트 반영·실제 출력 확인과 별개입니다. ‘모두 읽음’은 현재 검색·대상의 조회 시점까지 받은 소식에 적용됩니다.",
        )}
      </p>
      <Button
        variant="quiet"
        disabled={loading}
        onClick={() => retry((n) => n + 1)}
      >
        {tr("소식 새로고침")}
      </Button>
      {error && <p role="alert">{tr(error)}</p>}
      {loadedKey === listKey && pinned.length > 0 && (
        <section className="panel comm-pinned" aria-label={tr("고정 공지")}>
          <h2>
            <Pin size={16} />
            {tr("고정 공지")}
          </h2>
          {pinned.map((n) =>
            n.type === "notice" ? (
              <button
                type="button"
                key={n.id}
                data-pinned-id={n.id}
                onClick={(e) => {
                  opener.current = e.currentTarget;
                  void navigate({
                    to: "/communication/",
                    search: {
                      workspace: api.workspace,
                      tab: "news",
                      item: n.id,
                    },
                  });
                }}
              >
                <strong>{n.notice.title}</strong>
                <span>{n.notice.programTitle ?? tr("작업공간 전체")}</span>
                {!n.read && <small>{tr("안 읽음")}</small>}
              </button>
            ) : null,
          )}
        </section>
      )}
      {loading ? (
        <p role="status">{tr("소식을 불러오는 중…")}</p>
      ) : (
        <ResourceTable
          rows={
            loadedKey === listKey ? items.filter((n) => !unread || !n.read) : []
          }
          label={tr("소식")}
          rowId={(n) => n.id}
          selectedId={selectedId ?? undefined}
          resetKey={`${filterKey}:${before}:${unread}`}
          columns={[
            {
              id: "title",
              title: "제목",
              value: (n) => newsTitle(n),
              render: (n) => (
                <button
                  type="button"
                  className="table-title"
                  aria-label={
                    n.type === "playout"
                      ? tr("{{value0}} · 큐시트 r{{value1}} 변경 소식", {
                          value0: n.projectTitle,
                          value1: n.cuesheetRevision,
                        })
                      : n.type === "notice"
                        ? tr("{{value0}} · 공지 소식", {
                            value0: n.notice.title,
                          })
                        : n.type === "task"
                          ? tr("{{value0}} · 디자인 요청 소식", {
                              value0: n.task.title,
                            })
                          : tr("{{value0}} · {{value1}} 소식", {
                              value0: n.thread.title,
                              value1: eventTitle(n),
                            })
                  }
                  onClick={(event) => {
                    opener.current = event.currentTarget;
                    void navigate({
                      to: "/communication/",
                      search: {
                        workspace: api.workspace,
                        tab: "news",
                        item: n.id,
                      },
                    });
                  }}
                >
                  <strong>{newsTitle(n)}</strong>
                  {n.type === "notice" && <small>{tr("공지")}</small>}
                  {n.type === "thread" && <small>{eventTitle(n)}</small>}
                  {n.type === "task" && <small>{tr("디자인 요청")}</small>}
                  {!n.read && <span className="comm-new">{tr("새 소식")}</span>}
                </button>
              ),
            },
            {
              id: "target",
              title: "대상",
              value: (n) =>
                n.type === "playout"
                  ? n.cuesheetTitle
                  : n.type === "notice"
                    ? (n.notice.programTitle ?? "작업공간 전체")
                    : n.type === "task"
                      ? n.task.cuesheetTitle
                      : n.thread.targetTitle,
            },
            {
              id: "revision",
              title: "소식 버전",
              value: (n) =>
                n.type === "playout"
                  ? n.cuesheetRevision
                  : n.type === "notice"
                    ? n.notice.revision
                    : n.notificationRevision,
            },
            {
              id: "read",
              title: "상태",
              value: (n) => (n.read ? "읽음" : "안 읽음"),
            },
            {
              id: "date",
              title: "날짜",
              value: (n) => n.createdAt,
              render: (n) =>
                new Date(n.createdAt).toLocaleString(formatLocale()),
            },
          ]}
        />
      )}
      <div className="handoff-toolbar">
        <Button
          variant="quiet"
          disabled={!before || loading}
          onClick={() => setBefore(null)}
        >
          {tr("최근 소식")}
        </Button>
        <Button
          variant="quiet"
          disabled={!next || loading}
          onClick={() => setBefore(next)}
        >
          {tr("이전 소식 더 보기")}
        </Button>
      </div>
      <Dialog
        open={!!selectedId}
        onOpenChange={(open) => {
          if (!open)
            void navigate({
              to: "/communication/",
              search: { workspace: api.workspace, tab: "news" },
            });
        }}
      >
        <DialogContent
          className="comm-detail"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            (opener.current?.isConnected
              ? opener.current
              : region.current
            )?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {detail?.type === "task"
                ? tr("디자인 요청")
                : detail
                  ? newsTitle(detail)
                  : tr("소식")}
            </DialogTitle>
            <DialogDescription>
              {detail?.type === "notice"
                ? tr(
                    "작업공간·프로그램의 공지를 확인합니다. 상단 고정과 읽음은 별개입니다.",
                  )
                : detail?.type === "thread"
                  ? tr(
                      "관련 글과 답변을 확인합니다. 읽음과 문의 해결은 별개입니다.",
                    )
                  : detail?.type === "task"
                    ? tr(
                        "요청 내용과 담당자·대화를 확인합니다. 읽음과 작업 완료는 별개입니다.",
                      )
                    : tr(
                        "저장된 큐시트를 프로젝트와 비교하고 반영할 변경을 선택합니다.",
                      )}
            </DialogDescription>
          </DialogHeader>
          {detail?.type === "task" ? (
            <DesignTaskDetail
              key={detail.task.id}
              id={detail.task.id}
              changed={() => retry((n) => n + 1)}
            />
          ) : detail?.type === "notice" ? (
            <NoticeDetail
              key={detail.notice.id}
              id={detail.notice.id}
              changed={() => retry((n) => n + 1)}
            />
          ) : detail?.type === "thread" ? (
            <ThreadNewsDetail
              key={detail.id}
              notification={detail}
              onRead={() => window.dispatchEvent(new Event("focus"))}
            />
          ) : detail?.type === "playout" ? (
            <article>
              <p className="comm-context">
                {tr("{{value0}} · 저장 버전 r{{value1}}", {
                  value0: detail.cuesheetTitle,
                  value1: detail.cuesheetRevision,
                })}
              </p>
              <p className="comm-meta">
                {new Date(detail.createdAt).toLocaleString(formatLocale())} ·{" "}
                {detail.read ? tr("읽음") : tr("안 읽음")}
              </p>
              <p className="comm-body">
                {tr(
                  "프로젝트와 현재 출력은 유지됩니다. 변경 검토는 최신 저장본과 각 시퀀스의 반영 기준을 비교합니다. 소식의 버전을 그대로 자동 적용하지 않습니다.",
                )}
              </p>
              <div className="handoff-toolbar">
                <Button
                  variant="quiet"
                  className="ui-tonal-action"
                  disabled={marking || detail.read}
                  onClick={() => void mark(detail)}
                >
                  {tr("읽음 표시")}
                </Button>
                <Button asChild>
                  <Link
                    to={`/playout/${detail.projectId}/`}
                    search={{ workspace: api.workspace, source: "review" }}
                  >
                    <ExternalLink size={16} />
                    {tr("프로젝트에서 변경 확인")}
                  </Link>
                </Button>
              </div>
            </article>
          ) : (
            <p role="status">{error || tr("소식을 확인하는 중…")}</p>
          )}
          {detail && error && <p role="alert">{tr(error)}</p>}
        </DialogContent>
      </Dialog>
      {compose && canManageNotices && (
        <NoticeComposer
          close={closeComposer}
          onClosed={() => {
            if (onComposerClosed) onComposerClosed();
            else region.current?.focus({ preventScroll: true });
          }}
          created={(result) => {
            closeComposer();
            retry((n) => n + 1);
            void api
              .request(`/communication/notices/${result.noticeId}`)
              .then((raw) => {
                if (api.session.snapshot() !== auth) return;
                const value = communicationNoticeDetailSchema.parse(raw);
                if (
                  value.workspaceId !== api.workspace ||
                  value.actorId !== api.owner ||
                  value.notice.id !== result.noticeId
                )
                  throw Error("공지 대상을 확인하지 못했습니다.");
                void navigate({
                  to: "/communication/",
                  search: {
                    workspace: api.workspace,
                    tab: "news",
                    item: `notice:${value.notice.sequence}`,
                  },
                });
              })
              .catch((e) => {
                if (api.session.snapshot() === auth) setError(messageFor(e));
              });
          }}
        />
      )}
    </section>
  );
}
