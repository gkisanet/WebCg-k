import { Link, useLocation } from "@tanstack/react-router";
import {
  type ManagedResourceKind,
  managedResourceKindSchema,
  managedResourceLabels,
  RESOURCE_ARCHIVE_RETENTION_DAYS,
  type ResourceLifecycleStatus,
  resourceLifecycleStatusSchema,
} from "@webcg/contracts";
import { Archive as ArchiveIcon, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { formatLocale, tr, useLocale } from "../../i18n";
import { messageFor } from "../../services/api";
import { useWorkspaceApi } from "../context";
import { connectedSearchParams } from "../shell/route-search";
import { libraryPages } from "./library-api";
import {
  ArchiveNavigation,
  canArchive,
  ResourceArchiveAction,
} from "./ResourceArchiveAction";
import { ResourceTable } from "./ResourceTable";

const archiveDate = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat(formatLocale(), {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(value))
    : "—";

export function ArchivePage() {
  useLocale();
  const api = useWorkspaceApi();
  const queryKind = connectedSearchParams(
    useLocation({ select: (l) => l.searchStr }),
  ).get("kind");
  const parsed = managedResourceKindSchema.safeParse(queryKind);
  const kind: ManagedResourceKind | "all" = parsed.success
    ? parsed.data
    : "all";
  const [rows, setRows] = useState<ResourceLifecycleStatus[]>([]),
    [query, setQuery] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [attempt, setAttempt] = useState(0);
  const [pendingDeletion, setPendingDeletion] = useState(false);
  const kinds = managedResourceKindSchema.options.filter((k) =>
    canArchive(api, k),
  );
  const kindsKey = kinds.join(",");
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setLoading(true);
    setRows([]);
    setError("");
    const allowed = kindsKey
      .split(",")
      .filter(Boolean) as ManagedResourceKind[];
    void Promise.all(
      (kind === "all" ? allowed : allowed.filter((k) => k === kind)).map((k) =>
        libraryPages<unknown>(api, `/resources/${k}/trash`, abort.signal, 100),
      ),
    )
      .then((pages) => {
        if (!abort.signal.aborted)
          setRows(
            pages.flat().map((r) => resourceLifecycleStatusSchema.parse(r)),
          );
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(messageFor(e));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, kind, kindsKey, attempt]);
  const refresh = () => setAttempt((a) => a + 1);
  const tabs: [ManagedResourceKind | "all", string][] = [
    ["all", "전체"],
    ...kinds.map(
      (k) => [k, managedResourceLabels[k]] as [ManagedResourceKind, string],
    ),
  ];
  return (
    <section className="page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("워크스페이스")}</div>
          <h1>
            <ArchiveIcon size={24} />
            {tr(" 아카이브")}
          </h1>
          <p>
            {tr(
              "장기 보관 자료는 계속 보존합니다. 삭제를 예약한 자료만{{value0}}{{value1}}일 뒤 자동 삭제 대상이 됩니다.",
              { value0: " ", value1: RESOURCE_ARCHIVE_RETENTION_DAYS },
            )}
          </p>
        </div>
      </div>
      {kind !== "all" && <ArchiveNavigation kind={kind} archived />}
      <nav className="resource-archive-tabs" aria-label={tr("아카이브 유형")}>
        {tabs.map(([value, label]) => (
          <Button
            key={value}
            asChild
            variant={kind === value ? "secondary" : "ghost"}
            size="sm"
          >
            <Link
              to="/archive/"
              search={{
                workspace: api.workspace,
                ...(value === "all" ? {} : { kind: value }),
              }}
              aria-current={kind === value ? "page" : undefined}
            >
              {tr(label)}
            </Link>
          </Button>
        ))}
      </nav>
      <div className="collection-toolbar">
        <fieldset
          className="view-toggle border-0 p-0 m-0 min-w-0"
          aria-label={tr("보관 상태")}
        >
          <Button
            size="sm"
            variant={!pendingDeletion ? "secondary" : "ghost"}
            aria-pressed={!pendingDeletion}
            onClick={() => setPendingDeletion(false)}
          >
            {tr("장기 보관")}
          </Button>
          <Button
            size="sm"
            variant={pendingDeletion ? "secondary" : "ghost"}
            aria-pressed={pendingDeletion}
            onClick={() => setPendingDeletion(true)}
          >
            {tr("삭제 대기")}
          </Button>
        </fieldset>
        <div className="search-field">
          <Search size={16} />
          <Input
            aria-label={tr("아카이브 검색")}
            placeholder={tr("자료 이름 검색")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <Button variant="outline" onClick={refresh}>
          {tr("새로고침")}
        </Button>
      </div>
      {loading ? (
        <p role="status">{tr("아카이브를 불러오는 중…")}</p>
      ) : error ? (
        <p role="alert">{tr(error)}</p>
      ) : (
        <ResourceTable
          rows={rows.filter(
            (r) =>
              !!r.deletionRequestedAt === pendingDeletion &&
              r.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
          )}
          label={tr("아카이브")}
          rowId={(r) => `${r.kind}:${r.id}`}
          resetKey={`${kind}:${query}:${pendingDeletion}`}
          columns={[
            { id: "title", title: "이름", value: (r) => r.title },
            {
              id: "kind",
              title: "유형",
              value: (r) => managedResourceLabels[r.kind],
            },
            {
              id: "archived",
              title: "이동 일시",
              value: (r) => r.archivedAt ?? "",
              render: (r) => archiveDate(r.archivedAt),
            },
            {
              id: "expiry",
              title: "자동 삭제 예정",
              value: (r) => r.purgeAfter ?? "",
              render: (r) => archiveDate(r.purgeAfter),
            },
            {
              id: "actions",
              title: "관리",
              value: () => "",
              sortable: false,
              render: (r) => (
                <div className="resource-archive-actions">
                  {pendingDeletion && (
                    <ResourceArchiveAction
                      kind={r.kind}
                      id={r.id}
                      title={r.title}
                      action="archive"
                      changed={refresh}
                    />
                  )}
                  <ResourceArchiveAction
                    kind={r.kind}
                    id={r.id}
                    title={r.title}
                    action="restore"
                    changed={refresh}
                  />
                  {r.canDelete && (
                    <ResourceArchiveAction
                      kind={r.kind}
                      id={r.id}
                      title={r.title}
                      action={pendingDeletion ? "purge" : "trash"}
                      changed={refresh}
                    />
                  )}
                </div>
              ),
            },
          ]}
        />
      )}
    </section>
  );
}
