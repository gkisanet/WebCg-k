import {
  Link,
  useBlocker,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import { type PlayoutSummary, playoutLayoutSchema } from "@webcg/contracts";
import { Plus } from "lucide-react";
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
import { DashboardReturn } from "../../connected/dashboard/DashboardReturn";
import { libraryPages } from "../../connected/library/library-api";
import {
  ArchiveNavigation,
  ResourceArchiveAction,
} from "../../connected/library/ResourceArchiveAction";
import { ResourceTable } from "../../connected/library/ResourceTable";
import { connectedSearchParams } from "../../connected/shell/route-search";
import { useWorkPreference } from "../../connected/shell/use-work-preference";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetSummary,
  type GraphicApi,
  messageFor,
  RequestError,
} from "../../services/api";
import { usePlayoutCommand } from "./usePlayoutCommand";

export function ProjectList({ api }: { api: GraphicApi }) {
  useLocale();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const navigate = useNavigate();
  const [projects, setProjects] = useState<PlayoutSummary[]>([]),
    [cues, setCues] = useState<CuesheetSummary[]>([]);
  const [error, setError] = useState(""),
    [query, setQuery] = useState(""),
    [outlet, setOutlet] = useState("");
  const [attempt, retry] = useState(0),
    [loading, setLoading] = useState(true);
  const search = connectedSearchParams(
    useLocation({ select: (location) => location.searchStr }),
  );
  const linkedCueId = search.get("cue") ?? "";
  const createFromCue = search.get("create") === "project" && !!linkedCueId;
  const [cueId, setCueId] = useState(linkedCueId);
  const linkedProgramId = search.get("program");
  const [title, setTitle] = useState(""),
    [media, setMedia] = useState<"1TV" | "2TV">("1TV");
  const { value: timelineDefaults } = useWorkPreference("timeline", {
    scope: api,
  });
  const layout = playoutLayoutSchema.parse(timelineDefaults);
  const [open, setOpen] = useState(false);
  const [cueLoading, setCueLoading] = useState(true),
    [cueError, setCueError] = useState("");
  const [cueAttempt, retryCues] = useState(0);
  const canCreate = api.allowed("playout.edit");
  const createOpener = useRef<HTMLButtonElement>(null);
  const openedRequest = useRef("");
  const command = usePlayoutCommand(
    api,
    (project) => {
      location.assign(
        `/playout/${encodeURIComponent(project.id)}/?workspace=${encodeURIComponent(api.workspace)}`,
      );
    },
    true,
  );
  useBlocker({
    shouldBlockFn: () =>
      command.hasPending() &&
      !window.confirm(
        "프로젝트 생성 결과를 확인 중입니다. 화면을 떠나시겠습니까?",
      ),
    enableBeforeUnload: command.hasPending,
  });
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void libraryPages<PlayoutSummary>(
      api,
      `/playout-projects${linkedProgramId ? `?programId=${encodeURIComponent(linkedProgramId)}` : ""}`,
      abort.signal,
      100,
    )
      .then((rows) => {
        if (!abort.signal.aborted) setProjects(rows);
      })
      .catch((e) => {
        if (!abort.signal.aborted) {
          setError(messageFor(e));
          if (e instanceof RequestError && e.status === 403) {
            setProjects([]);
            void api.session.refreshAccess().catch(() => {});
          }
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, attempt, linkedProgramId]);
  useEffect(() => {
    void cueAttempt;
    if (!open || !canCreate) return;
    const abort = new AbortController();
    setCueLoading(true);
    setCueError("");
    void libraryPages<CuesheetSummary>(api, "/cuesheets", abort.signal, 100)
      .then((rows) => {
        if (!abort.signal.aborted) setCues(rows);
      })
      .catch((reason) => {
        if (!abort.signal.aborted) {
          setCueError(messageFor(reason));
          if (reason instanceof RequestError && reason.status === 403)
            void api.session.refreshAccess().catch(() => {});
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setCueLoading(false);
      });
    return () => abort.abort();
  }, [api, open, canCreate, cueAttempt]);
  useEffect(() => {
    if (!createFromCue) {
      openedRequest.current = "";
      return;
    }
    if (canCreate) setOpen(true);
  }, [createFromCue, canCreate]);
  useEffect(() => {
    if (!createFromCue) {
      openedRequest.current = "";
      return;
    }
    const key = JSON.stringify([api.owner, api.workspace, linkedCueId]);
    if (
      !open ||
      cueLoading ||
      cueError ||
      command.pending ||
      !api.allowed("playout.edit") ||
      openedRequest.current === key
    )
      return;
    openedRequest.current = key;
    const cue = cues.find((item) => item.id === linkedCueId);
    setCueId(cue?.id ?? "");
    setTitle(cue?.title ?? "");
    setOpen(true);
  }, [
    api,
    createFromCue,
    linkedCueId,
    cues,
    open,
    cueLoading,
    cueError,
    command.pending,
  ]);
  const filtered = projects.filter(
    (p) =>
      (!outlet || p.outlet === outlet) &&
      `${p.title} ${p.source.title}`
        .toLocaleLowerCase()
        .includes(query.toLocaleLowerCase()),
  );
  const selected = cues.find((c) => c.id === cueId);
  const linkedProjects = projects.filter((p) => p.source.cuesheetId === cueId);
  return (
    <section className="page playout-page">
      <DashboardReturn />
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("제작")}</div>
          <h1>{tr("송출 프로젝트")}</h1>
          <p>{tr("큐시트의 저장본에서 방송 순서와 그래픽을 준비합니다.")}</p>
        </div>
        {api.allowed("playout.edit") && (
          <Button
            ref={createOpener}
            type="button"
            disabled={!!command.pending || !!command.storageError}
            onClick={() => setOpen(true)}
          >
            <Plus size={16} />
            {tr(" 새 프로젝트")}
          </Button>
        )}
      </div>
      <ArchiveNavigation kind="project" />
      <div className="collection-toolbar">
        <Input
          aria-label={tr("프로젝트 검색")}
          placeholder={tr("프로젝트 · 큐시트 검색")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label={tr("송출매체 필터")}
          value={outlet}
          onChange={(e) => setOutlet(e.target.value)}
        >
          <option value="">{tr("모든 매체")}</option>
          <option>1TV</option>
          <option>2TV</option>
        </select>
        <Button
          variant="quiet"
          type="button"
          disabled={loading || !!command.pending}
          onClick={() => retry((n) => n + 1)}
        >
          {tr("새로고침")}
        </Button>
      </div>
      {loading && <p role="status">{tr("프로젝트를 불러오고 있습니다.")}</p>}
      {error && <p role="alert">{tr(error)}</p>}
      {!error && (
        <ResourceTable
          rows={filtered}
          label={tr("송출 프로젝트")}
          rowId={(p) => p.id}
          resetKey={`${query}:${outlet}`}
          columns={[
            {
              id: "title",
              title: "프로젝트",
              value: (p) => p.title,
              render: (p) => (
                <a
                  href={`/playout/${encodeURIComponent(p.id)}/?workspace=${encodeURIComponent(api.workspace)}`}
                >
                  {p.title}
                </a>
              ),
            },
            { id: "outlet", title: "매체", value: (p) => p.outlet },
            {
              id: "date",
              title: "방송 일자",
              value: (p) => p.airDate ?? "미정",
            },
            { id: "source", title: "큐시트", value: (p) => p.source.title },
            {
              id: "status",
              title: "상태",
              value: () => "준비 중",
              render: () => <Status>{tr("준비 중")}</Status>,
            },
            { id: "sequences", title: "시퀀스", value: (p) => p.sequenceCount },
            {
              id: "archive",
              title: "보관",
              sortable: false,
              value: () => "",
              render: (p) => (
                <ResourceArchiveAction
                  kind="project"
                  id={p.id}
                  title={p.title}
                  changed={() => retry((n) => n + 1)}
                />
              ),
            },
          ]}
        />
      )}
      {!open && command.feedback}
      <Dialog
        open={open && api.allowed("playout.edit")}
        onOpenChange={(next) => {
          if (command.pending) return;
          setOpen(next);
          if (!next && createFromCue)
            void navigate({
              to: "/playout/",
              search: { ...Object.fromEntries(search), create: undefined },
              replace: true,
            });
        }}
      >
        <DialogContent
          className="playout-dialog"
          showCloseButton={!command.pending}
          onCloseAutoFocus={(event) => {
            if (createFromCue) return;
            event.preventDefault();
            createOpener.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{tr("큐시트에서 프로젝트 만들기")}</DialogTitle>
            <DialogDescription>
              {tr("방송에 사용할 큐시트 저장본을 선택하세요.")}
            </DialogDescription>
          </DialogHeader>
          {cueLoading && (
            <p role="status">{tr("큐시트 저장본을 확인하고 있습니다.")}</p>
          )}
          {cueError && (
            <div role="alert">
              <p>{cueError}</p>
              <Button
                variant="quiet"
                className="ui-tonal-action"
                disabled={cueLoading}
                onClick={() => retryCues((n) => n + 1)}
              >
                {tr("큐시트 다시 확인")}
              </Button>
            </div>
          )}
          {error && (
            <p role="status">
              {tr(
                "기존 프로젝트 목록을 확인하지 못했습니다. 목록의 새로고침으로 다시 확인하세요.",
              )}
            </p>
          )}
          {createFromCue &&
            !cueLoading &&
            !cueError &&
            !cues.some((cue) => cue.id === linkedCueId) && (
              <p role="alert">
                {tr(
                  "연결된 큐시트를 찾을 수 없습니다. 접근 가능한 큐시트를 다시 선택하세요.",
                )}
              </p>
            )}
          {!!linkedProjects.length && !command.pending && (
            <details>
              <summary>
                {tr("이 큐시트의 기존 프로젝트 {{value0}}개", {
                  value0: linkedProjects.length,
                })}
              </summary>
              <ul>
                {linkedProjects.map((project) => (
                  <li key={project.id}>
                    <Link
                      to="/playout/$projectId"
                      params={{ projectId: project.id }}
                      search={{ workspace: api.workspace }}
                    >
                      {project.title} · {project.outlet}
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <fieldset
            disabled={
              cueLoading ||
              !!cueError ||
              !!command.storageError ||
              !!command.pending ||
              !api.allowed("playout.edit")
            }
          >
            <label htmlFor="project-title">
              {tr("프로젝트명")}
              <Input
                id="project-title"
                aria-label={tr("프로젝트명")}
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label>
              {tr("큐시트")}
              <select
                aria-label={tr("프로젝트 원본 큐시트")}
                value={cueId}
                onChange={(e) => {
                  setCueId(e.target.value);
                  if (!title)
                    setTitle(
                      cues.find((c) => c.id === e.target.value)?.title ?? "",
                    );
                }}
              >
                <option value="">{tr("큐시트 선택")}</option>
                {cues.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title} · r{c.revision}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {tr("송출매체")}
              <select
                aria-label={tr("프로젝트 송출매체")}
                value={media}
                onChange={(e) => setMedia(e.target.value as "1TV" | "2TV")}
              >
                <option>1TV</option>
                <option>2TV</option>
              </select>
            </label>
            {selected && (
              <p>
                {tr("{{value0}} r{{value1}}을 고정합니다.", {
                  value0: selected.title,
                  value1: selected.revision,
                })}
              </p>
            )}
            <Button
              type="button"
              disabled={
                !title.trim() ||
                !selected ||
                !playoutLayoutSchema.safeParse(layout).success
              }
              onClick={() =>
                selected &&
                command.run("/playout-projects", "playout.create", {
                  id: crypto.randomUUID(),
                  title: title.trim(),
                  outlet: media,
                  cuesheet: {
                    id: selected.id,
                    expectedRevision: selected.revision,
                  },
                  layout,
                })
              }
            >
              {tr("프로젝트 만들기")}
            </Button>
          </fieldset>
          {command.feedback}
          {command.error && !command.pending && !cueError && (
            <Button
              variant="quiet"
              className="ui-tonal-action"
              disabled={cueLoading}
              onClick={() => retryCues((n) => n + 1)}
            >
              {tr("큐시트 다시 확인")}
            </Button>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
