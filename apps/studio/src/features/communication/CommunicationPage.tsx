import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import type { PaginationState, SortingState } from "@tanstack/react-table";
import {
  ArrowLeft,
  Bell,
  CheckCheck,
  Inbox,
  Pin,
  PinOff,
  Plus,
  Search,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { emptyDateFilter } from "../../components/broadcast-date";
import { Status } from "../../components/ui";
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
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../components/ui/tabs";
import { formatLocale, tr, useLocale } from "../../i18n";
import { type Item, pageById } from "../../model";
import { useMock } from "../../state";
import { canDesignUsage } from "../graphic-editor/graphic-usage";
import {
  CollectionPagination,
  CollectionTable,
  type Column,
  useCollectionTable,
} from "../library/CollectionTable";
import { useResourceInfo } from "../library/resources";
import { usePrograms } from "../program/program-data";
import { useCommunication } from "./communication";
import {
  type Announcement,
  canAnnounce,
  finished,
  myTurn,
  personName,
  taskNeedsReview,
} from "./communication-model";
import { TaskDetail } from "./DesignRequests";
import "./communication.css";

const noticeDrafts = new Map<
  string,
  { title: string; body: string; programId: string; pinned: boolean }
>();
type ListState = {
  query: string;
  program: string;
  subset: string;
  sorting: SortingState;
  pagination: PaginationState;
};
const listStates = new Map<string, ListState>();
const dateLabel = (date: string) =>
  new Date(date).toLocaleDateString(formatLocale());

export function CommunicationPage() {
  useLocale();
  const { person, workspace } = useMock();
  const search = useLocation({ select: (l) => l.searchStr });
  const params = new URLSearchParams(search);
  const tab = ["news", "announcements"].includes(params.get("tab") ?? "")
    ? "news"
    : "tasks";
  return (
    <CommunicationList key={`${workspace.id}:${person.id}:${tab}`} tab={tab} />
  );
}

function CommunicationList({ tab }: { tab: string }) {
  useLocale();
  const { person, workspace } = useMock();
  const { data } = usePrograms();
  const comm = useCommunication();
  const navigate = useNavigate();
  const params = new URLSearchParams(
    useLocation({ select: (l) => l.searchStr }),
  );
  const resourceId =
    params.get("resourcePage") === "cuesheets" ? params.get("resource") : null;
  const cue = data.cues.find((c) => c.id === resourceId);
  const selected = params.get("item");
  const fromDashboard = params.get("fromDashboard");
  const key = `${workspace.id}:${person.id}:${tab}:${resourceId ?? ""}`;
  const [filter, setFilter] = useState<ListState>(
    () =>
      listStates.get(key) ?? {
        query: "",
        program: "all",
        subset: resourceId ? "all" : "mine",
        sorting: [],
        pagination: { pageIndex: 0, pageSize: 10 },
      },
  );
  const [composing, setComposing] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const createOpener = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const page = pageById("communication");
  const info = useResourceInfo(page);
  const change = (patch: Partial<ListState>, reset = true) => {
    const next = {
      ...filter,
      ...(reset ? { pagination: { ...filter.pagination, pageIndex: 0 } } : {}),
      ...patch,
    };
    setFilter(next);
    listStates.set(key, next);
  };
  const visit = (patch: Record<string, string | undefined>) =>
    void navigate({
      to: "/communication/",
      search: { ...Object.fromEntries(params), ...patch },
      resetScroll: false,
    });
  const select = (id: string) => {
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    visit({ item: id });
  };
  const tasks = comm.tasks.filter((t) => !resourceId || t.cueId === resourceId);
  const task = comm.tasks.find(
    (t) =>
      t.id === selected ||
      comm.events.some((e) => e.id === selected && e.targetId === t.id),
  );
  const notice = comm.state.announcements.find(
    (n) =>
      n.id === selected ||
      comm.events.some((e) => e.id === selected && e.targetId === n.id),
  );
  const news = comm.events.find(
    (e) => e.id === selected && e.kind === "notice",
  );
  const isUnread = (id: string) =>
    comm.events.some((e) => e.targetId === id && !comm.read.includes(e.id));
  const titleFor = (item: Item) => (
    <button
      type="button"
      className="table-title"
      aria-label={item.title}
      data-resource-id={item.id}
      aria-pressed={selected === item.id}
      onClick={() => select(item.id)}
    >
      {tab === "news" &&
        comm.state.announcements.some((a) => a.id === item.id) && (
          <span className="comm-kind">{tr("공지")}</span>
        )}
      <strong>{item.title}</strong>
      {isUnread(item.id) && <span className="comm-new">{tr("새 소식")}</span>}
    </button>
  );
  const columns: Column[] = [
    {
      id: "name",
      label: tab === "tasks" ? "요청" : "제목",
      width: 300,
      render: titleFor,
    },
    {
      id: "program",
      get label() {
        return tr("대상");
      },
      width: 130,
      render: (i) => i.program,
    },
    {
      id: "owner",
      label: tab === "tasks" ? "담당자" : "관련자",
      width: 95,
      render: (i) => i.owner,
    },
    {
      id: "status",
      get label() {
        return tr("상태");
      },
      width: 105,
      render: (i) => <Status>{i.status}</Status>,
    },
    {
      id: "changed",
      label: tab === "tasks" ? "마감" : "날짜",
      width: 130,
      render: (i) => i.date,
      value: (i) =>
        tab === "tasks"
          ? comm.tasks.find((t) => t.id === i.id)?.due || "9999"
          : (comm.state.announcements.find((a) => a.id === i.id)?.createdAt ??
            comm.events.filter((e) => e.targetId === i.id).at(-1)?.at ??
            ""),
    },
  ];
  const baseItem = (
    id: string,
    title: string,
    program: string,
    owner: string,
    status: string,
    date: string,
  ): Item => ({
    id,
    title,
    program,
    owner,
    status,
    date,
    detail: "",
    variant: 0,
  });
  const announcementItem = (a: Announcement) =>
    baseItem(
      a.id,
      a.title,
      data.programs.find((p) => p.id === a.programId)?.title ?? "작업공간 전체",
      personName(a.authorId),
      isUnread(a.id) ? "안 읽음" : "읽음",
      dateLabel(a.createdAt),
    );
  let items: Item[] = [];
  if (tab === "tasks")
    items = tasks
      .filter(
        (t) =>
          filter.subset === "all" ||
          (filter.subset === "mine"
            ? myTurn(
                t,
                person,
                data.cues.find((c) => c.id === t.cueId),
              )
            : filter.subset === "requested"
              ? t.authorId === person.id && !finished(t)
              : filter.subset === "team"
                ? !t.assigneeId && !finished(t)
                : finished(t)),
      )
      .map((t) => {
        const c = data.cues.find((c) => c.id === t.cueId);
        return baseItem(
          t.id,
          t.title,
          c?.title ?? "삭제된 큐시트",
          personName(t.assigneeId),
          c && taskNeedsReview(c, t) ? "재확인 필요" : t.status,
          t.due ? t.due.replace("T", " ") : "미지정",
        );
      });
  if (tab === "news") {
    const groups = new Map<string, typeof comm.events>();
    for (const e of comm.events)
      groups.set(e.targetId, [...(groups.get(e.targetId) ?? []), e]);
    // Authors also keep their own announcements in this shared board.
    for (const a of comm.state.announcements)
      if (!groups.has(a.id)) groups.set(a.id, []);
    const postedAt = (id: string, events: typeof comm.events) =>
      comm.state.announcements.find((a) => a.id === id)?.createdAt ??
      events.at(-1)?.at ??
      "";
    items = [...groups.entries()]
      .sort(([a, ae], [b, be]) =>
        postedAt(b, be).localeCompare(postedAt(a, ae)),
      )
      .map(([id, events]) => {
        const a = comm.state.announcements.find((a) => a.id === id);
        if (a?.pinned) return null;
        if (a) return announcementItem(a);
        const e = [...events].sort((a, b) => b.at.localeCompare(a.at))[0];
        if (!e) return null;
        const unread = events.some((item) => !comm.read.includes(item.id));
        const t = comm.tasks.find((t) => t.id === e.targetId);
        const context = t
          ? (data.cues.find((c) => c.id === t.cueId)?.title ?? "큐시트")
          : "작업공간 전체";
        return baseItem(
          e.targetId,
          e.title,
          context,
          t ? personName(t.assigneeId) : "시스템",
          unread ? "안 읽음" : "읽음",
          dateLabel(e.at),
        );
      })
      .filter((i): i is Item => !!i)
      .filter((i) => filter.subset !== "unread" || i.status === "안 읽음");
  }
  const pinned =
    tab === "news"
      ? comm.state.announcements
          .filter((a) => a.pinned)
          .map(announcementItem)
          .filter(
            (i) =>
              (filter.program === "all" || i.program === filter.program) &&
              `${i.title} ${i.program} ${i.owner}`
                .toLowerCase()
                .includes(filter.query.trim().toLowerCase()),
          )
      : [];
  const programs = [
    ...new Set(
      [
        ...items,
        ...(tab === "news"
          ? comm.state.announcements.map(announcementItem)
          : []),
      ].map((i) => i.program),
    ),
  ];
  const model = useCollectionTable({
    page,
    items,
    selectedId: selected,
    getInfo: info.get,
    onSelect: (item) => select(item.id),
    customColumns: columns,
    filter: {
      ...emptyDateFilter,
      archive: "all",
      query: filter.query,
      program: filter.program,
      status: "all",
    },
    sorting: filter.sorting,
    pagination: filter.pagination,
    onSortingChange: (value) =>
      change({
        sorting: typeof value === "function" ? value(filter.sorting) : value,
      }),
    onPaginationChange: (value) =>
      setFilter((current) => {
        const next = {
          ...current,
          pagination:
            typeof value === "function" ? value(current.pagination) : value,
        };
        listStates.set(key, next);
        return next;
      }),
  });
  const count = model.table.getFilteredRowModel().rows.length;
  useEffect(() => {
    const pages = Math.max(1, Math.ceil(count / filter.pagination.pageSize));
    setFilter((current) => {
      if (current.pagination.pageIndex < pages) return current;
      const next = {
        ...current,
        pagination: { ...current.pagination, pageIndex: pages - 1 },
      };
      listStates.set(key, next);
      return next;
    });
  }, [count, filter.pagination.pageSize, key]);
  return (
    <Tabs
      asChild
      value={tab}
      onValueChange={(value) => visit({ tab: value, item: undefined })}
    >
      <div className="page communication-page">
        <div className="page-heading">
          <div>
            <div className="eyebrow">{tr("워크스페이스")}</div>
            <h1 ref={titleRef} tabIndex={-1}>
              {tr("알림·소통")}
            </h1>
            <p>
              {cue
                ? `${cue.program} · ${cue.title}`
                : tab === "tasks"
                  ? tr("처리할 요청과 결과를 확인합니다.")
                  : tr("고정 공지와 내 작업의 새 소식을 확인합니다.")}
            </p>
          </div>
          {tab === "news" && canAnnounce(person) && (
            <Button ref={createOpener} onClick={() => setComposing(true)}>
              <Plus size={16} />
              {tr("새 공지")}
            </Button>
          )}
        </div>
        {fromDashboard && (
          <Link
            className="quiet-link"
            to="/dashboard/"
            search={{ item: fromDashboard }}
          >
            <ArrowLeft size={14} />
            {tr("대시보드로 돌아가기")}
          </Link>
        )}
        {resourceId && (
          <div className="comm-context">
            {cue ? (
              <Link
                to="/cuesheets/"
                search={{ item: cue.id }}
                className="quiet-link"
              >
                {tr("큐시트로 돌아가기")}
              </Link>
            ) : (
              <p role="alert">{tr("이 큐시트에 접근할 수 없습니다.")}</p>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                visit({
                  resource: undefined,
                  resourcePage: undefined,
                  item: undefined,
                })
              }
            >
              {tr("전체 소통 보기")}
            </Button>
          </div>
        )}
        <TabsList variant="line" asChild>
          <nav className="comm-tabs" aria-label={tr("소통 메뉴")}>
            {(
              [
                ["tasks", "내 할 일"],
                ["news", "소식"],
              ] as const
            ).map(([value, label]) => (
              <TabsTrigger value={value} key={value}>
                {value === "tasks" ? (
                  <CheckCheck size={14} aria-hidden="true" />
                ) : (
                  <Bell size={14} aria-hidden="true" />
                )}
                {label}
                {value === "tasks" && comm.mine.length > 0 && (
                  <span>{comm.mine.length}</span>
                )}
                {value === "news" && comm.unread > 0 && (
                  <span>{comm.unread}</span>
                )}
              </TabsTrigger>
            ))}
          </nav>
        </TabsList>
        <TabsContent value={tab}>
          <div className="comm-toolbar">
            <div className="comm-filters">
              {tab === "tasks" &&
                [
                  ["mine", "내 차례"],
                  ["requested", "요청한 일"],
                  ...(canDesignUsage(person) ? [["team", "팀 대기"]] : []),
                  ["done", "완료"],
                  ["all", "전체"],
                ].map(([value, label]) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={filter.subset === value ? "secondary" : "ghost"}
                    aria-pressed={filter.subset === value}
                    onClick={() => change({ subset: value })}
                  >
                    {label}
                  </Button>
                ))}
              {tab === "news" && (
                <>
                  <Button
                    size="sm"
                    variant={filter.subset !== "unread" ? "secondary" : "ghost"}
                    onClick={() => change({ subset: "all" })}
                  >
                    {tr("전체")}
                  </Button>
                  <Button
                    size="sm"
                    variant={filter.subset === "unread" ? "secondary" : "ghost"}
                    onClick={() => change({ subset: "unread" })}
                  >
                    {tr("안 읽음")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!comm.unread}
                    onClick={() =>
                      comm.execute({
                        type: "read",
                        eventIds: comm.events.map((e) => e.id),
                      })
                    }
                  >
                    <CheckCheck size={15} />
                    {tr("모두 읽음")}
                  </Button>
                </>
              )}
            </div>
            <div className="comm-search">
              <Search size={16} />
              <Input
                aria-label={tr("알림·소통 검색")}
                placeholder={tr("제목·대상·담당자 검색")}
                value={filter.query}
                onChange={(e) => change({ query: e.target.value })}
              />
              <select
                aria-label={tr("소통 대상 필터")}
                value={filter.program}
                onChange={(e) => change({ program: e.target.value })}
              >
                <option value="all">{tr("모든 대상")}</option>
                {programs.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </div>
          </div>
          {tab === "news" && pinned.length > 0 && (
            <section className="panel comm-pinned" aria-label={tr("고정 공지")}>
              <h2>
                <Pin size={16} />
                {tr("고정 공지")}
              </h2>
              {pinned.map((i) => (
                <button
                  key={i.id}
                  type="button"
                  data-pinned-id={i.id}
                  onClick={() => select(i.id)}
                >
                  <Pin size={14} />
                  <strong>{i.title}</strong>
                  <span>{i.program}</span>
                  {isUnread(i.id) && (
                    <small className="comm-new">{tr("새 글")}</small>
                  )}
                </button>
              ))}
            </section>
          )}
          {count ? (
            <CollectionTable
              model={model}
              label={tab === "tasks" ? tr("할 일") : tr("소식")}
              selectedId={selected ?? undefined}
            />
          ) : (
            <div className="panel empty-state">
              <Inbox size={28} />
              <h3>
                {filter.query
                  ? tr("검색 결과가 없습니다")
                  : tab === "tasks"
                    ? tr("이 목록에 남은 작업이 없습니다")
                    : pinned.length
                      ? tr("그 밖의 소식이 없습니다")
                      : tr("표시할 소식이 없습니다")}
              </h3>
              {tab === "tasks" && (
                <p>
                  {tr(
                    "큐시트에서 디자인을 요청하거나, 요청한 일의 진행을 확인하세요.",
                  )}
                </p>
              )}
            </div>
          )}
          <CollectionPagination model={model} label={tr("소통")} />
        </TabsContent>
        <p className="comm-hint">
          {tr(
            "목업 · 요청·공지·읽음은 현재 세션에서 공유되며 새로고침하면 초기화됩니다.",
          )}
        </p>
        <Dialog
          open={!!selected}
          onOpenChange={(value) => {
            if (!value) visit({ item: undefined });
          }}
        >
          <DialogContent
            className="comm-detail"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              const target = opener.current?.isConnected
                ? opener.current
                : (document.querySelector<HTMLElement>(
                    `[data-resource-id="${CSS.escape(selected ?? "")}"], [data-pinned-id="${CSS.escape(selected ?? "")}"]`,
                  ) ?? titleRef.current);
              target?.focus({ preventScroll: true });
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {task ? tr("디자인 요청") : notice ? tr("공지") : tr("소식")}
              </DialogTitle>
              <DialogDescription>{workspace.name}</DialogDescription>
            </DialogHeader>
            {task ? (
              <TaskDetail key={task.id} task={task} />
            ) : notice ? (
              <AnnouncementDetail key={notice.id} notice={notice} />
            ) : news ? (
              <NewsDetail id={news.id} title={news.title} body={news.body} />
            ) : (
              <p role="alert">
                {tr("이 글을 찾을 수 없거나 접근할 수 없습니다.")}
              </p>
            )}
          </DialogContent>
        </Dialog>
        <AnnouncementComposer
          open={composing}
          onClosed={() => {
            if (!selected) createOpener.current?.focus({ preventScroll: true });
          }}
          onOpenChange={setComposing}
          onCreated={(id) => {
            setComposing(false);
            select(id);
          }}
        />
      </div>
    </Tabs>
  );
}

function AnnouncementDetail({ notice }: { notice: Announcement }) {
  useLocale();
  const { person } = useMock();
  const { data } = usePrograms();
  const { events, read, execute, error } = useCommunication();
  const unread = events
    .filter((e) => e.targetId === notice.id && !read.includes(e.id))
    .map((e) => e.id)
    .join(",");
  useEffect(() => {
    if (unread) execute({ type: "read", eventIds: unread.split(",") });
  }, [unread, execute]);
  return (
    <article>
      <div className="comm-context">
        <span>
          {data.programs.find((p) => p.id === notice.programId)?.title ??
            tr("작업공간 전체")}
        </span>
        {notice.pinned && (
          <span>
            <Pin size={14} />
            {tr("상단 고정")}
          </span>
        )}
      </div>
      <h3>{notice.title}</h3>
      <p className="comm-meta">
        {personName(notice.authorId)} · {dateLabel(notice.createdAt)}
      </p>
      <p className="comm-body">{notice.body}</p>
      {canAnnounce(person) && (
        <Button
          variant="outline"
          onClick={() =>
            execute({
              type: "pin",
              targetId: notice.id,
              pinned: !notice.pinned,
            })
          }
        >
          {notice.pinned ? <PinOff size={15} /> : <Pin size={15} />}
          {notice.pinned ? tr("고정 해제") : tr("상단에 고정")}
        </Button>
      )}
      {error && <p role="alert">{tr(error)}</p>}
    </article>
  );
}
function NewsDetail({
  id,
  title,
  body,
}: {
  id: string;
  title: string;
  body: string;
}) {
  useLocale();
  const { read, execute } = useCommunication();
  const unread = !read.includes(id);
  useEffect(() => {
    if (unread) execute({ type: "read", eventIds: [id] });
  }, [id, unread, execute]);
  return (
    <article>
      <Bell size={20} />
      <h3>{title}</h3>
      <p className="comm-body">{body}</p>
    </article>
  );
}
function AnnouncementComposer({
  open,
  onOpenChange,
  onCreated,
  onClosed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (id: string) => void;
  onClosed: () => void;
}) {
  useLocale();
  const { person, workspace } = useMock();
  const { data } = usePrograms();
  const { execute, error } = useCommunication();
  const key = `${workspace.id}:${person.id}`;
  const [form, setForm] = useState(
    () =>
      noticeDrafts.get(key) ?? {
        title: "",
        body: "",
        programId: "",
        pinned: true,
      },
  );
  const change = (patch: Partial<typeof form>) => {
    const next = { ...form, ...patch };
    setForm(next);
    noticeDrafts.set(key, next);
  };
  return (
    <Dialog open={open && canAnnounce(person)} onOpenChange={onOpenChange}>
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
            const id = execute({ type: "announce", ...form });
            if (id) {
              noticeDrafts.delete(key);
              setForm({ title: "", body: "", programId: "", pinned: true });
              onCreated(id);
            }
          }}
        >
          <label htmlFor="announcement-title">{tr("공지 제목")}</label>
          <Input
            id="announcement-title"
            value={form.title}
            maxLength={160}
            required
            onChange={(e) => change({ title: e.target.value })}
          />
          <label htmlFor="announcement-scope">{tr("공지 대상")}</label>
          <select
            id="announcement-scope"
            value={form.programId}
            onChange={(e) => change({ programId: e.target.value })}
          >
            <option value="">{tr("작업공간 전체")}</option>
            {data.programs
              .filter((p) => !p.archivedAt)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
          </select>
          <label htmlFor="announcement-body">{tr("공지 내용")}</label>
          <textarea
            id="announcement-body"
            rows={7}
            required
            maxLength={10000}
            value={form.body}
            onChange={(e) => change({ body: e.target.value })}
          />
          <label className="comm-check">
            <input
              type="checkbox"
              checked={form.pinned}
              onChange={(e) => change({ pinned: e.target.checked })}
            />
            {tr("게시판 상단에 고정")}
          </label>
          {error && <p role="alert">{tr(error)}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {tr("취소")}
            </Button>
            <Button
              type="submit"
              disabled={!form.title.trim() || !form.body.trim()}
            >
              {tr("공지 게시")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
