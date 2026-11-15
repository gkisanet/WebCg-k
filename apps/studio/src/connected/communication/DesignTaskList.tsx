import { useLocation, useNavigate } from "@tanstack/react-router";
import { type DesignTaskSummary, designTaskPageSchema } from "@webcg/contracts";
import { RefreshCw, Search } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Status } from "../../components/Status";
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
import { useWorkspaceApi } from "../context";
import { ResourceTable } from "../library/ResourceTable";
import { connectedSearchParams } from "../shell/route-search";
import { DesignTaskDetail, designTaskLabel } from "./DesignTaskDetail";

export function DesignTaskList() {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot),
    navigate = useNavigate(),
    params = connectedSearchParams(useLocation({ select: (l) => l.searchStr }));
  const scoped =
    params.get("resourcePage") === "cuesheets" ? params.get("resource") : null;
  const active = !["news", "announcements"].includes(params.get("tab") ?? "");
  const [subset, setSubset] = useState(scoped ? "all" : "mine"),
    [query, setQuery] = useState(""),
    [target, setTarget] = useState(scoped ?? "all"),
    [before, setBefore] = useState<string | null>(null),
    [next, setNext] = useState<string | null>(null),
    [items, setItems] = useState<DesignTaskSummary[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false),
    [designer, setDesigner] = useState(false),
    [attempt, retry] = useState(0),
    [loadedKey, setLoadedKey] = useState("");
  const opener = useRef<HTMLElement | null>(null),
    region = useRef<HTMLElement | null>(null),
    selected = active ? params.get("item") : null,
    filters = new URLSearchParams({
      subset,
      q: query.trim(),
      ...(target !== "all" ? { cuesheetId: target } : {}),
      ...(before ? { before } : {}),
    }),
    filterKey = filters.toString();
  const allowed = api.allowed("draft.read");
  useEffect(() => {
    void attempt;
    if (!allowed || !active) return;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void api
      .request(`/communication/tasks?${filterKey}`, { signal: abort.signal })
      .then((raw) => {
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        const v = designTaskPageSchema.parse(raw);
        if (v.workspaceId !== api.workspace || v.actorId !== api.owner)
          throw Error("작업 목록의 계정과 공간을 확인하지 못했습니다.");
        setItems(v.items);
        setNext(v.nextCursor);
        setDesigner(v.canDesign);
        setLoadedKey(filterKey);
      })
      .catch((e) => {
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        setError(messageFor(e));
        if (e instanceof RequestError && e.status === 403) {
          setItems([]);
          setDesigner(false);
          void api.session.refreshAccess().catch(() => {});
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, auth, allowed, active, filterKey, attempt]);
  useEffect(() => {
    if (!allowed || !active) return;
    const refresh = () => retry((n) => n + 1),
      timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [allowed, active]);
  const visit = (item?: string) =>
    void navigate({
      to: "/communication/",
      search: {
        workspace: api.workspace,
        tab: "tasks",
        ...(scoped ? { resourcePage: "cuesheets", resource: scoped } : {}),
        ...(item ? { item } : {}),
      },
    });
  // Keep list filters mounted across tabs, but its portal must belong only to
  // the tasks tab. A News delivery key is not a task-detail UUID.
  if (!active) return null;
  if (!allowed)
    return <p role="alert">{tr("작업을 확인할 권한이 없습니다.")}</p>;
  return (
    <section aria-label={tr("내 할 일 목록")} ref={region} tabIndex={-1}>
      <div className="comm-toolbar">
        <div className="comm-filters">
          {[
            ["mine", "내 차례"],
            ["requested", "요청한 일"],
            ["team", "팀 대기"],
            ["done", "완료"],
            ["all", "전체"],
          ]
            .filter(([v]) => v !== "team" || designer)
            .map(([v, label]) => (
              <Button
                key={v}
                size="sm"
                variant={subset === v ? "secondary" : "ghost"}
                aria-pressed={subset === v}
                onClick={() => {
                  setSubset(v ?? "mine");
                  setBefore(null);
                }}
              >
                {tr(label ?? "")}
              </Button>
            ))}
        </div>
        <div className="comm-search">
          <Search size={16} />
          <Input
            aria-label={tr("알림·소통 검색")}
            placeholder={tr("제목·대상·담당자 검색")}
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
            disabled={!!scoped}
            onChange={(e) => {
              setTarget(e.target.value);
              setBefore(null);
            }}
          >
            <option value="all">{tr("모든 대상")}</option>
            {[
              ...new Map(
                items.map((i) => [i.cuesheetId, i.cuesheetTitle]),
              ).entries(),
            ].map(([id, title]) => (
              <option key={id} value={id}>
                {title}
              </option>
            ))}
            {target !== "all" &&
              !items.some((i) => i.cuesheetId === target) && (
                <option value={target}>{tr("선택한 큐시트")}</option>
              )}
          </select>
          <Button
            variant="outline"
            size="icon"
            aria-label={tr("작업 목록 새로고침")}
            title={tr("작업 목록 새로고침")}
            disabled={loading}
            onClick={() => retry((n) => n + 1)}
          >
            <RefreshCw size={16} />
          </Button>
        </div>
      </div>
      {error && <p role="alert">{tr(error)}</p>}
      {loading ? (
        <p role="status">{tr("작업을 불러오는 중…")}</p>
      ) : (
        <ResourceTable
          rows={loadedKey === filterKey ? items : []}
          label={tr("디자인 요청 목록")}
          rowId={(i) => i.id}
          selectedId={selected ?? undefined}
          resetKey={filterKey}
          columns={[
            {
              id: "title",
              title: "요청",
              value: (i) => i.title,
              render: (i) => (
                <button
                  type="button"
                  className="table-title"
                  data-resource-id={i.id}
                  onClick={(e) => {
                    opener.current = e.currentTarget;
                    visit(i.id);
                  }}
                >
                  <strong>{i.title}</strong>
                  {!i.read && <span className="comm-new">{tr("새 소식")}</span>}
                </button>
              ),
            },
            { id: "target", title: "대상", value: (i) => i.cuesheetTitle },
            {
              id: "owner",
              title: "담당자",
              value: (i) => i.assignee?.label ?? "디자인팀 대기",
            },
            {
              id: "status",
              title: "상태",
              value: (i) =>
                i.needsReview ? "재확인 필요" : designTaskLabel[i.status],
              render: (i) => (
                <Status>
                  {i.needsReview
                    ? tr("재확인 필요")
                    : designTaskLabel[i.status]}
                </Status>
              ),
            },
            {
              id: "due",
              title: "마감",
              value: (i) => i.due ?? "9999",
              render: (i) =>
                i.due
                  ? new Date(i.due).toLocaleString(formatLocale())
                  : "미지정",
            },
          ]}
        />
      )}
      <div className="handoff-toolbar">
        <Button
          variant="outline"
          disabled={!before || loading}
          onClick={() => setBefore(null)}
        >
          {tr("최근 요청")}
        </Button>
        <Button
          variant="outline"
          disabled={!next || loading}
          onClick={() => setBefore(next)}
        >
          {tr("이전 요청 더 보기")}
        </Button>
      </div>
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) visit();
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
            <DialogTitle>{tr("디자인 요청")}</DialogTitle>
            <DialogDescription>
              {tr(
                "요청 내용과 담당자·대화를 확인합니다. 읽음과 작업 완료는 별개입니다.",
              )}
            </DialogDescription>
          </DialogHeader>
          {selected && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(selected) ? (
            <DesignTaskDetail
              key={selected}
              id={selected}
              changed={() => retry((n) => n + 1)}
            />
          ) : (
            <p role="alert">{tr("요청 주소를 확인해 주세요.")}</p>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
