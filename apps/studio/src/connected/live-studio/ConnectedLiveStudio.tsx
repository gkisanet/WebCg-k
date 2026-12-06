import { useNavigate } from "@tanstack/react-router";
import {
  buildLiveStudioOutputUrl,
  type CatalogRecord,
  type CatalogSummary,
  cueDraftToLiveProposals,
  gridDocumentSchema,
  gridDocumentToLiveCustomLayout,
  type HtmlPublicationSummary,
  LIVE_CAMERA_PRESETS,
  type LiveCameraPreset,
  type LiveCustomLayout,
  type LiveFeedEvent,
  type LiveHtmlDocument,
  type LiveOutputPublish,
  type LiveProposal,
  type LiveQueueItem,
  liveHtmlDocumentSchema,
  liveLayoutToGridDocument,
  liveOutputChannelReceiptSchema,
  type PlayoutSummary,
  resolveLiveCameraLayout,
} from "@webcg/contracts";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  applyHtmlAiResponse,
  type HtmlAiConfig,
} from "../../features/html-editor/html-ai";
import type { LiveHtmlGenerateParams } from "../../features/live-studio/LiveHtmlStudioDialog";
import { LiveStudioSurface } from "../../features/live-studio/LiveStudioSurface";
import { tr, useLocale } from "../../i18n";
import {
  cuesheetMessageFor,
  messageFor,
  type PublicationSummary,
} from "../../services/api";
import { pages } from "../../shell/navigation-catalog";
import { useProductHtmlAi } from "../ai/html-ai";
import { useWorkspaceApi } from "../context";
import { type CueAiConfig, cueAiPost } from "../cuesheet/cuesheet-ai-client";
import type { CueAiDraftResponse } from "../cuesheet/cuesheet-ai-draft";
import { validateCatalog } from "../library/Catalog";
import { libraryPages } from "../library/library-api";
import { usePersonalPreferences } from "../shell/personal-preferences";

type CatalogTemplate = {
  kind: "native" | "html";
  id: string;
  revision: number;
  title: string;
};

/**
 * 1~2인 크리에이터·라이브 진행자가 자주 쓰는 핵심 메뉴만 남기는 '간편 메뉴 모드' 필터.
 * 기존 방송국 전체 메뉴는 언제든 원클릭으로 복원할 수 있습니다.
 */
const CREATOR_CORE_PAGE_IDS = new Set([
  "dashboard",
  "live-studio",
  "cuesheets",
  "playout",
  "grids",
  "html",
]);

const CREATOR_FAVORITE_IDS = ["live-studio", "cuesheets", "playout", "grids"];

function isSimpleCreatorMenu(hidden: readonly string[]) {
  return (
    hidden.includes("newsroom") &&
    hidden.includes("review") &&
    hidden.includes("bundles")
  );
}

export function ConnectedLiveStudio() {
  useLocale();
  const api = useWorkspaceApi();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const navigate = useNavigate();
  const { menu, setMenu } = usePersonalPreferences();

  const [projects, setProjects] = useState<PlayoutSummary[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [availableGrids, setAvailableGrids] = useState<
    Array<{ id: string; title: string }>
  >([]);
  const [importingGrid, setImportingGrid] = useState(false);
  const [aiConfig, setAiConfig] = useState<CueAiConfig | null>(null);
  const [htmlAiConfig, setHtmlAiConfig] = useState<HtmlAiConfig | null>(null);
  const [templates, setTemplates] = useState<CatalogTemplate[]>([]);
  const htmlAi = useProductHtmlAi(api);

  // 보안 규칙: OBS 실시간 투명 출력 URL에는 단기 #key= 토큰이 포함되므로
  // React 메모리 상태에만 일시 보관하고 localStorage/sessionStorage에 저장하지 않습니다.
  const [liveChannelId, setLiveChannelId] = useState("");
  const [obsUrl, setObsUrl] = useState("");
  const [issuingObsUrl, setIssuingObsUrl] = useState(false);
  const [obsUrlError, setObsUrlError] = useState("");
  const [outputSyncError, setOutputSyncError] = useState("");
  const [savingGrid, setSavingGrid] = useState(false);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 1단계: 현재 작업공간의 송출 프로젝트, AI 설정, 게시 그래픽 목록을 병렬 조회합니다.
  useEffect(() => {
    const abort = new AbortController();

    void libraryPages<PlayoutSummary>(
      api,
      "/playout-projects",
      abort.signal,
      50,
    )
      .then((rows) => {
        if (abort.signal.aborted) return;
        setProjects(rows);
        setSelectedProjectId((prev) =>
          prev && rows.some((r) => r.id === prev) ? prev : (rows[0]?.id ?? ""),
        );
      })
      .catch(() => {
        if (!abort.signal.aborted) setProjects([]);
      });

    if (api.allowed("cuesheet.edit")) {
      void api
        .request<CueAiConfig>("/ai/config", { signal: abort.signal })
        .then((cfg) => {
          if (!abort.signal.aborted) setAiConfig(cfg);
        })
        .catch(() => {
          if (!abort.signal.aborted) setAiConfig(null);
        });
    } else {
      setAiConfig(null);
    }

    if (api.allowed("draft.edit")) {
      void htmlAi
        .config(abort.signal)
        .then((cfg) => {
          if (!abort.signal.aborted) setHtmlAiConfig(cfg);
        })
        .catch(() => {
          if (!abort.signal.aborted) setHtmlAiConfig(null);
        });
    } else {
      setHtmlAiConfig(null);
    }

    void Promise.all([
      libraryPages<PublicationSummary>(api, "/publications", abort.signal, 50),
      libraryPages<HtmlPublicationSummary>(
        api,
        "/html-publications",
        abort.signal,
        50,
      ),
      libraryPages<CatalogSummary>(api, "/catalog/grid", abort.signal, 30),
    ])
      .then(([native, html, grids]) => {
        if (abort.signal.aborted) return;
        setAvailableGrids(
          grids.map((g) => ({ id: g.id, title: g.title || g.id })),
        );
        setTemplates([
          ...native
            .filter((p) => p.fieldCount > 0)
            .slice(0, 12)
            .map((p) => ({
              kind: "native" as const,
              id: p.graphicId,
              revision: p.revision,
              title: p.metadata.title,
            })),
          ...html
            .filter((p) => p.fieldCount > 0)
            .slice(0, 12)
            .map((p) => ({
              kind: "html" as const,
              id: p.id,
              revision: p.revision,
              title: p.title,
            })),
        ]);
      })
      .catch(() => {
        if (!abort.signal.aborted) setTemplates([]);
      });

    return () => abort.abort();
  }, [api, htmlAi]);

  // Pro 송출대 바로가기용 프로젝트 선택을 갱신합니다 (직접 OBS 릴레이 채널은 독립 유지).
  const handleSelectProject = useCallback((id: string) => {
    setSelectedProjectId(id);
  }, []);

  const serverAiAvailable = Boolean(
    aiConfig?.enabled &&
      aiConfig.defaultModelId &&
      templates.length > 0 &&
      api.allowed("cuesheet.edit"),
  );

  // 2단계: 서버 AI가 설정되어 있으면 /ai/cuesheets를 호출해 제안 카드로 변환합니다.
  // 미설정이거나 오류 시 null을 반환하여 로컬 즉석 파서로 자동 폴백합니다.
  const handleServerSuggest = useCallback(
    async (
      feed: LiveFeedEvent,
      styleBrief: string,
    ): Promise<LiveProposal[] | null> => {
      if (!serverAiAvailable || !aiConfig?.defaultModelId) return null;
      const controller = new AbortController();
      try {
        const response = await cueAiPost<CueAiDraftResponse>(
          api,
          "/ai/cuesheets",
          {
            requestId: crypto.randomUUID(),
            modelId: aiConfig.defaultModelId,
            source: feed.rawText,
            brief: styleBrief.trim()
              ? `[라이브 퀵 스튜디오 · ${feed.category}] ${styleBrief.trim()}`
              : `[라이브 퀵 스튜디오 · ${feed.category}] 유튜브 라이브 자막 제안`,
            templates: templates
              .slice(0, 20)
              .map(({ kind, id, revision }) => ({ kind, id, revision })),
          },
          controller.signal,
        );
        const mapped = cueDraftToLiveProposals(
          response.result,
          feed.id,
          response.input.templates,
          () => crypto.randomUUID(),
          new Date().toISOString(),
        );
        return mapped.length > 0 ? mapped : null;
      } catch (cause) {
        // 서버 AI 장애가 라이브 진행을 막지 않도록 로컬 추출기로 안전하게 폴백합니다.
        void cuesheetMessageFor(cause);
        return null;
      }
    },
    [aiConfig, api, serverAiAvailable, templates],
  );

  // 3단계: 실시간 투명 OBS 출력 전용 릴레이 채널을 발급합니다 (별도 송출 프로젝트 없이 즉시 동작).
  const handleIssueObsUrl = useCallback(async () => {
    if (!api.allowed("playout.rehearse")) {
      setObsUrlError(tr("출력 주소를 발급할 송출 권한이 필요합니다."));
      return;
    }
    setIssuingObsUrl(true);
    setObsUrlError("");
    setOutputSyncError("");
    try {
      const receipt = liveOutputChannelReceiptSchema.parse(
        await api.json(
          "/live-studio/channels",
          "POST",
          {},
          crypto.randomUUID(),
        ),
      );
      const configured =
        import.meta.env.VITE_WEBCG_V2_RENDERER_URL ||
        document.querySelector<HTMLMetaElement>(
          'meta[name="webcg-renderer-url"]',
        )?.content ||
        "http://127.0.0.1:5277/";
      const url = buildLiveStudioOutputUrl(
        configured,
        location.origin,
        receipt.channelId,
        { key: receipt.readKey },
      );
      if (mounted.current) {
        setLiveChannelId(receipt.channelId);
        setObsUrl(url);
      }
    } catch (cause) {
      if (mounted.current) setObsUrlError(messageFor(cause));
    } finally {
      if (mounted.current) setIssuingObsUrl(false);
    }
  }, [api]);

  // 3-1단계: TAKE / OUT / CUT 및 테마 상태를 서버 릴레이로 즉시 푸시해 OBS 브라우저 소스와 동기화합니다.
  const handlePublishOutput = useCallback(
    async (payload: LiveOutputPublish) => {
      if (!liveChannelId) return;
      try {
        await api.json(
          `/live-studio/channels/${encodeURIComponent(liveChannelId)}/state`,
          "POST",
          payload,
        );
        if (mounted.current) setOutputSyncError("");
      } catch (cause) {
        if (mounted.current) {
          setOutputSyncError(
            tr("OBS 출력 동기화 실패: {{value0}}", {
              value0: messageFor(cause),
            }),
          );
        }
      }
    },
    [api, liveChannelId],
  );

  const handleOpenPlayoutWorkspace = useCallback(() => {
    if (selectedProjectId) {
      void navigate({
        to: "/playout/$projectId",
        params: { projectId: selectedProjectId },
        search: { workspace: api.workspace },
      });
    } else {
      void navigate({
        to: "/playout",
        search: { workspace: api.workspace },
      });
    }
  }, [api.workspace, navigate, selectedProjectId]);

  // 4단계: 선택한 카메라 프리셋 또는 맞춤 구도의 안전영역을 Pro 그리드 가이드(/catalog/grid)로 저장합니다.
  const handleSaveAsGrid = useCallback(
    async (
      preset: LiveCameraPreset,
      customLayout?: LiveCustomLayout | null,
    ) => {
      if (!api.allowed("draft.edit")) return;
      setSavingGrid(true);
      try {
        const spec = resolveLiveCameraLayout(preset, customLayout);
        const value = {
          kind: "grid" as const,
          title: `${spec.name} 안전영역`,
          description: spec.description,
          width: 1920,
          height: 1080,
          columns: 1,
          rows: 1,
          safePercent: 5,
          programId: null,
          document: liveLayoutToGridDocument(spec),
        };
        validateCatalog(
          api,
          await api.json<CatalogRecord>(
            "/catalog/grid",
            "POST",
            { id: crypto.randomUUID(), scope: "private", value },
            crypto.randomUUID(),
          ),
          "grid",
        );
      } finally {
        if (mounted.current) setSavingGrid(false);
      }
    },
    [api],
  );

  // 4-1단계: Pro 그리드 가이드(/catalog/grid)에서 구도 영역을 불러와 라이브 스튜디오 안전영역에 반영합니다.
  const handleImportGrid = useCallback(
    async (gridId: string): Promise<LiveCustomLayout | null> => {
      if (!gridId) return null;
      setImportingGrid(true);
      try {
        const entry = validateCatalog(
          api,
          await api.request<CatalogRecord>(
            `/catalog/grid/${encodeURIComponent(gridId)}`,
          ),
          "grid",
        );
        if (entry.value.kind !== "grid" || !entry.value.document) return null;
        return gridDocumentToLiveCustomLayout(
          entry.value.title,
          gridDocumentSchema.parse(entry.value.document),
        );
      } catch {
        return null;
      } finally {
        if (mounted.current) setImportingGrid(false);
      }
    },
    [api],
  );

  const serverHtmlAiAvailable = Boolean(
    htmlAiConfig?.enabled &&
      htmlAiConfig.defaultModelId &&
      api.allowed("draft.edit"),
  );

  // 5단계: Phase 3 — 서버 HTML AI(/ai/html/generate)로 카메라 안전 영역 맞춤형 HTML 모션을 생성합니다.
  const handleServerGenerateHtml = useCallback(
    async (
      params: LiveHtmlGenerateParams,
    ): Promise<{ document: LiveHtmlDocument; reply?: string } | null> => {
      if (!serverHtmlAiAvailable || !htmlAiConfig?.defaultModelId) return null;
      const controller = new AbortController();
      const requestId = crypto.randomUUID();
      const targetId = params.baseDocument.layout.selectedIds[0] ?? "lower";
      const promptParts = [
        `카메라 구도(${LIVE_CAMERA_PRESETS[params.cameraPreset].name}) 안전 영역(${targetId}) 안에서`,
        `테마(${params.styleTheme}), 모션 스타일(${params.motionStyle})로 방송용 HTML 모션 그래픽을 제작해 주세요.`,
        `핵심 문구: "${params.item.headline}"`,
        params.item.subtext ? `보조 설명: "${params.item.subtext}"` : "",
        params.instruction.trim()
          ? `추가 연출 지시: ${params.instruction.trim()}`
          : "",
        "기존 data-field(badge, author, headline, subtext) 바인딩과 show/out/settle WAAPI 훅을 유지하세요.",
      ]
        .filter(Boolean)
        .join(" ");
      try {
        const result = await htmlAi.generate(
          htmlAiConfig,
          {
            requestId,
            modelId: htmlAiConfig.defaultModelId,
            request: promptParts,
            document: params.baseDocument,
            brief: params.styleBrief,
            target: targetId,
            testValues: params.baseDocument.values,
            runtime: { step: "main", error: "", outdated: false },
            history: [],
            recent: [],
            earlier: [],
            previousFailure: null,
          },
          controller.signal,
        );
        const applied = applyHtmlAiResponse(
          params.baseDocument,
          result.proposal,
          requestId,
        );
        const validated = liveHtmlDocumentSchema.parse(applied.doc);
        return { document: validated, reply: applied.reply };
      } catch {
        return null;
      }
    },
    [htmlAi, htmlAiConfig, serverHtmlAiAvailable],
  );

  // 6단계: 생성된 AI HTML 모션 그래픽을 작업공간 HTML 그래픽 라이브러리(/catalog/html)에 저장합니다.
  const handleSaveHtmlToLibrary = useCallback(
    async (item: LiveQueueItem, document: LiveHtmlDocument) => {
      if (!api.allowed("draft.edit")) {
        throw new Error(
          tr("HTML 그래픽 라이브러리에 저장할 편집 권한이 필요합니다."),
        );
      }
      const validated = liveHtmlDocumentSchema.parse(document);
      validateCatalog(
        api,
        await api.json<CatalogRecord>(
          "/catalog/html",
          "POST",
          {
            id: crypto.randomUUID(),
            scope: "private",
            value: {
              kind: "html" as const,
              title: (item.title || item.headline).slice(0, 120),
              description: "라이브 퀵 스튜디오 AI HTML 모션 그래픽",
              width: validated.layout.grid.width,
              height: validated.layout.grid.height,
              programId: null,
              document: validated,
              html: validated.html,
            },
          },
          crypto.randomUUID(),
        ),
        "html",
      );
    },
    [api],
  );

  const simpleMenuActive = useMemo(
    () => isSimpleCreatorMenu(menu.hidden),
    [menu.hidden],
  );

  const handleToggleSimpleMenu = useCallback(() => {
    if (simpleMenuActive) {
      setMenu({ favorites: [], hidden: [], order: [] });
      return;
    }
    const hidden = pages
      .map((p) => p.id)
      .filter((id) => !CREATOR_CORE_PAGE_IDS.has(id));
    setMenu({
      favorites: CREATOR_FAVORITE_IDS,
      hidden,
      order: CREATOR_FAVORITE_IDS,
    });
  }, [setMenu, simpleMenuActive]);

  const projectOptions = useMemo(
    () =>
      projects.map((p) => ({
        id: p.id,
        title: p.title,
        outlet: p.outlet,
      })),
    [projects],
  );

  const availableTemplates = useMemo(
    () =>
      templates.map((t) => ({
        id: t.id,
        title: t.title,
        kind: t.kind === "html" ? "html" : "graphic",
      })),
    [templates],
  );

  return (
    <LiveStudioSurface
      parents={[
        {
          label: tr("대시보드"),
          to: "/dashboard",
          search: { workspace: api.workspace },
          ariaLabel: tr("대시보드로 돌아가기"),
        },
      ]}
      serverAiAvailable={serverAiAvailable}
      onServerSuggest={serverAiAvailable ? handleServerSuggest : undefined}
      serverHtmlAiAvailable={serverHtmlAiAvailable}
      onServerGenerateHtml={
        serverHtmlAiAvailable ? handleServerGenerateHtml : undefined
      }
      onSaveHtmlToLibrary={
        api.allowed("draft.edit") ? handleSaveHtmlToLibrary : undefined
      }
      availableTemplates={availableTemplates}
      projects={projectOptions}
      selectedProjectId={selectedProjectId}
      onSelectProject={handleSelectProject}
      obsUrl={obsUrl}
      issuingObsUrl={issuingObsUrl}
      obsUrlError={obsUrlError}
      onIssueObsUrl={handleIssueObsUrl}
      outputChannelId={liveChannelId || undefined}
      onPublishOutput={liveChannelId ? handlePublishOutput : undefined}
      outputSyncError={outputSyncError}
      onOpenPlayoutWorkspace={handleOpenPlayoutWorkspace}
      onSaveAsGrid={api.allowed("draft.edit") ? handleSaveAsGrid : undefined}
      savingGrid={savingGrid}
      availableGrids={availableGrids}
      onImportGrid={handleImportGrid}
      importingGrid={importingGrid}
      simpleMenuActive={simpleMenuActive}
      onToggleSimpleMenu={handleToggleSimpleMenu}
    />
  );
}
