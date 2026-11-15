import { Link, useBlocker } from "@tanstack/react-router";
import {
  type GlobalResourceKind,
  type GlobalShareSummary,
  globalShareDetailSchema,
  globalShareImportResultSchema,
  globalSharePageSchema,
} from "@webcg/contracts";
import { Globe, Settings2 } from "lucide-react";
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
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { messageFor } from "../../services/api";
import { graphicWriteFor } from "../../services/graphic-writes";
import { useWorkspaceApi } from "../context";
import { GlobalShareControl } from "./GlobalShareAction";
import { GlobalSharePreview } from "./GlobalSharePreview";
import { ResourceTable } from "./ResourceTable";
import "./global-sharing.css";

const labels: Record<GlobalResourceKind, string> = {
  graphic: "방송 그래픽",
  grid: "그리드",
  html: "HTML 그래픽",
  image: "이미지",
  font: "폰트",
};
const globalImportRoute = (kind: GlobalResourceKind) =>
  (
    ({
      graphic: "/graphics/",
      grid: "/grids/",
      html: "/html-graphics/",
      image: "/assets/",
      font: "/fonts/",
    }) as const
  )[kind];

export { GlobalShareControl } from "./GlobalShareAction";

export function GlobalShareBrowser({
  kind,
  changed,
}: {
  kind: GlobalResourceKind;
  changed?: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const [open, setOpen] = useState(false);
  const imported = useRef(false);
  const close = () => {
    setOpen(false);
    if (imported.current) {
      imported.current = false;
      changed?.();
    }
  };
  const writer = useMemo(
    () =>
      graphicWriteFor<ReturnType<typeof globalShareImportResultSchema.parse>>(
        api,
        `global-import:${kind}`,
        (value: unknown) => globalShareImportResultSchema.parse(value),
      ),
    [api, kind],
  );
  const command = useSyncExternalStore(writer.subscribe, writer.snapshot);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!command.pending && !command.busy) {
          if (value) setOpen(true);
          else close();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" disabled={!api.allowed("asset.use")}>
          <Globe size={15} aria-hidden="true" />
          {tr("전체 공유")}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="global-share-browser"
        onEscapeKeyDown={(e) => {
          if (command.pending) e.preventDefault();
        }}
        onInteractOutside={(e) => {
          if (command.pending) e.preventDefault();
        }}
      >
        <GlobalShareCollection
          key={`${api.owner}:${api.workspace}:${kind}`}
          kind={kind}
          open={open}
          close={close}
          changed={() => {
            imported.current = true;
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
function GlobalShareCollection({
  kind,
  open,
  close,
  changed,
}: {
  kind: GlobalResourceKind;
  open: boolean;
  close: () => void;
  changed?: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const [items, setItems] = useState<GlobalShareSummary[]>([]),
    [selected, setSelected] = useState<GlobalShareSummary | null>(null),
    [query, setQuery] = useState(""),
    [managed, setManaged] = useState(false),
    [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [attempt, refresh] = useState(0);
  const [detail, setDetail] = useState<ReturnType<
      typeof globalShareDetailSchema.parse
    > | null>(null),
    [title, setTitle] = useState(""),
    [scope, setScope] = useState<"private" | "workspace">("private"),
    [imported, setImported] = useState<ReturnType<
      typeof globalShareImportResultSchema.parse
    > | null>(null);
  const busyRef = useRef(false);
  const writer = useMemo(
    () =>
      graphicWriteFor<ReturnType<typeof globalShareImportResultSchema.parse>>(
        api,
        `global-import:${kind}`,
        (value: unknown) => globalShareImportResultSchema.parse(value),
      ),
    [api, kind],
  );
  const command = useSyncExternalStore(writer.subscribe, writer.snapshot);
  const pending = !!command.pending;
  useBlocker({ shouldBlockFn: () => pending, enableBeforeUnload: pending });
  const listPath = `/global-shares?${new URLSearchParams({ kind, q: query, ...(managed ? { managed: "1" } : {}) })}`;
  useEffect(() => {
    void attempt;
    const stop = new AbortController();
    if (!open) return;
    setLoading(true);
    setError("");
    setItems([]);
    setCursor(null);
    setSelected(null);
    setDetail(null);
    setImported(null);
    void api
      .request(listPath, { signal: stop.signal })
      .then((raw) => {
        if (!stop.signal.aborted && api.session.snapshot() === auth) {
          const page = globalSharePageSchema.parse(raw);
          setItems(page.items);
          setCursor(page.nextCursor);
        }
      })
      .catch((e) => {
        if (!stop.signal.aborted) setError(messageFor(e));
      })
      .finally(() => {
        if (!stop.signal.aborted) setLoading(false);
      });
    return () => stop.abort();
  }, [api, auth, listPath, open, attempt]);
  useEffect(() => {
    const stop = new AbortController();
    setDetail(null);
    setImported(null);
    setError("");
    if (!selected?.active || !open) return;
    setTitle(selected.title);
    void api
      .request(`/global-shares/${selected.id}`, { signal: stop.signal })
      .then((raw) => {
        if (!stop.signal.aborted && api.session.snapshot() === auth)
          setDetail(globalShareDetailSchema.parse(raw));
      })
      .catch((e) => {
        if (!stop.signal.aborted) setError(messageFor(e));
      });
    return () => stop.abort();
  }, [api, auth, selected, open]);
  const more = async () => {
    if (!cursor || busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    try {
      const page = globalSharePageSchema.parse(
        await api.request(`${listPath}&after=${encodeURIComponent(cursor)}`),
      );
      if (api.session.snapshot() === auth) {
        setItems((old) => [...old, ...page.items]);
        setCursor(page.nextCursor);
      }
    } catch (e) {
      setError(messageFor(e));
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  };
  const take = async () => {
    if (command.busy || (!detail && !command.pending)) return;
    const result = command.pending
      ? await (command.recovery === "retry" ? writer.retry() : writer.recover())
      : detail
        ? await writer.execute(
            "global.share.import",
            `/global-shares/${detail.id}/imports`,
            "POST",
            { expectedShareRevision: detail.revision, scope, title },
          )
        : null;
    if (result && api.session.snapshot() === auth) {
      setImported(result);
      changed?.();
    }
  };
  const canImport =
    api.allowed("graphic.fork") &&
    api.allowed("draft.edit") &&
    !!detail?.allowFork &&
    (!detail.files.length || api.allowed("asset.upload")) &&
    (!detail.files.some((f) => f.kind === "font") ||
      api.allowed("font.register"));
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {tr("{{value0}} 전체 공유", { value0: labels[kind] })}
        </DialogTitle>
        <DialogDescription>
          {tr(
            "고정된 공유본을 확인하고 현재 작업공간에 독립 사본으로 가져옵니다.",
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="collection-toolbar">
        <Input
          aria-label={tr("전체 공유 검색")}
          placeholder={tr("이름 검색")}
          value={query}
          disabled={pending || command.busy}
          onChange={(e) => setQuery(e.target.value)}
        />
        {api.allowed("graphic.share") && (
          <label className="global-share-check">
            <input
              type="checkbox"
              checked={managed}
              disabled={pending || command.busy}
              onChange={(e) => setManaged(e.target.checked)}
            />
            <Settings2 size={14} aria-hidden="true" />
            {tr("내 공간의 공유 기록")}
          </label>
        )}
      </div>
      <div className="global-share-columns">
        <div className="global-share-results">
          <ResourceTable
            rows={items}
            label={tr("전체 공유")}
            rowId={(r) => r.id}
            selectedId={selected?.id}
            resetKey={`${query}:${managed}`}
            columns={[
              {
                id: "title",
                title: "이름",
                value: (r) => r.title,
                render: (r) => (
                  <Button
                    variant="ghost"
                    disabled={pending || command.busy}
                    onClick={() => setSelected(r)}
                  >
                    {r.title}
                  </Button>
                ),
              },
              {
                id: "revision",
                title: "저장본",
                value: (r) => r.sourceRevision,
                render: (r) => `r${r.sourceRevision}`,
              },
              {
                id: "creator",
                title: "제작자",
                value: (r) => r.creatorLabel ?? "기록 없음",
              },
              {
                id: "permission",
                title: "이용",
                value: (r) =>
                  !r.active
                    ? "철회됨"
                    : r.allowFork
                      ? "가져오기 허용"
                      : "열람만",
              },
            ]}
          />
          {loading && (
            <p role="status">{tr("전체 공유 목록을 불러오는 중…")}</p>
          )}
          {cursor && (
            <Button
              variant="outline"
              disabled={loading || pending}
              onClick={() => void more()}
            >
              {tr("더 불러오기")}
            </Button>
          )}
        </div>
        <aside
          className="global-share-detail"
          aria-label={tr("전체 공유 상세")}
        >
          {selected ? (
            <>
              <h3>{selected.title}</h3>
              <p>{selected.description || tr("설명 없음")}</p>
              <p>
                {tr("저장본 r{{value0}} · {{value1}}개 파일 · {{value2}}", {
                  value0: selected.sourceRevision,
                  value1: selected.fileCount,
                  value2: selected.allowReshare
                    ? tr("재공유 허용")
                    : tr("전체 재공유 제한"),
                })}
              </p>
              {selected.management && (
                <GlobalShareControl
                  kind={kind}
                  id={selected.management.id}
                  revision={selected.management.revision}
                  title={selected.title}
                  localScope="private"
                  privateLabel={tr("전체 공유 안 함")}
                  compact
                  changed={() => refresh((a) => a + 1)}
                />
              )}
              {detail && <GlobalSharePreview detail={detail} />}
              {!selected.active ? (
                <p>
                  {tr("공유를 철회한 저장본입니다. 가져온 사본은 유지됩니다.")}
                </p>
              ) : detail ? (
                <>
                  <label htmlFor="global-import-title">
                    {tr("가져올 이름")}
                  </label>
                  <Input
                    id="global-import-title"
                    value={title}
                    maxLength={160}
                    disabled={pending || command.busy}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                  <label htmlFor="global-import-scope">{tr("저장 범위")}</label>
                  <select
                    id="global-import-scope"
                    value={scope}
                    disabled={pending || command.busy}
                    onChange={(e) =>
                      setScope(e.target.value as "private" | "workspace")
                    }
                  >
                    <option value="private">{tr("나만 보기")}</option>
                    <option value="workspace">{tr("워크스페이스 공유")}</option>
                  </select>
                  <p>
                    {tr(
                      "원본의 수정·철회·계정 정리 후에도 이 사본과 파일을 계속 사용합니다.",
                    )}
                  </p>
                  <Button
                    disabled={
                      command.busy ||
                      (!pending && (!canImport || !title.trim()))
                    }
                    onClick={() => void take()}
                  >
                    {command.busy
                      ? tr("가져오는 중…")
                      : pending
                        ? command.recovery === "retry"
                          ? tr("같은 요청 다시 시도")
                          : tr("가져오기 결과 확인")
                        : tr("내 작업공간으로 가져오기")}
                  </Button>
                  {!canImport && (
                    <p>
                      {detail.allowFork
                        ? tr(
                            "편집·가져오기·자산 등록 권한을 확인하세요. 폰트 포함 시 폰트 등록 권한이 필요합니다.",
                          )
                        : tr("공유자가 열람만 허용한 저장본입니다.")}
                    </p>
                  )}
                </>
              ) : (
                <p role="status">{tr("공유본을 확인하고 있습니다…")}</p>
              )}
              {imported && (
                <p role="status">
                  {tr("가져왔습니다.")}{" "}
                  <Link
                    onClick={close}
                    to={globalImportRoute(imported.kind)}
                    search={{
                      workspace: api.workspace,
                      ...(imported.kind === "font"
                        ? {}
                        : { item: imported.id }),
                    }}
                  >
                    {tr("가져온 자료 열기")}
                  </Link>
                </p>
              )}
            </>
          ) : (
            <p>{tr("공유본을 선택하세요.")}</p>
          )}
        </aside>
      </div>
      {(error || command.error) && <p role="alert">{error || command.error}</p>}
      {error && !pending && (
        <Button variant="outline" onClick={() => refresh((a) => a + 1)}>
          {tr("목록 다시 확인")}
        </Button>
      )}
      {pending && (
        <p role="status">
          {tr("처리 결과를 확인할 때까지 이 화면을 유지하세요.")}
        </p>
      )}
      {pending && !detail && (
        <Button disabled={command.busy} onClick={() => void take()}>
          {tr("가져오기 결과 확인")}
        </Button>
      )}
    </>
  );
}
