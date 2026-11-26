import {
  Navigate,
  useBlocker,
  useLocation,
  useParams,
} from "@tanstack/react-router";
import {
  type GraphicDraft,
  type ProgramSlotField,
  parseGraphicPublication,
} from "@webcg/contracts";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import type { GraphicImageDialogProps } from "../../features/graphic-editor/GraphicFieldControls";
import { GraphicImageSourceProvider } from "../../features/graphic-editor/GraphicImageSource";
import {
  type GraphicEditorDraft,
  type GraphicWorkbenchRecord,
  GraphicWorkbenchSurface,
} from "../../features/graphic-editor/GraphicWorkbenchSurface";
import {
  createGraphicDocument,
  type GraphicDocument,
} from "../../features/graphic-editor/graphic-document";
import { GraphicFontProvider } from "../../features/graphic-editor/graphic-font-context";
import { graphicImageAssetPath } from "../../features/graphic-editor/graphic-image-source";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetRecord,
  type DraftRecord,
  messageFor,
  type Page,
  type Program,
  type PublicationPreparation,
  type PublicationRecord,
  type PublicationSummary,
  publishMessageFor,
  RequestError,
} from "../../services/api";
import { graphicWriteFor } from "../../services/graphic-writes";
import { useProductSvgAi } from "../ai/svg-ai";
import { useWorkspaceApi } from "../context";
import { useResourceSaveAs } from "../library/useResourceSaveAs";
import { connectedSearchParams } from "../shell/route-search";
import { ConnectedGraphicImageDialog } from "./GraphicImageDialog";
import { ConnectedGraphicMapping } from "./GraphicMapping";
import { GraphicPublicationPreview } from "./GraphicPublicationPreview";
import { GraphicPublicationReview } from "./GraphicPublicationReview";
import {
  type CuePreviewPublication,
  graphicCueContext,
} from "./graphic-cue-context";
import { graphicImageVector } from "./graphic-image-vector";
import { publicationReviewMatches } from "./graphic-publication-review";
import {
  staticEditorDocumentForDraft,
  staticEditorSourceForDraft,
} from "./static-editor-document";
import {
  copyStaticEditorDraft,
  StaticEditorResources,
} from "./static-editor-save";
import { useGraphicFonts } from "./useGraphicFonts";
import { useGraphicWorkbenchResources } from "./useGraphicWorkbenchResources";
import "../../features/graphic-editor/graphic-workbench.css";
import "../../features/graphic-editor/graphic-workspace.css";

type Loaded = {
  record: DraftRecord;
  graphic: GraphicWorkbenchRecord;
  context: ReturnType<typeof graphicCueContext>;
  slotContext?: {
    slotId: string;
    slotName: string;
    fields: readonly ProgramSlotField[];
  };
  query: string;
};
type WriteResult = DraftRecord | PublicationRecord;
const editorDocument = (draft: GraphicDraft) =>
  draft.editorSource
    ? (staticEditorDocumentForDraft(
        draft,
        draft.editorSource,
      ) as GraphicDocument)
    : undefined;
function productComposition(
  preset: Parameters<typeof createGraphicDocument>[0],
  variant?: number,
) {
  const document = createGraphicDocument(preset, variant);
  // Preset geometry is a real starting composition; its photo slot starts empty.
  for (const node of document.elements)
    if (node.type === "image") node.source = "";
  return document;
}

/** Actual API adapter for the reviewed workbench. It never renders a sample document. */
export function GraphicWorkspace() {
  useLocale();
  const api = useWorkspaceApi();
  const { graphicId } = useParams({ strict: false });
  const search = useLocation({ select: (location) => location.searchStr });
  if (graphicId === "new")
    return api.allowed("draft.edit") ? (
      <Navigate
        to="/graphics/"
        search={{
          ...Object.fromEntries(connectedSearchParams(search)),
          workspace: api.workspace,
          create: "graphic",
        }}
        replace
      />
    ) : (
      <div className="page">
        <p role="alert">{tr("이 페이지에 접근할 권한이 없습니다.")}</p>
      </div>
    );
  return (
    <GraphicWorkspaceSession
      key={`${api.owner}:${api.workspace}:${graphicId ?? ""}`}
      graphicId={graphicId}
    />
  );
}
function GraphicWorkspaceSession({ graphicId }: { graphicId?: string }) {
  useLocale();
  const api = useWorkspaceApi();
  const saveAs = useResourceSaveAs(api, "graphic", graphicId ?? "");
  const search = useLocation({ select: (location) => location.searchStr });
  const params = useMemo(() => connectedSearchParams(search), [search]);
  const cueId = params.get("cue"),
    requestedRevision = params.get("revision"),
    fromCueWork = params.get("fromCueWork");
  const query = JSON.stringify([cueId, requestedRevision, fromCueWork]);
  useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
    api.session.snapshot,
  );
  const resources = useMemo(
    () => new StaticEditorResources(api, window.location.origin),
    [api],
  );
  const writer = useMemo(
    () =>
      graphicWriteFor<WriteResult>(api, `draft:${graphicId}`, (value) => {
        const result =
          "publication" in value ? api.publication(value) : api.record(value);
        if (
          result.draft.id !== graphicId ||
          ("archived" in result && result.archived)
        )
          throw new Error("invalid_draft_identity");
        return result;
      }),
    [api, graphicId],
  );
  const command = useSyncExternalStore(
    writer.subscribe,
    writer.snapshot,
    writer.snapshot,
  );
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const svgAi = useProductSvgAi(api, loaded?.record.access.scope ?? "private");
  const managedFonts = useGraphicFonts(
    api,
    loaded?.record.access.scope ?? null,
  );
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (command.conflict) setAttempt((value) => value + 1);
  }, [command.conflict]);
  const [dirty, setDirty] = useState(false);
  const [mappingBusy, setMappingBusy] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [preparation, setPreparation] = useState<{
    value: PublicationPreparation | null;
    loading: boolean;
    error: string;
  }>({ value: null, loading: false, error: "" });
  const submitted = useRef<GraphicEditorDraft | null>(null);
  const lifetime = useRef(true);
  useEffect(() => {
    lifetime.current = true;
    return () => {
      lifetime.current = false;
    };
  }, []);
  const locked = dirty || !!command.pending || command.busy || mappingBusy;
  useBlocker({
    shouldBlockFn: () =>
      locked &&
      !window.confirm(
        "저장하지 않은 입력이나 확인 중인 요청이 있습니다. 화면을 떠나시겠습니까?",
      ),
    enableBeforeUnload: locked,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Explicit retry re-reads the same authenticated source.
  useEffect(() => {
    if (!graphicId || !api.allowed()) return;
    const abort = new AbortController();
    setLoadError("");
    void (async () => {
      try {
        const record = api.record(
          await api.request<DraftRecord>(
            `/drafts/${encodeURIComponent(graphicId)}`,
            { signal: abort.signal },
          ),
        );
        if (record.draft.id !== graphicId || record.archived)
          throw new RequestError(404, "not_found");
        const source = staticEditorSourceForDraft(record.draft, {
          fonts: record.draft.editorSource
            ? []
            : await resources.trustedFonts(record.draft.scene),
        });
        const publications: GraphicWorkbenchRecord["publications"] = [];
        const publicationContexts: CuePreviewPublication[] = [];
        if (record.draft.basePublication) {
          let after: string | null = null;
          const cursors = new Set<string>();
          do {
            const page: Page<PublicationSummary> = await api.request(
              `/publications/${encodeURIComponent(record.draft.graphicId)}/revisions?limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
              { signal: abort.signal },
            );
            for (const summary of page.items) {
              const value = parseGraphicPublication(
                await api.request(
                  `/publications/${encodeURIComponent(record.draft.graphicId)}/revisions/${summary.revision}`,
                  { signal: abort.signal },
                ),
              );
              if (
                value.workspaceId !== api.workspace ||
                value.definition.id !== record.draft.graphicId ||
                value.definition.revision !== summary.revision
              )
                throw new Error("invalid_publication_response");
              const publicationDraft: GraphicDraft = {
                ...record.draft,
                metadata: value.metadata,
                scene: value.definition.base,
                editorSource: value.definition.editorSource,
                elementMetadata: value.elementMetadata,
                form: value.form,
                exposedProperties: value.definition.exposedProperties,
                editorExposedProperties:
                  value.definition.editorExposedProperties,
              };
              const publicationSource = staticEditorSourceForDraft(
                publicationDraft,
                {
                  fonts: publicationDraft.editorSource
                    ? []
                    : await resources.trustedFonts(publicationDraft.scene),
                },
              );
              publications.push({
                revision: summary.revision,
                variant: 0,
                title: value.metadata.title,
                document: staticEditorDocumentForDraft(
                  publicationDraft,
                  publicationSource,
                ) as GraphicDocument,
              });
              publicationContexts.push(value);
            }
            after = page.nextCursor;
            if (after && cursors.has(after)) throw new Error("invalid_cursor");
            if (after) cursors.add(after);
          } while (after);
        }
        let cue: CuesheetRecord | null = null;
        if (cueId) {
          try {
            cue = await api.request<CuesheetRecord>(
              `/cuesheets/${encodeURIComponent(cueId)}`,
              { signal: abort.signal },
            );
          } catch (error) {
            if (
              !(
                error instanceof RequestError &&
                [403, 404].includes(error.status)
              )
            )
              throw error;
          }
        }
        let slotContext: Loaded["slotContext"];
        const programId =
          record.draft.metadata.programIds[0] ?? params.get("program") ?? "";
        const targetSlotId =
          params.get("slot") ?? record.draft.metadata.purposeRef?.id ?? "";
        if (programId && targetSlotId) {
          try {
            const programResponse = await api.request<{ program: Program }>(
              `/programs/${encodeURIComponent(programId)}`,
              { signal: abort.signal },
            );
            const matchedSlot = programResponse.program.slots?.find(
              (s) => s.id === targetSlotId,
            );
            if (matchedSlot) {
              slotContext = {
                slotId: matchedSlot.id,
                slotName: matchedSlot.name,
                fields: matchedSlot.fields ?? [],
              };
            }
          } catch {
            // Optional slot metadata should never block opening the graphic editor.
          }
        }
        const context = graphicCueContext({
          draft: record.draft,
          cueId,
          cue,
          revision: requestedRevision,
          fromCueWork,
          publications: publicationContexts,
        });
        if (!abort.signal.aborted && api.allowed())
          setLoaded({
            record,
            context,
            slotContext,
            query,
            graphic: {
              id: record.draft.id,
              title: record.draft.metadata.title,
              variant: 0,
              document: staticEditorDocumentForDraft(
                record.draft,
                source,
              ) as GraphicDocument,
              publications: publications.sort(
                (a, b) => a.revision - b.revision,
              ),
            },
          });
      } catch (error) {
        if (!abort.signal.aborted)
          setLoadError(
            error instanceof RequestError
              ? messageFor(error)
              : error instanceof Error
                ? error.message
                : messageFor(error),
          );
      }
    })();
    return () => abort.abort();
  }, [
    api,
    graphicId,
    resources,
    attempt,
    cueId,
    requestedRevision,
    fromCueWork,
    query,
  ]);
  const current = loaded?.record;
  const hasMotion =
    !!current?.draft.editorSource?.document.motion?.steps.length;
  const [motionReadiness, setMotionReadiness] = useState<{
    digest: string;
    ready: boolean;
  } | null>(null);
  const receiveMotionReadiness = useCallback(
    (ready: boolean) => {
      const digest = preparation.value?.candidateDigest;
      if (digest)
        setMotionReadiness((old) =>
          old?.digest === digest && old.ready === ready
            ? old
            : { digest, ready },
        );
    },
    [preparation.value?.candidateDigest],
  );
  const motionReady =
    !hasMotion ||
    (!!preparation.value &&
      motionReadiness?.digest === preparation.value.candidateDigest &&
      motionReadiness.ready);
  const library = useGraphicWorkbenchResources(
    api,
    current?.access.scope ?? null,
  );
  const matchedPreparation =
    !!current &&
    ((current.access.scope !== "private" && !hasMotion) ||
      publicationReviewMatches(preparation.value, {
        id: current.draft.id,
        revision: current.draft.revision,
        title: current.draft.metadata.title,
        nextPublication: (current.draft.basePublication?.revision ?? 0) + 1,
      }));
  useEffect(() => {
    if (
      !current ||
      (current.access.scope !== "private" && !hasMotion) ||
      !publishOpen ||
      command.pending ||
      !api.allowed("graphic.publish")
    )
      return;
    const abort = new AbortController();
    setPreparation({ value: null, loading: true, error: "" });
    void api
      .json<PublicationPreparation>(
        `/drafts/${encodeURIComponent(current.draft.id)}/publish/prepare`,
        "POST",
        { expectedRevision: current.draft.revision },
        undefined,
        abort.signal,
      )
      .then((value) => {
        if (
          !publicationReviewMatches(value, {
            id: current.draft.id,
            revision: current.draft.revision,
            title: current.draft.metadata.title,
            nextPublication: (current.draft.basePublication?.revision ?? 0) + 1,
          })
        )
          throw new Error("invalid_publication_preparation");
        if (
          value.motionCandidate &&
          (value.motionCandidate.workspaceId !== api.workspace ||
            value.motionCandidate.definition.id !== current.draft.graphicId)
        )
          throw new Error("invalid_publication_preparation");
        if (!abort.signal.aborted)
          setPreparation({ value, loading: false, error: "" });
      })
      .catch((error) => {
        if (!abort.signal.aborted)
          setPreparation({
            value: null,
            loading: false,
            error: publishMessageFor(error),
          });
      });
    return () => abort.abort();
  }, [api, current, publishOpen, command.pending, hasMotion]);
  const accept = useCallback(
    (value: WriteResult) => {
      if (!lifetime.current || !api.allowed()) return;
      setLoaded((before) => {
        if (!before) return before;
        const publication = "publication" in value ? value.publication : null;
        const record =
          "publication" in value
            ? { ...before.record, draft: value.draft }
            : value;
        if (record.draft.id !== before.record.draft.id)
          throw new Error("graphic_identity_mismatch");
        const publications = publication
          ? [
              ...before.graphic.publications.filter(
                (item) => item.revision !== publication.definition.revision,
              ),
              {
                revision: publication.definition.revision,
                title: publication.metadata.title,
                variant: 0,
                document:
                  (publication.definition.editorSource
                    ?.document as GraphicDocument) ?? before.graphic.document,
              },
            ].sort((a, b) => a.revision - b.revision)
          : before.graphic.publications;
        return {
          record,
          context: before.context,
          slotContext: before.slotContext,
          query: before.query,
          graphic: {
            ...before.graphic,
            title: record.draft.metadata.title,
            document: editorDocument(record.draft) ?? before.graphic.document,
            publications,
          },
        };
      });
    },
    [api],
  );
  const save = async (next: GraphicEditorDraft) => {
    if (!current || writer.snapshot().pending || mappingBusy)
      throw new Error("확인 중인 요청이 있습니다.");
    const candidate = await resources.prepare(
      current.draft,
      structuredClone(next),
      current.access.scope,
    );
    submitted.current = structuredClone(next);
    const value = await writer.execute(
      "draft.save",
      `/drafts/${encodeURIComponent(current.draft.id)}`,
      "PUT",
      { expectedRevision: current.draft.revision, draft: candidate },
    );
    if (!value)
      throw new Error(
        writer.snapshot().error || "저장 결과를 확인하지 못했습니다.",
      );
    accept(value);
  };
  const publish = async (next: GraphicEditorDraft) => {
    if (
      !current ||
      !matchedPreparation ||
      !motionReady ||
      (current.access.scope === "private" && !preparation.value)
    )
      throw new Error("게시 내용을 다시 확인해 주세요.");
    submitted.current = structuredClone(next);
    const value = await writer.execute(
      "publication.create",
      `/drafts/${encodeURIComponent(current.draft.id)}/publish`,
      "POST",
      {
        expectedRevision: current.draft.revision,
        ...(current.access.scope === "private"
          ? {
              disclosure: {
                candidateDigest: preparation.value?.candidateDigest,
              },
            }
          : {}),
      },
    );
    if (!value)
      throw new Error(
        writer.snapshot().error || "게시 결과를 확인하지 못했습니다.",
      );
    accept(value);
  };
  const recover = async () => {
    const value = await (writer.snapshot().recovery === "retry"
      ? writer.retry()
      : writer.recover());
    if (!value) return null;
    accept(value);
    const document = editorDocument(value.draft) ?? loaded?.graphic.document;
    if (!document) throw new Error("저장된 제작 문서를 확인할 수 없습니다.");
    return submitted.current ?? { title: value.draft.metadata.title, document };
  };
  const ImageDialog = useMemo(
    () =>
      function ImageDialog(props: GraphicImageDialogProps) {
        return (
          <ConnectedGraphicImageDialog
            {...props}
            onApply={async (source, name, vector) => {
              await props.onApply(source, name, vector);
              library.refreshImages();
            }}
            api={api}
            scope={current?.access.scope ?? "workspace"}
            programId={current?.draft.metadata.programIds[0] ?? null}
            disabled={!!writer.snapshot().pending || mappingBusy}
          />
        );
      },
    [
      api,
      current?.access.scope,
      current?.draft.metadata.programIds[0],
      writer,
      mappingBusy,
      library.refreshImages,
    ],
  );
  if (loadError && (!loaded || loaded.query !== query))
    return (
      <div className="page">
        <p role="alert">{tr(loadError)}</p>
        <Button
          variant="outline"
          disabled={locked}
          onClick={() => setAttempt((value) => value + 1)}
        >
          {tr("다시 불러오기")}
        </Button>
      </div>
    );
  if (!loaded || !current)
    return (
      <div className="page">
        <p role="status">{tr("그래픽 원본을 여는 중입니다.")}</p>
      </div>
    );
  return (
    <div className="page graphic-editor-page">
      <GraphicFontProvider families={managedFonts.families}>
        {managedFonts.error && (
          <p role="alert">
            {tr("서체 목록: {{value0}}", { value0: managedFonts.error })}
          </p>
        )}
        <GraphicImageSourceProvider api={api}>
          <GraphicWorkbenchSurface
            key={`${api.owner}:${api.workspace}:${current.draft.id}:${loaded.context.initialPreview}`}
            identity={`${api.workspace}:${api.owner}`}
            graphic={loaded.graphic}
            parents={loaded.context.parents}
            slotContext={loaded.slotContext}
            initialPreview={loaded.context.initialPreview}
            initialMapping={!!params.get("theme")}
            canDesign={api.allowed("draft.edit")}
            canPublish={
              api.allowed("graphic.publish") && api.allowed("asset.use")
            }
            externallyBusy={mappingBusy}
            grids={library.grids}
            svgAi={
              api.allowed("asset.use") && api.allowed("asset.upload")
                ? svgAi
                : undefined
            }
            imageAssets={library.imageAssets}
            resolveImageAsset={async (source, signal) => {
              const target = graphicImageAssetPath(
                source,
                api.base,
                window.location.origin,
              );
              const asset = api.asset(
                await api.request(target.path, { signal }),
              );
              if (
                !api.allowed("draft.edit") ||
                asset.id !== target.id ||
                asset.revision !== target.revision
              )
                throw Error("자산 사용 권한과 버전을 확인하세요.");
              return graphicImageVector(api, asset, signal);
            }}
            ImageDialog={ImageDialog}
            createDocument={productComposition}
            motionEnabled={true}
            onUnsavedChange={setDirty}
            saveAsRecovery={saveAs.recovery}
            onSaveAs={
              api.allowed("draft.edit")
                ? (next) =>
                    saveAs.save(async () => {
                      if (writer.snapshot().pending || mappingBusy)
                        throw new Error("확인 중인 요청을 먼저 완료해 주세요.");
                      const draft = await resources.prepare(
                        copyStaticEditorDraft(current.draft),
                        structuredClone(next),
                        "private",
                      );
                      return {
                        draft,
                        access: { scope: "private" },
                        ...(current
                          ? {
                              source: {
                                id: current.draft.id,
                                revision: current.draft.revision,
                              },
                            }
                          : {}),
                      };
                    })
                : undefined
            }
            onPublishOpenChange={setPublishOpen}
            publicationPreview={
              publishOpen &&
              matchedPreparation &&
              preparation.value?.motionCandidate ? (
                <GraphicPublicationPreview
                  api={api}
                  candidate={preparation.value.motionCandidate}
                  onReady={receiveMotionReadiness}
                />
              ) : undefined
            }
            publicationReview={
              current.access.scope === "private" || hasMotion ? (
                <GraphicPublicationReview
                  privateSource={current.access.scope === "private"}
                  preparation={matchedPreparation ? preparation.value : null}
                  loading={preparation.loading}
                  error={preparation.error}
                />
              ) : preparation.error ? (
                <p role="alert">{preparation.error}</p>
              ) : preparation.loading ? (
                <p role="status">{tr("게시 내용을 확인하고 있습니다.")}</p>
              ) : undefined
            }
            publishReady={
              matchedPreparation &&
              motionReady &&
              !preparation.loading &&
              !preparation.error
            }
            writeRecovery={
              command.pending?.uncertain
                ? {
                    action:
                      command.pending.action === "publication.create"
                        ? "publish"
                        : "save",
                    busy: command.busy,
                    phase: command.recovery ?? "check",
                    error: command.error,
                    onRecover: recover,
                  }
                : undefined
            }
            mapping={
              <ConnectedGraphicMapping
                api={api}
                record={current}
                publications={loaded.graphic.publications}
                dirty={dirty}
                busy={command.busy || !!command.pending || mappingBusy}
                preferredTheme={params.get("theme") ?? ""}
                preferredSlot={params.get("slot") ?? ""}
                onBusyChange={setMappingBusy}
                onProgramChange={async (programId) => {
                  if (dirty || command.pending)
                    throw new Error("문서 저장을 먼저 완료해 주세요.");
                  const next = {
                    ...current.draft,
                    metadata: {
                      ...current.draft.metadata,
                      programIds: programId ? [programId] : [],
                      purposeRef:
                        current.draft.metadata.purposeRef?.programId ===
                        programId
                          ? current.draft.metadata.purposeRef
                          : null,
                    },
                  };
                  submitted.current = {
                    title: loaded.graphic.title,
                    document:
                      loaded.graphic.document ?? productComposition("empty"),
                  };
                  const value = await writer.execute(
                    "draft.save",
                    `/drafts/${encodeURIComponent(current.draft.id)}`,
                    "PUT",
                    { expectedRevision: current.draft.revision, draft: next },
                  );
                  if (!value)
                    throw new Error(
                      writer.snapshot().error ||
                        "프로그램 변경 결과를 확인하지 못했습니다.",
                    );
                  accept(value);
                }}
              />
            }
            labels={{
              save: "저장",
              saved: "서버에 저장했습니다.",
              published: "새 게시본을 만들었습니다. 기존 적용본은 유지됩니다.",
              footer: loadError
                ? `서버본 다시 확인 필요: ${loadError}`
                : library.imageError || library.gridError
                  ? `서버 저장 · ${[library.imageError && `사진 목록: ${library.imageError}`, library.gridError && `그리드 목록: ${library.gridError}`].filter(Boolean).join(" · ")}`
                  : "서버 저장 · 정적 그래픽 제작",
              conflict:
                "다른 사용자가 원본을 저장했습니다. 내 편집은 유지됩니다.",
            }}
            onSave={save}
            onPublish={publish}
          />
        </GraphicImageSourceProvider>
      </GraphicFontProvider>
    </div>
  );
}
