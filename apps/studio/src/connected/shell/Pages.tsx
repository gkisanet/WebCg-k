import { Link, useLocation } from "@tanstack/react-router";
import { Download, Ellipsis, Pencil, Plus, Search, Upload } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Status } from "../../components/Status";
import { Button } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetRecord,
  type CuesheetSummary,
  messageFor,
  type Page,
} from "../../services/api";
import { useWorkspaceApi } from "../context";
import { CuesheetBasicInfo } from "../cuesheet/CuesheetBasicInfo";
import { CuesheetCreate } from "../cuesheet/CuesheetCreate";
import { CuesheetEpisodeCopy } from "../cuesheet/CuesheetEpisodeCopy";
import { CuesheetImport, downloadCue } from "../cuesheet/CuesheetExchange";
import type { BasicInfoPatch } from "../cuesheet/cuesheet-basic-info";
import { useCuesheetPreparation } from "../cuesheet/useCuesheetPreparation";
import { DashboardReturn } from "../dashboard/DashboardReturn";
import {
  ArchiveNavigation,
  ResourceArchiveAction,
} from "../library/ResourceArchiveAction";
import { ResourceTable } from "../library/ResourceTable";
import { connectedSearchParams } from "./route-search";

export { Dashboard } from "../dashboard/Dashboard";

export function Cuesheets() {
  useLocale();
  const api = useWorkspaceApi();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const search = connectedSearchParams(
    useLocation({ select: (l) => l.searchStr }),
  );
  const [creating, setCreating] = useState(false);
  const linkedProgramId = search.get("program") ?? "";
  const createOpener = useRef<HTMLButtonElement | null>(null);
  const [notice, setNotice] = useState("");
  const [copyId, setCopyId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const drafts = useRef(new Map<string, BasicInfoPatch>());
  const opener = useRef<HTMLButtonElement | null>(null);
  const openingDialog = useRef(false);
  const [items, setItems] = useState<CuesheetSummary[]>([]),
    [query, setQuery] = useState(""),
    [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [visible, setVisible] = useState<{ ids: string[]; sort?: string }>({
    ids: [],
  });
  const visibleRowsChanged = useCallback((ids: string[], sort?: string) => {
    setVisible({ ids, sort });
  }, []);
  const filtered = items.filter((i) => i.title.includes(query));
  const preparation = useCuesheetPreparation(
    api,
    loading || error
      ? []
      : [
          ...visible.ids.filter((id) => filtered.some((i) => i.id === id)),
          // Sorting by readiness explicitly needs all matching receipts. Keep
          // the current page first; normal paging only checks mounted rows.
          ...(visible.sort === "preparation" ? filtered.map((i) => i.id) : []),
        ],
  );
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void (async () => {
      const rows: CuesheetSummary[] = [];
      let after: string | null = null;
      do {
        const r: Page<CuesheetSummary> = await api.request(
          `/cuesheets?limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}${linkedProgramId ? `&programId=${encodeURIComponent(linkedProgramId)}` : ""}`,
          { signal: abort.signal },
        );
        rows.push(...r.items);
        after = r.nextCursor;
      } while (after);
      if (!abort.signal.aborted) setItems(rows);
    })()
      .catch((e) => {
        if (!abort.signal.aborted) setError(messageFor(e));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, linkedProgramId]);
  return (
    <section className="page">
      <DashboardReturn />
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("제작")}</div>
          <h1>{tr("큐시트")}</h1>
          <p>{tr("저장한 큐시트를 확인하고 송출 프로젝트를 준비합니다.")}</p>
        </div>
        {api.allowed("cuesheet.edit") && (
          <Button
            ref={createOpener}
            disabled={loading}
            onClick={() => setCreating(true)}
          >
            <Plus size={16} />
            {tr(" 새 큐시트")}
          </Button>
        )}
      </div>
      <ArchiveNavigation kind="cuesheet" />
      <div className="collection-toolbar">
        <div className="search-field">
          <Search size={16} />
          <Input
            aria-label={tr("큐시트 검색")}
            placeholder={tr("큐시트 검색")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {api.allowed("cuesheet.edit") && (
          <CuesheetImport
            trigger={
              <Button variant="outline">
                <Upload size={15} />
                {tr("JSON·CSV 가져오기")}
              </Button>
            }
          />
        )}
      </div>
      {notice && (
        <p role="status" className="inline-notice">
          {tr(notice)}
        </p>
      )}
      {loading ? (
        <p role="status">{tr("불러오는 중…")}</p>
      ) : error ? (
        <p role="alert">{tr(error)}</p>
      ) : (
        <ResourceTable
          rows={filtered}
          label={tr("큐시트")}
          rowId={(i) => i.id}
          resetKey={query}
          onVisibleRowIdsChange={visibleRowsChanged}
          columns={[
            {
              id: "title",
              title: "큐시트",
              value: (i) => i.title,
              render: (i) => (
                <Link
                  to={`/cuesheets/${i.id}/`}
                  search={{ workspace: api.workspace }}
                >
                  {i.title}
                </Link>
              ),
            },
            {
              id: "preparation",
              title: "그래픽 준비",
              value: (i) => preparation.get(i.id)?.status ?? "확인 중",
              render: (i) => (
                <div className="cue-preparation-cell">
                  <Status>
                    {preparation.get(i.id)?.status ?? tr("확인 중")}
                  </Status>
                  <small>
                    {preparation.get(i.id)?.ready ?? 0}/
                    {preparation.get(i.id)?.total ?? "?"}
                  </small>
                </div>
              ),
            },
            {
              id: "date",
              title: "방송 일자",
              value: (i) => i.airDate ?? "미정",
            },
            { id: "revision", title: "저장 버전", value: (i) => i.revision },
            {
              id: "copy",
              title: "새 회차",
              sortable: false,
              value: () => "",
              render: (i) =>
                api.allowed("cuesheet.edit") ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCopyId(i.id)}
                  >
                    {tr("회차 복제")}
                  </Button>
                ) : (
                  <span>{tr("조회 전용")}</span>
                ),
            },
            {
              id: "export",
              title: "내보내기",
              sortable: false,
              value: () => "",
              render: (row) => (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("{{value0}} JSON 내보내기", {
                    value0: row.title,
                  })}
                  title={tr("JSON 내보내기")}
                  onClick={() =>
                    void api
                      .request<CuesheetRecord>(
                        `/cuesheets/${encodeURIComponent(row.id)}`,
                      )
                      .then((record) => downloadCue(record))
                      .catch((cause) => setError(messageFor(cause)))
                  }
                >
                  <Download size={15} />
                </Button>
              ),
            },
            {
              id: "prepare",
              title: "송출 준비",
              sortable: false,
              value: () => "",
              render: (i) =>
                api.allowed("playout.edit") ? (
                  <Button variant="outline" size="sm" asChild>
                    <Link
                      to="/playout/"
                      search={{
                        workspace: api.workspace,
                        cue: i.id,
                        create: "project",
                      }}
                    >
                      {tr("프로젝트 만들기")}
                    </Link>
                  </Button>
                ) : (
                  <span>{tr("조회 전용")}</span>
                ),
            },
            {
              id: "actions",
              title: "",
              sortable: false,
              value: () => "",
              render: (i) =>
                api.allowed("cuesheet.edit") && (
                  <DropdownMenu
                    open={menuId === i.id && api.allowed("cuesheet.edit")}
                    onOpenChange={(open) => {
                      setMenuId(open ? i.id : null);
                      if (open) openingDialog.current = false;
                    }}
                  >
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={tr("{{value0}} 더보기", {
                          value0: i.title,
                        })}
                        title={tr("더보기")}
                        data-edit-id={i.id}
                        onClick={(e) => {
                          opener.current = e.currentTarget;
                        }}
                      >
                        <Ellipsis size={18} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      onCloseAutoFocus={(event) => {
                        if (openingDialog.current) event.preventDefault();
                      }}
                    >
                      <DropdownMenuItem
                        onSelect={() => {
                          openingDialog.current = true;
                          setEditId(i.id);
                        }}
                      >
                        <Pencil size={14} />
                        {tr("기본 정보 수정")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ),
            },
            {
              id: "archive",
              title: "보관",
              sortable: false,
              value: () => "",
              render: (i) => (
                <ResourceArchiveAction
                  kind="cuesheet"
                  id={i.id}
                  title={i.title}
                  changed={() =>
                    setItems((old) => old.filter((row) => row.id !== i.id))
                  }
                />
              ),
            },
          ]}
        />
      )}
      {copyId && (
        <CuesheetEpisodeCopy
          key={copyId}
          sourceId={copyId}
          close={() => setCopyId(null)}
          copied={(record) =>
            setItems((old) => [
              ...old.filter((i) => i.id !== record.cuesheet.id),
              {
                ...record.cuesheet,
                programId: record.cuesheet.programId ?? null,
                airTime: record.cuesheet.airTime ?? null,
                assigneeActorId: record.cuesheet.assigneeActorId ?? null,
                updatedAt: new Date().toISOString(),
                itemCount: record.items.length,
              },
            ])
          }
        />
      )}
      <CuesheetCreate
        open={creating}
        close={() => setCreating(false)}
        initialProgram={search.get("program") ?? undefined}
        restoreFocus={() => createOpener.current?.focus()}
        created={(record) => {
          setError("");
          setQuery("");
          setItems((old) => [
            {
              ...record.cuesheet,
              programId: record.cuesheet.programId ?? null,
              airTime: record.cuesheet.airTime ?? null,
              assigneeActorId: record.cuesheet.assigneeActorId ?? null,
              updatedAt: new Date().toISOString(),
              itemCount: record.items.length,
            },
            ...old.filter((i) => i.id !== record.cuesheet.id),
          ]);
          setNotice(
            `‘${record.cuesheet.title}’를 만들었습니다. 제목을 눌러 작업을 시작하세요.`,
          );
        }}
      />
      {editId && (
        <CuesheetBasicInfo
          key={editId}
          id={editId}
          initialPatch={drafts.current.get(editId) ?? {}}
          retain={(patch) => drafts.current.set(editId, patch)}
          close={() => setEditId(null)}
          restoreFocus={() => {
            if (opener.current?.isConnected) opener.current.focus();
          }}
          saved={(record) =>
            setItems((old) =>
              old.map((item) =>
                item.id === record.cuesheet.id
                  ? {
                      ...item,
                      ...record.cuesheet,
                      programId: record.cuesheet.programId ?? null,
                      airTime: record.cuesheet.airTime ?? null,
                      assigneeActorId: record.cuesheet.assigneeActorId ?? null,
                    }
                  : item,
              ),
            )
          }
        />
      )}
    </section>
  );
}
