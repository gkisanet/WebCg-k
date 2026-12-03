import { useNavigate } from "@tanstack/react-router";
import {
  buildLiveStudioOutputUrl,
  type CatalogRecord,
  cueDraftToLiveProposals,
  gridDocumentSchema,
  type HtmlPublicationSummary,
  LIVE_CAMERA_PRESETS,
  type LiveCameraPreset,
  type LiveFeedEvent,
  type LiveOutputPublish,
  type LiveProposal,
  liveOutputChannelReceiptSchema,
  type PlayoutSummary,
} from "@webcg/contracts";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { LiveStudioSurface } from "../../features/live-studio/LiveStudioSurface";
import { tr, useLocale } from "../../i18n";
import {
  cuesheetMessageFor,
  messageFor,
  type PublicationSummary,
} from "../../services/api";
import { pages } from "../../shell/navigation-catalog";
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
  const [aiConfig, setAiConfig] = useState<CueAiConfig | null>(null);
  const [templates, setTemplates] = useState<CatalogTemplate[]>([]);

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

    void Promise.all([
      libraryPages<PublicationSummary>(api, "/publications", abort.signal, 50),
      libraryPages<HtmlPublicationSummary>(
        api,
        "/html-publications",
        abort.signal,
        50,
      ),
    ])
      .then(([native, html]) => {
        if (abort.signal.aborted) return;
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
  }, [api]);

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

  // 4단계: 선택한 카메라 프리셋의 안전영역을 Pro 그리드 가이드(/catalog/grid)로 저장합니다.
  const handleSaveAsGrid = useCallback(
    async (preset: LiveCameraPreset) => {
      if (!api.allowed("draft.edit")) return;
      setSavingGrid(true);
      try {
        const spec = LIVE_CAMERA_PRESETS[preset];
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
          document: gridDocumentSchema.parse({
            width: 1920,
            height: 1080,
            safe: 5,
            showSafe: true,
            guide: 0,
            reference: null,
            root: {
              kind: "layout",
              cells: spec.zones.map((z) => ({
                id: z.id,
                name: z.label,
                kind: "area" as const,
                x: z.x,
                y: z.y,
                width: z.width,
                height: z.height,
              })),
            },
          }),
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
      simpleMenuActive={simpleMenuActive}
      onToggleSimpleMenu={handleToggleSimpleMenu}
    />
  );
}
