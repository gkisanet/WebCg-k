import { useBlocker, useNavigate } from "@tanstack/react-router";
import type { PaginationState, SortingState } from "@tanstack/react-table";
import {
  type ProgramRecord,
  programRecordSchema,
  type WorkspaceMember,
  workspaceMemberSchema,
} from "@webcg/contracts";
import { ChevronRight, Ellipsis, Pencil, Plus, Search } from "lucide-react";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { emptyDateFilter } from "../../components/broadcast-date";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Input } from "../../components/ui/input";
import {
  CollectionPaginationSurface,
  CollectionTableSurface,
  type Column,
  useCollectionTableSurface,
} from "../../features/library/CollectionTableSurface";
import { ProgramInfoFields } from "../../features/program/ProgramInfoFields";
import { formatLocale, tr, useLocale } from "../../i18n";
import type { Item } from "../../model";
import type { GraphicApi } from "../../services/api";
import { graphicWriteFor } from "../../services/graphic-writes";
import { useWorkspaceApi } from "../context";
import { DashboardReturn } from "../dashboard/DashboardReturn";
import { libraryPages } from "../library/library-api";
import {
  ArchiveNavigation,
  ResourceArchiveAction,
} from "../library/ResourceArchiveAction";
import {
  type ProgramResult,
  programResult,
  useProgramRead,
} from "./program-api";

type ProgramRow = Item & { record: ProgramRecord };
type Fields = { title?: string; assigneeActorId?: string | null };
const drafts = new Map<string, Fields>();
export async function programDirectory(api: GraphicApi, signal: AbortSignal) {
  const [programs, members] = await Promise.all([
    libraryPages<unknown>(api, "/programs", signal, 100),
    libraryPages<WorkspaceMember>(api, "/members", signal, 100),
  ]);
  const records = programs.map((value) => programRecordSchema.parse(value));
  if (
    records.some((p) => p.workspaceId !== api.workspace) ||
    new Set(records.map((p) => p.id)).size !== records.length
  )
    throw Error("invalid_response");
  const people = members.map((value) => workspaceMemberSchema.parse(value));
  return { programs: records, members: people };
}
export function Programs() {
  useLocale();
  const api = useWorkspaceApi();
  const read = useCallback(
    (signal: AbortSignal) => programDirectory(api, signal),
    [api],
  );
  const data = useProgramRead(api, "programs", read);
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [sorting, setSorting] = useState<SortingState>([]);
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 10,
  });
  const [editing, setEditing] = useState<ProgramRecord | "new" | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const canEdit = api.allowed("draft.edit");
  const rows: ProgramRow[] = (data.value?.programs ?? []).map((record) => ({
    id: record.id,
    title: record.title,
    program: record.title,
    owner:
      data.value?.members.find((m) => m.actorId === record.assigneeActorId)
        ?.label ??
      record.assigneeActorId ??
      "미지정",
    date: record.updatedAt,
    status: "등록됨",
    detail: "",
    variant: 0,
    record,
  }));
  const open = (record: ProgramRecord | "new", target: HTMLElement) => {
    opener.current = target;
    setEditing(record);
  };
  const show = (id: string) =>
    void navigate({
      to: `/programs/${encodeURIComponent(id)}/`,
      search: { workspace: api.workspace },
    });
  const columns: Column[] = [
    {
      id: "name",
      get label() {
        return tr("프로그램");
      },
      width: 280,
      render: (item) => (
        <button
          type="button"
          className="table-title"
          onClick={() => show(item.id)}
        >
          <strong>{item.title}</strong>
        </button>
      ),
    },
    {
      id: "owner",
      get label() {
        return tr("담당자");
      },
      width: 180,
      render: (item) => item.owner,
    },
    {
      id: "state",
      get label() {
        return tr("상태");
      },
      width: 100,
      render: (item) => <Status>{item.status}</Status>,
    },
    {
      id: "changed",
      get label() {
        return tr("최근 변경");
      },
      width: 180,
      value: (item) => item.date,
      render: (item) => new Date(item.date).toLocaleString(formatLocale()),
    },
    {
      id: "open",
      get label() {
        return tr("상세");
      },
      width: 96,
      render: (item) => (
        <div className="collection-row-actions">
          <ResourceArchiveAction
            kind="program"
            id={item.id}
            title={item.title}
            changed={data.refresh}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("{{value0}} 상세", { value0: item.title })}
            onClick={() => show(item.id)}
          >
            <ChevronRight size={16} />
          </Button>
          {canEdit && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={tr("{{value0}} 관리", { value0: item.title })}
                  onClick={(e) => {
                    opener.current = e.currentTarget;
                  }}
                >
                  <Ellipsis size={16} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() => setEditing((item as ProgramRow).record)}
                >
                  <Pencil size={14} />
                  {tr("기본 정보 수정")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      ),
    },
  ];
  const table = useCollectionTableSurface({
    items: rows,
    filter: {
      ...emptyDateFilter,
      query,
      program: "all",
      status: "all",
      archive: "active",
    },
    sorting,
    pagination,
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    customColumns: columns,
  });
  return (
    <div className="page collection-page">
      <DashboardReturn />
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("제작")}</div>
          <h1>
            {tr("프로그램 ")}
            <span className="title-count">{rows.length}</span>
          </h1>
          <p>{tr("프로그램과 회차별 제작·디자인 테마를 관리합니다.")}</p>
        </div>
        {canEdit && (
          <Button
            disabled={data.loading || !!data.error}
            onClick={(e) => open("new", e.currentTarget)}
          >
            <Plus size={16} />
            {tr("새 프로그램")}
          </Button>
        )}
      </div>
      <ArchiveNavigation kind="program" />
      <div className="collection-toolbar">
        <div className="search-field">
          <Search size={16} />
          <Input
            aria-label={tr("프로그램 검색")}
            placeholder={tr("프로그램 · 담당자 검색")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPagination((p) => ({ ...p, pageIndex: 0 }));
            }}
          />
        </div>
      </div>
      {data.loading ? (
        <p role="status">{tr("불러오는 중…")}</p>
      ) : data.error ? (
        <p role="alert">
          {data.error}
          <Button variant="outline" onClick={data.refresh}>
            {tr("다시 불러오기")}
          </Button>
        </p>
      ) : rows.length ? (
        <>
          <CollectionTableSurface model={table} label={tr("프로그램")} />
          <CollectionPaginationSurface model={table} label={tr("프로그램")} />
        </>
      ) : (
        <p className="connected-empty">
          {tr(
            canEdit
              ? "등록된 프로그램이 없습니다. 새 프로그램을 만드세요."
              : "등록된 프로그램이 없습니다.",
          )}
        </p>
      )}
      {editing && data.value && canEdit && (
        <ProgramForm
          key={`${api.owner}:${api.workspace}:${editing === "new" ? "new" : editing.id}`}
          api={api}
          initial={editing === "new" ? null : editing}
          members={data.value.members}
          others={data.value.programs}
          close={() => setEditing(null)}
          restoreFocus={() => opener.current?.focus({ preventScroll: true })}
          saved={(record) => {
            setEditing(null);
            data.refresh();
            if (editing === "new") show(record.id);
          }}
        />
      )}
    </div>
  );
}

export function ProgramForm({
  api,
  initial,
  members,
  others,
  close,
  restoreFocus,
  saved,
}: {
  api: GraphicApi;
  initial: ProgramRecord | null;
  members: WorkspaceMember[];
  others: ProgramRecord[];
  close: () => void;
  restoreFocus: () => void;
  saved: (p: ProgramRecord) => void;
}) {
  useLocale();
  const key = JSON.stringify([api.owner, api.workspace, initial?.id ?? "new"]);
  const [patch, setPatch] = useState<Fields>(() => drafts.get(key) ?? {});
  const [attempt, refresh] = useState(0);
  const read = useCallback(
    async (signal: AbortSignal) => {
      if (!initial) return null;
      const raw = await api.request<{ program: unknown }>(
        `/programs/${encodeURIComponent(initial.id)}`,
        { signal },
      );
      const record = programRecordSchema.parse(raw.program);
      if (record.id !== initial.id || record.workspaceId !== api.workspace)
        throw Error("invalid_response");
      return record;
    },
    [api, initial],
  );
  const head = useProgramRead(api, `basic:${initial?.id}:${attempt}`, read);
  const current = initial ? head.value : null;
  const writer = useMemo(
    () =>
      graphicWriteFor<ProgramResult>(
        api,
        `program:${initial?.id ?? "create"}`,
        (value, command) => programResult(api, value, command),
      ),
    [api, initial?.id],
  );
  const write = useSyncExternalStore(writer.subscribe, writer.snapshot);
  const title = patch.title ?? current?.title ?? "";
  const assignee =
    patch.assigneeActorId === undefined
      ? current
        ? current.assigneeActorId
        : api.owner
      : patch.assigneeActorId;
  const locked =
    !!write.pending ||
    !api.allowed("draft.edit") ||
    (!!initial && head.loading);
  const duplicate = others.some(
    (p) => p.id !== initial?.id && p.title === title.trim(),
  );
  const changed =
    !initial ||
    (!!current &&
      (title.trim() !== current.title || assignee !== current.assigneeActorId));
  const change = (next: Fields) => {
    const value = { ...patch, ...next };
    setPatch(value);
    drafts.set(key, value);
  };
  const accept = (result: ProgramResult | null) => {
    if (result?.program) {
      drafts.delete(key);
      saved(result.program);
    }
  };
  useBlocker({
    shouldBlockFn: () => !!writer.snapshot().pending,
    enableBeforeUnload: !!write.pending,
  });
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !write.pending) close();
      }}
    >
      <DialogContent
        className={`resource-create-dialog basic-info-dialog program-form-dialog${initial ? " program-edit-dialog" : ""}`}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          restoreFocus();
        }}
        onEscapeKeyDown={(e) => {
          if (write.pending) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {initial ? tr("프로그램 기본 정보 수정") : tr("새 프로그램")}
          </DialogTitle>
          <DialogDescription>
            {initial?.title ??
              tr("프로그램을 만들고 디자인 테마와 큐시트를 연결합니다.")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="resource-create-form creative-form program-info-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (locked || !title.trim() || duplicate || !changed) return;
            void (
              initial && current
                ? writer.execute(
                    "program.save",
                    `/programs/${encodeURIComponent(initial.id)}`,
                    "PUT",
                    {
                      expectedRevision: current.revision,
                      title: title.trim(),
                      slots: current.slots,
                      assigneeActorId: assignee,
                    },
                  )
                : writer.execute("program.create", "/programs", "POST", {
                    id: crypto.randomUUID(),
                    title: title.trim(),
                  })
            ).then(accept);
          }}
        >
          <ProgramInfoFields
            titleId="program-name"
            titleLabel={initial ? tr("프로그램명") : tr("이름")}
            title={title}
            onTitleChange={(value) => change({ title: value })}
            disabled={locked}
            invalid={duplicate}
            describedBy={duplicate ? "program-name-error" : undefined}
            assignee={
              initial
                ? {
                    id: "program-assignee",
                    value: assignee ?? "",
                    onChange: (value) =>
                      change({ assigneeActorId: value || null }),
                    options: [
                      {
                        value: "",
                        get label() {
                          return tr("미지정");
                        },
                      },
                      ...(assignee &&
                      !members.some((m) => m.actorId === assignee)
                        ? [
                            {
                              value: assignee,
                              label: `${assignee} · 현재 목록에 없음`,
                            },
                          ]
                        : []),
                      ...members.map((m) => ({
                        value: m.actorId,
                        label: m.label,
                      })),
                    ],
                  }
                : undefined
            }
          />
          {duplicate && (
            <p
              id="program-name-error"
              role="alert"
              className="basic-info-error"
            >
              {tr("이미 사용 중인 프로그램 이름입니다.")}
            </p>
          )}
          {(head.error || write.error) && (
            <p role="alert" className="basic-info-error">
              {head.error || write.error}
            </p>
          )}
          {write.conflict && (
            <Button
              type="button"
              variant="outline"
              onClick={() => refresh((n) => n + 1)}
            >
              {tr("최신본 확인")}
            </Button>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={!!write.pending}
              onClick={close}
            >
              {tr("취소")}
            </Button>
            <Button
              disabled={
                write.busy ||
                !api.allowed("draft.edit") ||
                (!write.pending &&
                  (!title.trim() || duplicate || locked || !changed))
              }
              type={write.pending ? "button" : "submit"}
              onClick={
                write.pending
                  ? () =>
                      void (
                        write.recovery === "retry"
                          ? writer.retry()
                          : writer.recover()
                      ).then(accept)
                  : undefined
              }
            >
              {write.pending
                ? write.recovery === "retry"
                  ? tr("같은 요청 재시도")
                  : tr("결과 확인")
                : initial
                  ? tr("저장")
                  : tr("프로그램 만들기")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
