import { Link } from "@tanstack/react-router";
import {
  type ProgramDesignCatalog,
  type ProgramDesignVersion,
  programDesignReleaseSchema,
  programDesignVersionSchema,
} from "@webcg/contracts";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type GraphicMappingProgram,
  GraphicMappingSurface,
} from "../../features/graphic-editor/GraphicMappingSurface";
import {
  type GraphicDesignCommand,
  GraphicDesignWrite,
  graphicMappingTheme,
} from "../../features/graphic-editor/graphic-mapping";
import { ThemeInputStatus } from "../../features/program/ThemeInputStatus";
import { tr, useLocale } from "../../i18n";
import {
  type DraftRecord,
  type GraphicApi,
  messageFor,
  type Page,
  type Program,
} from "../../services/api";

const writers = new WeakMap<GraphicApi, Map<string, GraphicDesignWrite>>();
function mappingWriter(api: GraphicApi, draftId: string) {
  let drafts = writers.get(api);
  if (!drafts) {
    drafts = new Map();
    writers.set(api, drafts);
  }
  let writer = drafts.get(draftId);
  if (!writer) {
    writer = new GraphicDesignWrite(api);
    drafts.set(draftId, writer);
  }
  return writer;
}
type MappingData = {
  api: GraphicApi;
  draftId: string;
  draftRevision: number;
  reload: number;
  programId: string;
  programs: GraphicMappingProgram[];
  designs: ProgramDesignVersion[];
  inUse: boolean;
};
export type ConnectedGraphicMappingProps = {
  api: GraphicApi;
  record: DraftRecord;
  publications: readonly { revision: number }[];
  dirty: boolean;
  busy: boolean;
  preferredTheme?: string;
  preferredSlot?: string;
  onProgramChange: (programId: string) => Promise<void>;
  onBusyChange?: (locked: boolean) => void;
};

/** The original mapping panel writes real theme drafts, never their releases. */
export function ConnectedGraphicMapping({
  api,
  record,
  publications,
  dirty,
  busy,
  preferredTheme,
  preferredSlot,
  onProgramChange,
  onBusyChange,
}: ConnectedGraphicMappingProps) {
  useLocale();
  useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
    api.session.snapshot,
  );
  const draft = record.draft;
  // Multiple discovery tags are shown without rewriting them. Only the user's
  // explicit select invokes the parent's complete draft CAS save.
  const programId = draft.metadata.programIds[0] ?? "";
  const holder = useMemo(() => mappingWriter(api, draft.id), [api, draft.id]);
  const state = useSyncExternalStore(
    holder.writer.subscribe,
    holder.writer.snapshot,
    holder.writer.snapshot,
  );
  const [data, setData] = useState<MappingData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState("");
  const notifyBusy = useRef(onBusyChange);
  notifyBusy.current = onBusyChange;
  const readable = api.allowed("draft.read");
  const canDesign = readable && api.allowed("draft.edit") && !record.archived;
  const current =
    readable &&
    data?.api === api &&
    data.draftId === draft.id &&
    data.draftRevision === draft.revision &&
    data.reload === reload &&
    data.programId === programId
      ? data
      : null;
  useEffect(() => {
    notifyBusy.current?.(state.busy || !!state.pending);
  }, [state.busy, state.pending]);
  useEffect(() => {
    if (!readable) {
      setData(null);
      return;
    }
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const readPrograms = async () => {
          const programs: GraphicMappingProgram[] = [];
          const seen = new Set<string>();
          let after: string | null = null;
          do {
            const page: Page<Program> = await api.request(
              `/programs?limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
              { signal: abort.signal },
            );
            if (
              !Array.isArray(page.items) ||
              !(page.nextCursor === null || typeof page.nextCursor === "string")
            )
              throw new Error("invalid_response");
            for (const program of page.items) {
              if (
                program.workspaceId !== api.workspace ||
                typeof program.id !== "string" ||
                typeof program.title !== "string" ||
                programs.some((item) => item.id === program.id)
              )
                throw new Error("invalid_response");
              const slots = program.slots ?? [];
              if (
                !Array.isArray(slots) ||
                slots.some(
                  (slot) =>
                    typeof slot.id !== "string" ||
                    typeof slot.name !== "string",
                ) ||
                new Set(slots.map((slot) => slot.id)).size !== slots.length
              )
                throw new Error("invalid_response");
              programs.push({ id: program.id, title: program.title, slots });
            }
            after = page.nextCursor;
            if (after && seen.has(after)) throw new Error("invalid_response");
            if (after) seen.add(after);
          } while (after);
          return programs;
        };
        const [programs, usage, catalog] = await Promise.all([
          readPrograms(),
          api.request<{
            graphicId: string;
            inUse: boolean;
            programIds: string[];
          }>(`/drafts/${encodeURIComponent(draft.id)}/design-usage`, {
            signal: abort.signal,
          }),
          programId
            ? api.request<ProgramDesignCatalog>(
                `/programs/${encodeURIComponent(programId)}/designs`,
                { signal: abort.signal },
              )
            : Promise.resolve(null),
        ]);
        if (
          usage.graphicId !== draft.graphicId ||
          typeof usage.inUse !== "boolean" ||
          !Array.isArray(usage.programIds) ||
          usage.programIds.some((id) => typeof id !== "string") ||
          usage.inUse !== usage.programIds.length > 0
        )
          throw new Error("invalid_response");
        if (programId && !programs.some((program) => program.id === programId))
          throw new Error("invalid_response");
        if (catalog && !Array.isArray(catalog.versions))
          throw new Error("invalid_response");
        const designs = (catalog?.versions ?? []).map((version) => {
          const design = programDesignVersionSchema.parse(version);
          if (design.programId !== programId)
            throw new Error("invalid_response");
          return design;
        });
        if (new Set(designs.map((design) => design.id)).size !== designs.length)
          throw new Error("invalid_response");
        // The selected program's fixed release is read separately; its mappings
        // are never used as a mutable draft or overwritten by this panel.
        await Promise.all(
          designs
            .filter((design) => design.publishedRevision !== null)
            .map(async (design) => {
              const result = await api.request<{ design: unknown }>(
                `/programs/${encodeURIComponent(programId)}/designs/${encodeURIComponent(design.id)}/releases/${design.publishedRevision}`,
                { signal: abort.signal },
              );
              const release = programDesignReleaseSchema.parse(result.design);
              if (
                release.id !== design.id ||
                release.programId !== programId ||
                release.revision !== design.publishedRevision
              )
                throw new Error("invalid_response");
            }),
        );
        if (!abort.signal.aborted && api.allowed("draft.read")) {
          setData({
            api,
            draftId: draft.id,
            draftRevision: draft.revision,
            reload,
            programId,
            programs,
            designs,
            inUse: usage.inUse,
          });
          setLoading(false);
        }
      } catch (reason) {
        if (!abort.signal.aborted) {
          setData(null);
          setError(messageFor(reason));
          setLoading(false);
        }
      }
    })();
    return () => abort.abort();
  }, [
    api,
    draft.id,
    draft.graphicId,
    draft.revision,
    programId,
    readable,
    reload,
  ]);
  async function settled(result: { design: ProgramDesignVersion } | null) {
    notifyBusy.current?.(
      holder.writer.snapshot().busy || !!holder.writer.snapshot().pending,
    );
    if (result) {
      setLoading(true);
      setData((old) =>
        old?.api === api && old.draftId === draft.id
          ? {
              ...old,
              designs: old.designs.map((design) =>
                design.id === result.design.id ? result.design : design,
              ),
            }
          : old,
      );
      setNotice("테마 초안을 저장했습니다. 이미 게시된 테마는 유지됩니다.");
      setReload((value) => value + 1);
      return true;
    }
    if (holder.writer.snapshot().conflict) setReload((value) => value + 1);
    return false;
  }
  async function save(
    kind: GraphicDesignCommand["kind"],
    themeId: string,
    slotId: string,
    revision: number | null,
  ) {
    if (
      !canDesign ||
      dirty ||
      busy ||
      loading ||
      !current ||
      state.pending ||
      state.busy
    )
      return false;
    const design = current.designs.find((item) => item.id === themeId);
    const slot = current.programs
      .find((program) => program.id === programId)
      ?.slots.find((item) => item.id === slotId);
    if (
      !design ||
      (kind === "link" && !slot) ||
      (revision !== null &&
        !publications.some((publication) => publication.revision === revision))
    )
      return false;
    setNotice("");
    setError("");
    notifyBusy.current?.(true);
    try {
      return await settled(
        await holder.execute(
          design,
          {
            kind,
            programId,
            themeId,
            slotId,
            graphicId: draft.graphicId,
            revision,
          },
          slot?.name ?? slotId,
        ),
      );
    } catch (reason) {
      setError(messageFor(reason));
      notifyBusy.current?.(false);
      return false;
    }
  }
  async function recover() {
    if (!canDesign || holder.writer.snapshot().busy) return;
    notifyBusy.current?.(true);
    await settled(
      await (holder.writer.snapshot().recovery === "retry"
        ? holder.writer.retry()
        : holder.writer.recover()),
    );
  }
  const target = holder.target;
  return (
    <GraphicMappingSurface
      graphic={{ id: draft.graphicId, programId, publications }}
      programs={current?.programs ?? []}
      themes={current?.designs.map(graphicMappingTheme) ?? []}
      canDesign={canDesign}
      inUse={current?.inUse ?? false}
      disabled={
        dirty || busy || loading || !current || state.busy || !!state.pending
      }
      preferredTheme={preferredTheme}
      preferredSlot={preferredSlot}
      emptyNotice={
        loading
          ? "프로그램·테마 연결을 확인하고 있습니다."
          : error ||
            (!readable ? "프로그램·테마를 조회할 권한이 없습니다." : undefined)
      }
      notice={
        state.error ||
        error ||
        (dirty
          ? "저장하지 않은 변경이 있습니다. 원본을 저장한 뒤 연결을 변경하세요."
          : notice)
      }
      noticeRole={state.error || error ? "alert" : "status"}
      programChangedNotice={tr("프로그램 연결을 저장했습니다.")}
      recovery={
        target
          ? {
              kind: target.kind,
              themeId: target.themeId,
              slotId: target.slotId,
              label:
                state.recovery === "retry" ? "같은 요청 재시도" : "결과 확인",
              busy: state.busy,
              run: recover,
            }
          : undefined
      }
      renderProgramLink={(id, themeId) => (
        <div>
          {current?.designs
            .find((d) => d.id === themeId)
            ?.inputIssues?.filter((row) =>
              current.designs
                .find((d) => d.id === themeId)
                ?.mappings.some(
                  (m) => m.key === row.key && m.graphicId === draft.graphicId,
                ),
            )
            .map((row) => (
              <ThemeInputStatus key={row.key} issues={row.messages} />
            ))}
          <Link
            className="quiet-link"
            to="/programs/$programId"
            params={{ programId: id }}
            search={{ workspace: api.workspace, tab: "design", theme: themeId }}
          >
            {tr("프로그램의 테마 관리 →")}
          </Link>
        </div>
      )}
      onProgramChange={async (id) => {
        if (
          !canDesign ||
          dirty ||
          busy ||
          loading ||
          !current ||
          current.inUse ||
          state.pending
        )
          return false;
        try {
          await onProgramChange(id);
          holder.writer.clearError();
          setError("");
          setNotice("");
          return true;
        } catch (reason) {
          setError(messageFor(reason));
          return false;
        }
      }}
      onLink={(themeId, slotId, revision) =>
        save("link", themeId, slotId, revision)
      }
      onUnlink={(themeId, slotId) => save("unlink", themeId, slotId, null)}
    />
  );
}
