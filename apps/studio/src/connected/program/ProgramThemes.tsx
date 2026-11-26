import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  type CatalogSummary,
  canonicalJson,
  type GraphicPublication,
  type HtmlGraphicPublication,
  type HtmlPublicationSummary,
  htmlPublicationSchema,
  htmlPublicationSummarySchema,
  type PendingProgramDesignMapping,
  type ProgramDesignCatalog,
  type ProgramDesignMapping,
  type ProgramRecord,
  type ProgramSlotField,
  parseGraphicPublication,
  validateHtmlProgramDesignFieldBindings,
  validateProgramDesignFieldBindings,
} from "@webcg/contracts";
import { ArrowUpRight, Check, History, Image, Plus } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { Status } from "../../components/Status";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { HtmlGraphicPreview } from "../../features/html-editor/HtmlGraphicPreview";
import { HtmlPlayback } from "../../features/html-editor/HtmlPlayback";
import { htmlEditorPath } from "../../features/html-editor/html-graphic-document";
import { SlotFieldsDialog } from "../../features/program/SlotFieldsDialog";
import { ThemeInputStatus } from "../../features/program/ThemeInputStatus";
import { tr, useLocale } from "../../i18n";
import type {
  DraftSummary,
  GraphicApi,
  PublicationSummary,
} from "../../services/api";
import { graphicWriteFor } from "../../services/graphic-writes";
import { newUsage } from "../../services/usage";
import { libraryPages } from "../library/library-api";
import { connectedSearchParams } from "../shell/route-search";
import {
  htmlPublicationPages,
  type ProgramResult,
  programReleasePages,
  programResult,
  useProgramRead,
} from "./program-api";

export function ConnectedProgramThemes({
  api,
  program,
  catalog,
  blocked,
  accept,
}: {
  api: GraphicApi;
  program: ProgramRecord;
  catalog: ProgramDesignCatalog;
  blocked: boolean;
  accept: (result: ProgramResult) => void;
}) {
  useLocale();
  const navigate = useNavigate();
  const search = connectedSearchParams(
    useLocation({ select: (l) => l.searchStr }),
  );
  const requested = search.get("theme");
  const theme =
    catalog.versions.find((t) => t.id === requested) ?? catalog.versions[0];
  const writer = useMemo(
    () =>
      graphicWriteFor<ProgramResult>(
        api,
        `program:${program.id}`,
        (value, command) => programResult(api, value, command),
      ),
    [api, program.id],
  );
  const write = useSyncExternalStore(writer.subscribe, writer.snapshot);
  const [notice, setNotice] = useState("");
  const [naming, setNaming] = useState<"theme" | "slot" | null>(null),
    [name, setName] = useState("");
  const [history, setHistory] = useState(false);
  const canEdit = api.allowed("draft.edit"),
    canPublish = api.allowed("graphic.publish");
  const locked = blocked || !!write.pending;
  const readGraphics = useCallback(
    async (signal: AbortSignal) => {
      const [drafts, publications, html, htmlSources] = await Promise.all([
        libraryPages<DraftSummary>(api, "/drafts?scope=all", signal, 100),
        libraryPages<PublicationSummary>(api, "/publications", signal, 100),
        libraryPages<unknown>(api, "/html-publications", signal, 50),
        libraryPages<CatalogSummary>(api, "/catalog/html", signal, 50),
      ]);
      if (
        htmlSources.some(
          (s) =>
            s.kind !== "html" ||
            s.workspaceId !== api.workspace ||
            !api.validAccess(s.access) ||
            (s.access.scope === "private" &&
              s.access.ownerActorId !== api.owner),
        )
      )
        throw Error("invalid_response");
      return {
        drafts,
        publications,
        htmlSources,
        html: html.map((v) => {
          const p = htmlPublicationSummarySchema.parse(v);
          if (p.workspaceId !== api.workspace) throw Error("invalid_response");
          return p;
        }),
      };
    },
    [api],
  );
  const graphics = useProgramRead(
    api,
    `theme-graphics:${program.id}`,
    readGraphics,
  );
  const readLatest = useCallback(
    async (signal: AbortSignal) =>
      theme?.publishedRevision
        ? await programReleasePages(api, program.id, theme.id, signal)
        : [],
    [api, program.id, theme?.id, theme?.publishedRevision],
  );
  const releases = useProgramRead(
    api,
    `theme-releases:${theme?.id}:${theme?.publishedRevision}`,
    readLatest,
  );
  const latest = releases.value?.[0];
  const changed =
    theme &&
    (!latest ||
      canonicalJson(theme.mappings) !== canonicalJson(latest.mappings) ||
      !!theme.pendingMappings?.length);
  const currentDefault = catalog.defaultDesign;
  const defaultTheme = catalog.versions.find(
    (t) => t.id === currentDefault?.id,
  );
  const defaultLabel = currentDefault
    ? `${defaultTheme?.title ?? currentDefault.id} · v${currentDefault.revision}`
    : "미지정";
  const choices = new Map<string, Choice>();
  for (const pub of graphics.value?.publications ?? [])
    choices.set(JSON.stringify(["scene", pub.graphicId]), {
      id: pub.graphicId,
      kind: "scene",
      title: pub.metadata.title,
      publication: pub,
    });
  for (const draft of graphics.value?.drafts ?? []) {
    const key = JSON.stringify(["scene", draft.graphicId]);
    choices.set(key, {
      ...choices.get(key),
      id: draft.graphicId,
      kind: "scene",
      title: draft.metadata.title,
      draft,
    });
  }
  for (const html of graphics.value?.html ?? [])
    choices.set(JSON.stringify(["html", html.id]), {
      id: html.id,
      kind: "html",
      title: html.title,
      html,
      htmlSource: graphics.value?.htmlSources.find((s) => s.id === html.id),
    });
  const slots = [...program.slots];
  // Keep old stable mapping keys visible even when the original program had no
  // slot catalog. Editing one row never silently deletes another mapping.
  for (const mapping of [
    ...(theme?.mappings ?? []),
    ...(theme?.pendingMappings ?? []),
  ])
    if (!slots.some((s) => s.id === mapping.key))
      slots.push({ id: mapping.key, name: mapping.title });
  const incomplete =
    slots.some((s) => !theme?.mappings.some((m) => m.key === s.id)) ||
    !!theme?.pendingMappings?.length;
  const finish = (result: ProgramResult | null) => {
    if (result) {
      accept(result);
      setNotice("그래픽 연결을 저장했습니다.");
    }
  };
  const finishNaming = (result: ProgramResult | null) => {
    if (!result) return;
    accept(result);
    setNaming(null);
    setName("");
    if (result.design) selectTheme(result.design.id);
  };
  const saveMapping = (
    slotId: string,
    next: ProgramDesignMapping | PendingProgramDesignMapping | null,
  ) => {
    if (!theme || locked) return;
    const mappings = theme.mappings.filter((m) => m.key !== slotId),
      pending = (theme.pendingMappings ?? []).filter((m) => m.key !== slotId);
    if (next) {
      if (next.revision === null) pending.push(next);
      else mappings.push(next);
    }
    void writer
      .execute(
        "program.design.save",
        `/programs/${encodeURIComponent(program.id)}/designs/${encodeURIComponent(theme.id)}`,
        "PUT",
        {
          expectedRevision: theme.revision,
          title: theme.title,
          mappings,
          pendingMappings: pending,
        },
      )
      .then(finish);
  };
  const setDefault = (revision: number) => {
    if (!theme) return;
    void writer
      .execute(
        "program.design.default",
        `/programs/${encodeURIComponent(program.id)}/design-default`,
        "PUT",
        {
          expectedRevision: catalog.programRevision,
          design: { id: theme.id, revision },
        },
      )
      .then((result) => {
        if (result) {
          accept(result);
          setNotice(
            "그래픽 원본 목록의 기본 테마를 변경했습니다. 큐시트는 각 상세 화면에서 테마를 적용하세요.",
          );
        }
      });
  };
  const saveSlotFields = async (slotId: string, fields: ProgramSlotField[]) => {
    const updatedSlots = program.slots.map((s) =>
      s.id === slotId
        ? fields.length
          ? { ...s, fields }
          : { id: s.id, name: s.name }
        : s,
    );
    const result = await writer.execute(
      "program.save",
      `/programs/${encodeURIComponent(program.id)}`,
      "PUT",
      {
        expectedRevision: catalog.programRevision,
        title: program.title,
        slots: updatedSlots,
      },
    );
    if (!result)
      throw new Error(
        writer.snapshot().error || "입력 규격을 저장하지 못했습니다.",
      );
    accept(result);
    setNotice("용도 입력 규격을 저장했습니다.");
  };
  const selectTheme = (id: string) =>
    void navigate({
      to: `/programs/${encodeURIComponent(program.id)}/`,
      search: {
        ...Object.fromEntries(search),
        workspace: api.workspace,
        tab: "design",
        theme: id,
      },
      resetScroll: false,
    });
  return (
    <section className="panel theme-composer" aria-label={tr("테마 구성")}>
      <div className="theme-toolbar">
        <div className="theme-picker">
          <label htmlFor="program-theme">{tr("테마")}</label>
          <select
            id="program-theme"
            value={theme?.id ?? ""}
            disabled={!catalog.versions.length || locked}
            onChange={(e) => {
              selectTheme(e.target.value);
              setNotice("");
            }}
          >
            {!catalog.versions.length && (
              <option value="">{tr("등록된 테마 없음")}</option>
            )}
            {catalog.versions.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
          {canEdit && (
            <Button
              variant="ghost"
              size="sm"
              disabled={locked}
              onClick={() => {
                setName("");
                setNaming("theme");
              }}
            >
              <Plus size={14} />
              {tr("새 테마")}
            </Button>
          )}
        </div>
        {theme && (
          <div className="theme-toolbar-actions">
            <Status>
              {!theme.publishedRevision
                ? tr("초안")
                : changed
                  ? tr("변경 사항 있음")
                  : tr("게시 v{{value0}}", { value0: theme.publishedRevision })}
            </Status>
            <Dialog open={history} onOpenChange={setHistory}>
              <DialogTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={tr("게시 이력")}
                  title={tr("게시 이력")}
                >
                  <History size={17} />
                </Button>
              </DialogTrigger>
              <DialogContent className="theme-history-dialog">
                <DialogHeader>
                  <DialogTitle>
                    {tr("{{value0}} 게시 이력", { value0: theme.title })}
                  </DialogTitle>
                  <DialogDescription>
                    {tr(
                      "고정 게시본을 확인하거나 그래픽 원본 표시의 기본값으로 지정합니다.",
                    )}
                  </DialogDescription>
                </DialogHeader>
                <div className="theme-history">
                  {releases.loading && (
                    <p role="status">{tr("불러오는 중…")}</p>
                  )}
                  {releases.error && <p role="alert">{releases.error}</p>}
                  {releases.value?.map((release) => (
                    <div key={release.revision}>
                      <div>
                        <strong>
                          {release.title} · v{release.revision}
                        </strong>
                        <p>
                          {release.mappings
                            .map(
                              (m) =>
                                `${m.title}: ${choices.get(JSON.stringify([m.kind ?? "scene", m.graphicId]))?.title ?? m.graphicId} r${m.revision}`,
                            )
                            .join(" / ")}
                        </p>
                      </div>
                      {currentDefault?.id === theme.id &&
                      currentDefault.revision === release.revision ? (
                        <span className="theme-default-tag">
                          <Check size={14} />
                          {tr("그래픽 원본 기본")}
                        </span>
                      ) : (
                        canEdit && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={locked}
                            aria-label={tr("기본 테마로 지정 v{{value0}}", {
                              value0: release.revision,
                            })}
                            onClick={() => setDefault(release.revision)}
                          >
                            {tr("v{{value0}}을 기본으로", {
                              value0: release.revision,
                            })}
                          </Button>
                        )
                      )}
                    </div>
                  ))}
                  {!releases.loading &&
                    !releases.error &&
                    !releases.value?.length && (
                      <p>{tr("그래픽 연결을 마친 뒤 테마를 게시해 주세요.")}</p>
                    )}
                </div>
              </DialogContent>
            </Dialog>
            {canPublish && (
              <Button
                disabled={
                  locked ||
                  !changed ||
                  incomplete ||
                  !theme.inputIssues ||
                  theme.inputIssues.some((row) => row.messages.length > 0) ||
                  !theme.mappings.length ||
                  releases.loading ||
                  !!releases.error
                }
                title={tr("현재 고정 그래픽 연결로 새 테마 게시본을 만듭니다.")}
                onClick={() =>
                  void writer
                    .execute(
                      "program.design.publish",
                      `/programs/${encodeURIComponent(program.id)}/designs/${encodeURIComponent(theme.id)}/releases`,
                      "POST",
                      { expectedRevision: theme.revision },
                    )
                    .then((result) => {
                      if (result) {
                        accept(result);
                        setNotice(
                          "테마 게시본을 만들었습니다. 기본 테마와 기존 큐시트는 유지됩니다.",
                        );
                      }
                    })
                }
              >
                {tr("테마 게시")}
              </Button>
            )}
          </div>
        )}
      </div>
      <div className="theme-default-line">
        <p>
          {tr("그래픽 원본 기본")}{" "}
          <strong data-testid="default-theme">{defaultLabel}</strong>
        </p>
        {theme?.publishedRevision &&
          !(
            currentDefault?.id === theme.id &&
            currentDefault.revision === theme.publishedRevision
          ) &&
          canEdit && (
            <Button
              variant="ghost"
              size="sm"
              disabled={locked}
              aria-label={tr("기본 테마로 지정 v{{value0}}", {
                value0: theme.publishedRevision,
              })}
              onClick={() => {
                if (theme.publishedRevision)
                  setDefault(theme.publishedRevision);
              }}
            >
              {tr("그래픽 원본 기본으로 · v{{value0}}", {
                value0: theme.publishedRevision,
              })}
            </Button>
          )}
      </div>
      {theme ? (
        <>
          <div className="theme-graphics-heading">
            <h2>
              {tr("그래픽 구성 ")}
              <span className="count">{slots.length}</span>
            </h2>
            <div className="theme-graphic-actions">
              {canEdit && (
                <Button asChild variant="outline" size="sm">
                  <Link
                    to="/graphics/"
                    search={{
                      workspace: api.workspace,
                      program: program.id,
                      theme: theme.id,
                      create: "graphic",
                    }}
                  >
                    <Plus size={14} />
                    {tr("새 그래픽")}
                  </Link>
                </Button>
              )}
              <Button asChild variant="ghost" size="icon-sm">
                <Link
                  to="/graphics/"
                  search={{ workspace: api.workspace, program: program.id }}
                  aria-label={tr("그래픽 원본 목록")}
                >
                  <ArrowUpRight size={17} />
                </Link>
              </Button>
            </div>
          </div>
          <div className="theme-bindings">
            <div className="theme-binding-labels" aria-hidden="true">
              <span>{tr("용도")}</span>
              <span>{tr("그래픽")}</span>
              <span>{tr("게시본")}</span>
              <span />
            </div>
            {slots.map((slot) => (
              <ThemeBinding
                key={`${theme.id}:${slot.id}`}
                api={api}
                program={program}
                slot={slot}
                mapping={
                  theme.mappings.find((m) => m.key === slot.id) ??
                  theme.pendingMappings?.find((m) => m.key === slot.id)
                }
                choices={[...choices.values()]}
                blocked={
                  locked || !canEdit || graphics.loading || !!graphics.error
                }
                writeError={write.error}
                recovery={
                  write.pending
                    ? write.recovery === "retry"
                      ? "같은 요청 재시도"
                      : "결과 확인"
                    : undefined
                }
                recovering={write.busy}
                recover={() =>
                  void (
                    write.recovery === "retry"
                      ? writer.retry()
                      : writer.recover()
                  ).then(finish)
                }
                inputIssues={
                  theme.inputIssues?.find((row) => row.key === slot.id)
                    ?.messages
                }
                themeId={theme.id}
                save={(next) => saveMapping(slot.id, next)}
                saveSlotFields={
                  canEdit && program.slots.some((s) => s.id === slot.id)
                    ? (fields) => saveSlotFields(slot.id, fields)
                    : undefined
                }
              />
            ))}
          </div>
          {!slots.length && (
            <div className="theme-empty">
              <p>{tr("이 테마에서 사용할 그래픽 용도를 추가하세요.")}</p>
              <small>{tr("예: 제목 자막, 출연자 소개, 오프닝")}</small>
            </div>
          )}
          <div className="theme-footer">
            {canEdit && (
              <Button
                variant="ghost"
                size="sm"
                disabled={locked}
                onClick={() => {
                  setName("");
                  setNaming("slot");
                }}
              >
                <Plus size={14} />
                {tr("용도 추가")}
              </Button>
            )}
            {incomplete && (
              <p>
                {tr(
                  "모든 용도에 게시된 그래픽을 연결한 뒤 테마를 게시할 수 있습니다.",
                )}
              </p>
            )}
          </div>
        </>
      ) : (
        <div className="theme-empty">
          <h2>{tr("등록된 디자인 테마가 없습니다")}</h2>
          <p>
            {canEdit
              ? tr("새 테마를 만들고 사용할 그래픽을 연결하세요.")
              : tr("디자이너가 프로그램의 첫 테마를 만들 수 있습니다.")}
          </p>
        </div>
      )}
      {(graphics.error || write.error) && (
        <p role="alert">{graphics.error || write.error}</p>
      )}
      {write.pending && (
        <Button
          disabled={write.busy}
          onClick={() =>
            void (
              write.recovery === "retry" ? writer.retry() : writer.recover()
            ).then(finish)
          }
        >
          {write.recovery === "retry"
            ? tr("같은 요청 재시도")
            : tr("결과 확인")}
        </Button>
      )}
      {write.conflict && (
        <p role="alert">
          {tr("저장본이 바뀌었습니다. 상단 최신본 확인 뒤 다시 선택하세요.")}
        </p>
      )}
      {notice && (
        <p className="theme-notice" role="status">
          {tr(notice)}
        </p>
      )}
      {naming && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v && !write.pending) setNaming(null);
          }}
        >
          <DialogContent className="resource-create-dialog">
            <DialogHeader>
              <DialogTitle>
                {naming === "theme"
                  ? tr("새 디자인 테마")
                  : tr("그래픽 용도 추가")}
              </DialogTitle>
              <DialogDescription>
                {naming === "theme"
                  ? tr("프로그램에 사용할 디자인 세트의 이름을 정합니다.")
                  : tr(
                      "이 프로그램의 모든 테마에서 같은 그래픽을 대응시키는 기준입니다.",
                    )}
              </DialogDescription>
            </DialogHeader>
            <form
              className="resource-create-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (locked || !name.trim()) return;
                const duplicate = (
                  naming === "theme"
                    ? catalog.versions.map((t) => t.title)
                    : slots.map((s) => s.name)
                ).includes(name.trim());
                if (duplicate) return;
                const creatingTheme = naming === "theme";
                void (
                  creatingTheme
                    ? writer.execute(
                        "program.design.create",
                        `/programs/${encodeURIComponent(program.id)}/designs`,
                        "POST",
                        { id: crypto.randomUUID(), title: name.trim() },
                      )
                    : writer.execute(
                        "program.save",
                        `/programs/${encodeURIComponent(program.id)}`,
                        "PUT",
                        {
                          expectedRevision: catalog.programRevision,
                          title: program.title,
                          slots: [
                            ...program.slots,
                            { id: crypto.randomUUID(), name: name.trim() },
                          ],
                        },
                      )
                ).then(finishNaming);
              }}
            >
              <label htmlFor="theme-name">
                {naming === "theme" ? tr("새 테마 이름") : tr("새 그래픽 용도")}
              </label>
              <Input
                id="theme-name"
                value={name}
                maxLength={60}
                disabled={locked}
                onChange={(e) => setName(e.target.value)}
                required
              />
              {(naming === "theme"
                ? catalog.versions.map((t) => t.title)
                : slots.map((s) => s.name)
              ).includes(name.trim()) && (
                <p role="alert">{tr("이미 사용 중인 이름입니다.")}</p>
              )}
              {write.error && <p role="alert">{write.error}</p>}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!!write.pending}
                  onClick={() => setNaming(null)}
                >
                  {tr("취소")}
                </Button>
                <Button
                  type={write.pending ? "button" : "submit"}
                  onClick={
                    write.pending
                      ? () =>
                          void (
                            write.recovery === "retry"
                              ? writer.retry()
                              : writer.recover()
                          ).then(finishNaming)
                      : undefined
                  }
                  disabled={
                    write.busy ||
                    !canEdit ||
                    (!write.pending &&
                      (locked ||
                        !name.trim() ||
                        (naming === "theme"
                          ? catalog.versions.map((t) => t.title)
                          : slots.map((s) => s.name)
                        ).includes(name.trim())))
                  }
                >
                  {write.pending
                    ? write.recovery === "retry"
                      ? tr("같은 요청 재시도")
                      : tr("결과 확인")
                    : naming === "theme"
                      ? tr("테마 추가")
                      : tr("추가")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

type Choice = {
  id: string;
  kind: "scene" | "html";
  html?: HtmlPublicationSummary;
  htmlSource?: CatalogSummary;
  title: string;
  draft?: DraftSummary;
  publication?: PublicationSummary;
};
function ThemeBinding({
  inputIssues,
  api,
  program,
  slot,
  mapping,
  choices,
  blocked,
  themeId,
  save,
  writeError,
  recovery,
  recovering,
  recover,
  saveSlotFields,
}: {
  api: GraphicApi;
  program: ProgramRecord;
  inputIssues?: string[];
  slot: { id: string; name: string; fields?: ProgramSlotField[] };
  mapping: ProgramDesignMapping | PendingProgramDesignMapping | undefined;
  choices: Choice[];
  blocked: boolean;
  themeId: string;
  writeError: string;
  recovery?: string;
  recovering: boolean;
  recover: () => void;
  save: (m: ProgramDesignMapping | PendingProgramDesignMapping | null) => void;
  saveSlotFields?: (fields: ProgramSlotField[]) => Promise<void>;
}) {
  useLocale();
  const selected = choices.find(
    (c) => c.id === mapping?.graphicId && c.kind === (mapping?.kind ?? "scene"),
  );
  const graphicId = selected?.id;
  const hasPublication = !!selected?.publication || !!selected?.html;
  const sourceKind = selected?.kind;
  const read = useCallback(
    async (signal: AbortSignal) =>
      hasPublication && graphicId
        ? sourceKind === "html"
          ? htmlPublicationPages(api, graphicId, signal)
          : libraryPages<PublicationSummary>(
              api,
              `/publications/${encodeURIComponent(graphicId)}/revisions`,
              signal,
              100,
            )
        : [],
    [api, graphicId, hasPublication, sourceKind],
  );
  const revisions = useProgramRead(
    api,
    `graphic-revisions:${selected?.kind}:${selected?.id}`,
    read,
  );
  return (
    <div className="theme-binding">
      <div>
        <strong>{slot.name}</strong>
        {saveSlotFields && (
          <SlotFieldsDialog
            slotName={slot.name}
            fields={slot.fields ?? []}
            disabled={blocked}
            importSourceLabel={selected?.title}
            onImportFromGraphic={
              mapping?.revision
                ? async () => {
                    if (mapping.kind === "html") {
                      const pub = htmlPublicationSchema.parse(
                        await api.request(
                          `/html-publications/${encodeURIComponent(mapping.graphicId)}/revisions/${mapping.revision}`,
                        ),
                      );
                      return pub.document.fields.map((f) => ({
                        key: f.id,
                        label: f.label,
                        type: f.type === "image" ? "image" : "text",
                      }));
                    }
                    const pub = parseGraphicPublication(
                      await api.request(
                        `/publications/${encodeURIComponent(mapping.graphicId)}/revisions/${mapping.revision}`,
                      ),
                    );
                    return pub.definition.base.fields.map((f) => ({
                      key: f.id,
                      label: f.label,
                      type: f.type === "image" ? "image" : "text",
                      ...(f.required ? { required: true } : {}),
                    }));
                  }
                : undefined
            }
            onSave={saveSlotFields}
          />
        )}
        {mapping?.revision && <ThemeInputStatus issues={inputIssues} />}
      </div>
      <div className="theme-graphic-choice">
        {mapping?.revision ? (
          <Dialog>
            <DialogTrigger asChild>
              <button
                type="button"
                className="theme-thumbnail"
                aria-label={tr("{{value0}} 미리보기", { value0: slot.name })}
              >
                <ProgramGraphicPreview api={api} mapping={mapping} />
              </button>
            </DialogTrigger>
            <DialogContent className="theme-preview-dialog">
              <DialogHeader>
                <DialogTitle>
                  {tr("{{value0}} 미리보기", { value0: slot.name })}
                </DialogTitle>
                <DialogDescription>
                  {tr("{{value0}} · r{{value1}}{{value2}}고정 게시본", {
                    value0: selected?.title ?? mapping.graphicId,
                    value1: mapping.revision,
                    value2: " ",
                  })}
                </DialogDescription>
              </DialogHeader>
              <ProgramGraphicPreview
                api={api}
                mapping={mapping}
                fieldEditor={(publication) => (
                  <FieldBindings
                    key={`${mapping.kind ?? "scene"}:${mapping.graphicId}:${mapping.revision}:${mapping.htmlStep ?? ""}:${canonicalJson(mapping.fieldBindings ?? {})}`}
                    publication={publication}
                    mapping={mapping}
                    slotFields={slot.fields}
                    hasIssues={!!inputIssues?.length}
                    blocked={blocked}
                    save={save}
                  />
                )}
              />
              {writeError && <p role="alert">{writeError}</p>}
              {recovery && (
                <Button disabled={recovering} onClick={recover}>
                  {recovery}
                </Button>
              )}
            </DialogContent>
          </Dialog>
        ) : (
          <span className="theme-thumbnail empty" aria-hidden="true">
            <Image size={18} />
          </span>
        )}
        <select
          aria-label={tr("{{value0}} 그래픽", { value0: slot.name })}
          value={
            mapping
              ? JSON.stringify([mapping.kind ?? "scene", mapping.graphicId])
              : ""
          }
          disabled={blocked}
          onChange={(e) => {
            const c = choices.find(
              (c) => JSON.stringify([c.kind, c.id]) === e.target.value,
            );
            save(
              c
                ? {
                    key: slot.id,
                    title: slot.name,
                    graphicId: c.id,
                    revision:
                      c.publication?.revision ?? c.html?.revision ?? null,
                    ...(c.kind === "html" ? { kind: "html" as const } : {}),
                  }
                : null,
            );
          }}
        >
          <option value="">{tr("그래픽 선택")}</option>
          {mapping && !selected && (
            <option
              value={JSON.stringify([
                mapping.kind ?? "scene",
                mapping.graphicId,
              ])}
            >
              {tr("{{value0}} · 기존 연결", { value0: mapping.graphicId })}
            </option>
          )}
          {choices.map((c) => (
            <option
              key={JSON.stringify([c.kind, c.id])}
              value={JSON.stringify([c.kind, c.id])}
            >
              {c.kind === "html" ? "HTML · " : ""}
              {c.title}
            </option>
          ))}
        </select>
      </div>
      <select
        aria-label={tr("{{value0}} 게시본", { value0: slot.name })}
        disabled={blocked || revisions.loading || !revisions.value?.length}
        value={mapping?.revision ?? ""}
        onChange={(e) => {
          if (mapping) save({ ...mapping, revision: Number(e.target.value) });
        }}
      >
        {(!mapping?.revision || !revisions.value?.length) && (
          <option value="">{tr("미게시")}</option>
        )}
        {mapping?.revision &&
          !revisions.value?.some((p) => p.revision === mapping.revision) && (
            <option value={mapping.revision}>r{mapping.revision}</option>
          )}
        {revisions.value?.map((pub) => (
          <option key={pub.revision} value={pub.revision}>
            r{pub.revision}
          </option>
        ))}
      </select>
      {(selected?.draft || selected?.htmlSource || !mapping) && (
        <Button
          asChild
          variant="ghost"
          size="icon"
          className="theme-source-link"
        >
          <Link
            to={
              selected?.draft
                ? `/graphics/${encodeURIComponent(selected.draft.id)}/edit/`
                : selected?.htmlSource
                  ? htmlEditorPath(selected.htmlSource.id)
                  : "/graphics/"
            }
            search={{
              workspace: api.workspace,
              program: program.id,
              theme: themeId,
              slot: slot.id,
              ...(!selected?.draft && !selected?.htmlSource
                ? { create: "graphic" }
                : {}),
            }}
            aria-label={
              selected?.draft || selected?.htmlSource
                ? tr("{{value0}} 원본 에디터 열기", { value0: slot.name })
                : tr("{{value0}} 그래픽 만들기", { value0: slot.name })
            }
          >
            {selected?.draft || selected?.htmlSource ? (
              <ArrowUpRight size={16} />
            ) : (
              <Plus size={16} />
            )}
          </Link>
        </Button>
      )}
      {revisions.error && <p role="alert">{revisions.error}</p>}
    </div>
  );
}
export function ProgramGraphicPreview(props: {
  api: GraphicApi;
  mapping: ProgramDesignMapping;
  fieldEditor?: (
    publication: GraphicPublication | HtmlGraphicPublication,
  ) => ReactNode;
}) {
  useLocale();
  return props.mapping.kind === "html" ? (
    <HtmlProgramGraphicPreview {...props} />
  ) : (
    <NativeProgramGraphicPreview {...props} />
  );
}
function HtmlProgramGraphicPreview({
  api,
  mapping,
  fieldEditor,
}: {
  api: GraphicApi;
  mapping: ProgramDesignMapping;
  fieldEditor?: (
    publication: GraphicPublication | HtmlGraphicPublication,
  ) => ReactNode;
}) {
  useLocale();
  const read = useCallback(
    async (signal: AbortSignal) => {
      const p = htmlPublicationSchema.parse(
        await api.request(
          `/html-publications/${encodeURIComponent(mapping.graphicId)}/revisions/${mapping.revision}`,
          { signal },
        ),
      );
      if (
        p.workspaceId !== api.workspace ||
        p.id !== mapping.graphicId ||
        p.revision !== mapping.revision
      )
        throw Error("invalid_response");
      return p;
    },
    [api, mapping.graphicId, mapping.revision],
  );
  const value = useProgramRead(
    api,
    `html-preview:${mapping.graphicId}:${mapping.revision}`,
    read,
  );
  return value.value ? (
    <div className="program-graphic-preview">
      {fieldEditor ? (
        <HtmlPlayback
          doc={value.value.document}
          values={value.value.document.values}
          step={mapping.htmlStep ?? value.value.document.steps[0]?.id ?? ""}
        />
      ) : (
        <HtmlGraphicPreview
          doc={value.value.document}
          step={mapping.htmlStep ?? value.value.document.steps[0]?.id ?? ""}
          compact
          guides={false}
        />
      )}
      {fieldEditor?.(value.value)}
    </div>
  ) : (
    <span role="status">{value.error || tr("HTML 미리보기 준비 중…")}</span>
  );
}
function NativeProgramGraphicPreview({
  api,
  mapping,
  fieldEditor,
}: {
  api: GraphicApi;
  mapping: ProgramDesignMapping;
  fieldEditor?: (
    publication: GraphicPublication | HtmlGraphicPublication,
  ) => ReactNode;
}) {
  useLocale();
  const read = useCallback(
    async (signal: AbortSignal) => {
      const pub = parseGraphicPublication(
        await api.request(
          `/publications/${encodeURIComponent(mapping.graphicId)}/revisions/${mapping.revision}`,
          { signal },
        ),
      );
      if (
        pub.workspaceId !== api.workspace ||
        pub.definition.id !== mapping.graphicId ||
        pub.definition.revision !== mapping.revision
      )
        throw Error("invalid_response");
      return pub;
    },
    [api, mapping.graphicId, mapping.revision],
  );
  const value = useProgramRead<GraphicPublication>(
    api,
    `preview:${mapping.graphicId}:${mapping.revision}`,
    read,
  );
  const prepared = useMemo(() => {
    if (!value.value) return null;
    const usage = newUsage(
      "program-preview",
      api.workspace,
      value.value,
      "program-preview",
      mapping.title,
    );
    usage.instance.variantId = mapping.variantId ?? null;
    return {
      blocks: [{ id: usage.id, usage }],
      publications: new Map([
        [`${mapping.graphicId}@${mapping.revision}`, value.value],
      ]),
    };
  }, [
    api.workspace,
    value.value,
    mapping.graphicId,
    mapping.revision,
    mapping.title,
    mapping.variantId,
  ]);
  return prepared ? (
    <div className="program-graphic-preview">
      <UsagePreview
        api={api}
        {...prepared}
        label={tr("테마 고정 게시본 미리보기")}
        allowRetry={false}
      />
      {value.value && fieldEditor?.(value.value)}
    </div>
  ) : (
    <span role="status">{value.error || tr("미리보기 준비 중…")}</span>
  );
}

function FieldBindings({
  publication,
  mapping,
  slotFields,
  hasIssues = false,
  blocked,
  save,
}: {
  publication: GraphicPublication | HtmlGraphicPublication;
  mapping: ProgramDesignMapping;
  slotFields?: readonly ProgramSlotField[];
  hasIssues?: boolean;
  blocked: boolean;
  save: (mapping: ProgramDesignMapping) => void;
}) {
  useLocale();
  const html = "document" in publication;
  const fields = html
    ? publication.document.fields
    : publication.definition.base.fields;
  const [step, setStep] = useState(mapping.htmlStep ?? "");
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      fields.map((field) => [
        field.id,
        Object.hasOwn(mapping.fieldBindings ?? {}, field.id)
          ? (mapping.fieldBindings?.[field.id] ?? field.id)
          : field.id,
      ]),
    ),
  );
  const { htmlStep: _oldStep, ...base } = mapping;
  void _oldStep;
  const next = {
    ...base,
    ...(html && step ? { htmlStep: step } : {}),
    fieldBindings: Object.fromEntries(
      Object.entries(values).map(([id, key]) => [id, key.trim()]),
    ),
  };
  let issue = "";
  try {
    if (html) validateHtmlProgramDesignFieldBindings(next, publication);
    else validateProgramDesignFieldBindings(next, publication);
  } catch (e) {
    issue = e instanceof Error ? e.message : "입력 연결을 확인하세요.";
  }
  const changed =
    (html && step !== (mapping.htmlStep ?? "")) ||
    fields.some(
      (field) =>
        values[field.id]?.trim() !==
        (mapping.fieldBindings?.[field.id] ?? field.id),
    );
  const hasCustomKeys = Object.keys(mapping.fieldBindings ?? {}).some(
    (id) => mapping.fieldBindings?.[id] !== id,
  );
  const schemaMatched =
    !!slotFields?.length && !hasIssues && !hasCustomKeys && !html;
  if (!fields.length && !html) return null;
  const form = (
    <form
      className="resource-create-form"
      aria-label={tr("테마 입력 연결")}
      onSubmit={(e) => {
        e.preventDefault();
        if (blocked || issue || !changed) return;
        save(next);
      }}
    >
      <h3>{tr("입력 연결")}</h3>
      <p>
        {tr(
          "서로 다른 그래픽에서 같은 문구·사진을 유지하려면 같은 공통 입력 키를 지정하세요. 글자 이름만으로 자동 연결하지 않습니다.",
        )}
      </p>
      {fields.map((field) => (
        <label
          key={field.id}
          htmlFor={`theme-input-${mapping.key}-${field.id}`}
        >
          {field.label}
          <Input
            id={`theme-input-${mapping.key}-${field.id}`}
            aria-label={tr("{{value0}} 공통 입력 키", { value0: field.label })}
            value={values[field.id] ?? ""}
            disabled={blocked}
            maxLength={160}
            required
            onChange={(e) =>
              setValues((old) =>
                Object.fromEntries([
                  ...Object.entries(old).filter(([id]) => id !== field.id),
                  [field.id, e.target.value],
                ]),
              )
            }
          />
        </label>
      ))}
      {html && (
        <label htmlFor={`theme-step-${mapping.key}`}>
          {tr("HTML 시작 단계")}
          <select
            id={`theme-step-${mapping.key}`}
            aria-label={tr("HTML 테마 시작 단계")}
            value={step}
            disabled={blocked}
            onChange={(e) => setStep(e.target.value)}
          >
            <option value="">
              {tr("기존 항목 단계 유지 · 새 항목은 첫 단계")}
            </option>
            {publication.document.steps.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {issue && <p role="alert">{tr(issue)}</p>}
      <Button type="submit" disabled={blocked || !!issue || !changed}>
        {tr("입력 연결 저장")}
      </Button>
    </form>
  );
  if (schemaMatched)
    return (
      <div className="theme-slot-schema-summary">
        <strong>
          {tr("용도 규격 자동 일치 · {{value0}}", {
            value0: slotFields.map((f) => f.label).join(", "),
          })}
        </strong>
        <details className="theme-advanced-bindings">
          <summary>{tr("고급 · 수동 입력 키 대응")}</summary>
          {form}
        </details>
      </div>
    );
  return form;
}
