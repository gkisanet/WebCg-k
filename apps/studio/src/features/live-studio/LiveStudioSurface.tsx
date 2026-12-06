import {
  buildLiveStudioMcpPrompt,
  defaultMotionStyleForKind,
  defaultZoneForKind,
  generateLocalLiveProposals,
  type LiveCameraPreset,
  type LiveCustomLayout,
  type LiveFeedCategory,
  type LiveFeedEvent,
  type LiveHtmlDocument,
  type LiveHtmlMotionStyle,
  type LiveHtmlSource,
  type LiveOutputAction,
  type LiveOutputCard,
  type LiveOutputLayers,
  type LiveOutputPublish,
  type LiveOutputState,
  type LiveOverlayZone,
  type LiveProposal,
  type LiveProposalImport,
  type LiveProposalKind,
  type LiveQueueItem,
  type LiveStyleTheme,
  liveFeedEventSchema,
  resolveLiveCameraLayout,
  synthesizeLiveHtmlDocument,
} from "@webcg/contracts";
import {
  ArrowDown,
  ArrowUp,
  Camera,
  Check,
  CheckCheck,
  Database,
  ExternalLink,
  FileText,
  Layers,
  MessageSquare,
  Mic,
  MicOff,
  Move,
  Pencil,
  Play,
  Radio,
  SkipForward,
  Sparkles,
  Square,
  Trash2,
  Tv,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { type WorkDestination, WorkHeader } from "../../shell/WorkHeader";
import { useReferenceBackdropMedia } from "../preview-backdrop/useReferenceBackdropMedia";
import { LiveConnectorsDialog } from "./LiveConnectorsDialog";
import {
  type LiveHtmlGenerateParams,
  LiveHtmlStudioDialog,
} from "./LiveHtmlStudioDialog";
import {
  CameraSetupDialog,
  McpPromptDialog,
  ObsConnectDialog,
  type ObsProjectOption,
  type StudioGridOption,
} from "./LiveStudioDialogs";
import { LiveStudioMonitor } from "./LiveStudioMonitor";
import { useLiveSpeechFeed } from "./useLiveSpeechFeed";
import { useYouTubeLiveChat } from "./useYouTubeLiveChat";
import "./live-studio.css";

const proposalKindLabels: Record<LiveProposalKind, string> = {
  "lower-third": "하단 자막",
  chapter: "챕터",
  "topic-card": "핵심 카드",
  "qa-card": "시청자 Q&A",
  quote: "핵심 인용",
  "data-card": "데이터 카드",
};

const zoneLabels: Record<LiveOverlayZone, string> = {
  lower: "하단",
  side: "사이드",
  top: "상단",
};

function toOutputCard(item: LiveQueueItem | null): LiveOutputCard | null {
  return item
    ? {
        id: item.id,
        kind: item.kind,
        zone: item.zone,
        headline: item.headline,
        subtext: item.subtext,
        author: item.author,
        badge: item.badge,
        ...(item.htmlGraphic ? { htmlGraphic: item.htmlGraphic } : {}),
        ...(item.htmlStyle ? { htmlStyle: item.htmlStyle } : {}),
      }
    : null;
}

export type LiveStudioSurfaceProps = {
  parents: WorkDestination[];
  isReference?: boolean;
  /** Optional server LLM suggestion handler; returns proposals or null to fall back to local extraction. */
  onServerSuggest?: (
    feed: LiveFeedEvent,
    styleBrief: string,
  ) => Promise<LiveProposal[] | null>;
  serverAiAvailable?: boolean;
  serverHtmlAiAvailable?: boolean;
  onServerGenerateHtml?: (
    params: LiveHtmlGenerateParams,
  ) => Promise<{ document: LiveHtmlDocument; reply?: string } | null>;
  onSaveHtmlToLibrary?: (
    item: LiveQueueItem,
    document: LiveHtmlDocument,
  ) => Promise<void> | void;
  availableTemplates?: Array<{ id: string; title: string; kind: string }>;
  projects?: ObsProjectOption[];
  selectedProjectId?: string;
  onSelectProject?: (id: string) => void;
  obsUrl?: string;
  issuingObsUrl?: boolean;
  obsUrlError?: string;
  onIssueObsUrl?: () => Promise<void> | void;
  /** Optional channel ID for live BroadcastChannel + direct OBS transparent output sync. */
  outputChannelId?: string;
  onPublishOutput?: (payload: LiveOutputPublish) => Promise<void> | void;
  outputSyncError?: string;
  onOpenPlayoutWorkspace?: () => void;
  onSaveAsGrid?: (
    preset: LiveCameraPreset,
    customLayout?: LiveCustomLayout | null,
  ) => Promise<void> | void;
  savingGrid?: boolean;
  availableGrids?: StudioGridOption[];
  onImportGrid?: (gridId: string) => Promise<LiveCustomLayout | null>;
  importingGrid?: boolean;
  onExportCuesheet?: (queue: LiveQueueItem[]) => Promise<void> | void;
  exportingCuesheet?: boolean;
  simpleMenuActive?: boolean;
  onToggleSimpleMenu?: () => void;
};

export function LiveStudioSurface({
  parents,
  isReference = false,
  onServerSuggest,
  serverAiAvailable = false,
  serverHtmlAiAvailable = false,
  onServerGenerateHtml,
  onSaveHtmlToLibrary,
  availableTemplates = [],
  projects = [],
  selectedProjectId = "",
  onSelectProject,
  obsUrl = "",
  issuingObsUrl = false,
  obsUrlError = "",
  onIssueObsUrl,
  outputChannelId,
  onPublishOutput,
  outputSyncError = "",
  onOpenPlayoutWorkspace,
  onSaveAsGrid,
  savingGrid = false,
  availableGrids = [],
  onImportGrid,
  importingGrid = false,
  onExportCuesheet,
  exportingCuesheet = false,
  simpleMenuActive = false,
  onToggleSimpleMenu,
}: LiveStudioSurfaceProps) {
  useLocale();

  // Studio camera & visual configuration
  const [cameraPreset, setCameraPreset] =
    useState<LiveCameraPreset>("two-shot");
  const [customLayout, setCustomLayout] = useState<LiveCustomLayout | null>(
    null,
  );
  const [editLayout, setEditLayout] = useState(false);
  const [styleTheme, setStyleTheme] = useState<LiveStyleTheme>("studio-dark");
  const [styleBrief, setStyleBrief] = useState("");
  const [showSafeZones, setShowSafeZones] = useState(true);
  const referenceMedia = useReferenceBackdropMedia();

  // Feed ingestion & AI Confirm Inbox
  const [category, setCategory] = useState<LiveFeedCategory>("script");
  const [rawText, setRawText] = useState("");
  const [authorInput, setAuthorInput] = useState("");
  const [sourceLabel, setSourceLabel] = useState("");
  const [instantTakeOnEnter, setInstantTakeOnEnter] = useState(false);
  const [feeds, setFeeds] = useState<LiveFeedEvent[]>([]);
  const [proposals, setProposals] = useState<LiveProposal[]>([]);
  const [suggesting, setSuggesting] = useState(false);
  const [editingProposalId, setEditingProposalId] = useState<string | null>(
    null,
  );
  const [editDraft, setEditDraft] = useState<{
    headline: string;
    subtext: string;
    zone: LiveOverlayZone;
  }>({ headline: "", subtext: "", zone: "lower" });

  // Confirmed Live Queue & Multi-Layer Playout State (PVW / PGM)
  const [queue, setQueue] = useState<LiveQueueItem[]>([]);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [onAirId, setOnAirId] = useState<string | null>(null);
  const [onAirLayers, setOnAirLayers] = useState<
    Partial<Record<LiveOverlayZone, LiveQueueItem>>
  >({});
  const [exiting, setExiting] = useState(false);
  const [monitorTab, setMonitorTab] = useState<"pgm" | "pvw">("pgm");
  const [notice, setNotice] = useState("");

  // Dialog states
  const [cameraDialogOpen, setCameraDialogOpen] = useState(false);
  const [obsDialogOpen, setObsDialogOpen] = useState(false);
  const [mcpDialogOpen, setMcpDialogOpen] = useState(false);
  const [connectorsDialogOpen, setConnectorsDialogOpen] = useState(false);
  const [autoHtmlOnConfirm, setAutoHtmlOnConfirm] = useState(false);
  const [htmlStudioItemId, setHtmlStudioItemId] = useState<string | null>(null);

  const exitTimer = useRef<number | null>(null);
  const broadcastRef = useRef<BroadcastChannel | null>(null);
  const outputRevRef = useRef(0);
  const lastOutputStateRef = useRef<LiveOutputState | null>(null);

  // 1단계: TAKE / OUT / CUT 및 멀티 레이어·맞춤 구도 상태를 로컬 BroadcastChannel과 서버 OBS 릴레이로 브로드캐스트합니다.
  const publishLiveOutput = useCallback(
    (
      action: LiveOutputAction,
      item: LiveQueueItem | null,
      presetOverride?: LiveCameraPreset,
      themeOverride?: LiveStyleTheme,
      layersOverride?: Partial<Record<LiveOverlayZone, LiveQueueItem | null>>,
      layoutOverride?: LiveCustomLayout | null,
    ) => {
      const effectiveLayout =
        layoutOverride !== undefined ? layoutOverride : customLayout;
      const serializedLayers: LiveOutputLayers | undefined = layersOverride
        ? {
            top: layersOverride.top ? toOutputCard(layersOverride.top) : null,
            side: layersOverride.side
              ? toOutputCard(layersOverride.side)
              : null,
            lower: layersOverride.lower
              ? toOutputCard(layersOverride.lower)
              : null,
          }
        : undefined;
      const payload: LiveOutputPublish = {
        cameraPreset: presetOverride ?? cameraPreset,
        ...(effectiveLayout ? { customLayout: effectiveLayout } : {}),
        styleTheme: themeOverride ?? styleTheme,
        action,
        card: action === "cut" || action === "idle" ? null : toOutputCard(item),
        ...(serializedLayers ? { layers: serializedLayers } : {}),
      };
      if (outputChannelId) {
        outputRevRef.current += 1;
        const nextState: LiveOutputState = {
          channelId: outputChannelId,
          revision: outputRevRef.current,
          ...payload,
          updatedAt: new Date().toISOString(),
        };
        lastOutputStateRef.current = nextState;
        broadcastRef.current?.postMessage(nextState);
      }
      if (onPublishOutput) {
        void onPublishOutput(payload);
      }
    },
    [cameraPreset, customLayout, onPublishOutput, outputChannelId, styleTheme],
  );

  // 같은 브라우저의 로컬 투명 출력창(/live-output/)과 실시간 동기화합니다.
  useEffect(() => {
    if (!outputChannelId || typeof BroadcastChannel === "undefined") {
      broadcastRef.current = null;
      return;
    }
    const bc = new BroadcastChannel(`webcg-live-studio:${outputChannelId}`);
    broadcastRef.current = bc;
    bc.onmessage = (event) => {
      if (
        event.data &&
        typeof event.data === "object" &&
        (event.data as { type?: string }).type === "hello" &&
        lastOutputStateRef.current
      ) {
        bc.postMessage(lastOutputStateRef.current);
      }
    };
    return () => {
      bc.close();
      if (broadcastRef.current === bc) broadcastRef.current = null;
    };
  }, [outputChannelId]);

  // 2단계: YouTube 라이브 채팅 커넥터에서 수집된 메시지를 AI 제안함(Confirm Gate)에 안전하게 쌓습니다.
  const youtube = useYouTubeLiveChat({
    onProposals: useCallback((incoming: LiveProposal[]) => {
      setProposals((prev) => [...incoming, ...prev]);
      setNotice(
        tr("YouTube 라이브 채팅에서 자막 제안 {{value0}}건을 받았습니다.", {
          value0: incoming.length,
        }),
      );
    }, []),
  });

  // 3단계: 마이크 실시간 음성 인식(STT) 버퍼를 AI 제안함으로 전달합니다.
  const handleSttFlush = useCallback(
    async (spokenText: string) => {
      const parsed = liveFeedEventSchema.safeParse({
        id: crypto.randomUUID(),
        category: "script",
        rawText: spokenText,
        sourceLabel: "실시간 마이크 STT",
        capturedAt: new Date().toISOString(),
      });
      if (!parsed.success) return;
      const event = parsed.data;
      setFeeds((prev) => [event, ...prev].slice(0, 40));
      let generated: LiveProposal[] | null = null;
      if (onServerSuggest) {
        try {
          generated = await onServerSuggest(event, styleBrief);
        } catch {
          generated = null;
        }
      }
      if (!generated || generated.length === 0) {
        generated = generateLocalLiveProposals(
          event,
          () => crypto.randomUUID(),
          new Date().toISOString(),
        );
      }
      if (generated.length > 0) {
        setProposals((prev) => [...generated, ...prev]);
        setNotice(
          tr("음성 인식(STT)에서 자막 제안 {{value0}}건을 생성했습니다.", {
            value0: generated.length,
          }),
        );
      }
    },
    [onServerSuggest, styleBrief],
  );

  const speech = useLiveSpeechFeed({
    onFlushText: (text) => {
      void handleSttFlush(text);
    },
  });

  // Clean up exit timers on unmount
  useEffect(() => {
    return () => {
      if (exitTimer.current) window.clearTimeout(exitTimer.current);
    };
  }, []);

  const pendingProposals = useMemo(
    () => proposals.filter((p) => p.status === "pending"),
    [proposals],
  );

  const previewItem = useMemo(
    () => queue.find((item) => item.id === previewId) ?? queue[0] ?? null,
    [queue, previewId],
  );

  const onAirCards = useMemo(() => {
    const ordered: LiveQueueItem[] = [];
    for (const zone of ["top", "side", "lower"] as const) {
      const layerItem = onAirLayers[zone];
      if (layerItem) ordered.push(layerItem);
    }
    return ordered;
  }, [onAirLayers]);

  const onAirItem = useMemo(
    () =>
      onAirCards.find((entry) => entry.id === onAirId) ?? onAirCards[0] ?? null,
    [onAirCards, onAirId],
  );

  const mcpPromptText = useMemo(
    () =>
      buildLiveStudioMcpPrompt({
        cameraPreset,
        customLayout,
        styleTheme,
        styleBrief,
        feeds,
        templates: availableTemplates,
      }),
    [
      cameraPreset,
      customLayout,
      styleTheme,
      styleBrief,
      feeds,
      availableTemplates,
    ],
  );

  const takeItem = useCallback(
    (itemId: string, directItem?: LiveQueueItem) => {
      if (exitTimer.current) {
        window.clearTimeout(exitTimer.current);
        exitTimer.current = null;
      }
      const target = directItem ?? queue.find((entry) => entry.id === itemId);
      setExiting(false);
      setOnAirId(itemId);
      setPreviewId(itemId);
      setMonitorTab("pgm");
      const nowIso = new Date().toISOString();
      const updatedTarget = target
        ? { ...target, airedCount: target.airedCount + 1, lastAiredAt: nowIso }
        : null;
      setQueue((prev) =>
        prev.map((entry) =>
          entry.id === itemId
            ? {
                ...entry,
                airedCount: entry.airedCount + 1,
                lastAiredAt: nowIso,
              }
            : entry,
        ),
      );
      if (updatedTarget) {
        const nextLayers: Partial<Record<LiveOverlayZone, LiveQueueItem>> = {
          ...(exiting ? {} : onAirLayers),
          [updatedTarget.zone]: updatedTarget,
        };
        setOnAirLayers(nextLayers);
        publishLiveOutput(
          "take",
          updatedTarget,
          undefined,
          undefined,
          nextLayers,
        );
      }
    },
    [exiting, onAirLayers, publishLiveOutput, queue],
  );

  const handleTake = useCallback(() => {
    const target = previewItem ?? queue[0];
    if (!target) return;
    takeItem(target.id, target);
    setNotice(tr("송출 시작: {{value0}}", { value0: target.headline }));
  }, [previewItem, queue, takeItem]);

  const handleNextTake = useCallback(() => {
    if (!queue.length) return;
    const currentIdx = queue.findIndex(
      (item) => item.id === (onAirId ?? previewId),
    );
    const nextItem = queue[(currentIdx + 1) % queue.length];
    if (!nextItem) return;
    takeItem(nextItem.id, nextItem);
    setNotice(tr("다음 자막 송출: {{value0}}", { value0: nextItem.headline }));
  }, [queue, onAirId, previewId, takeItem]);

  const handleOutZone = useCallback(
    (zone: LiveOverlayZone) => {
      const target = onAirLayers[zone];
      if (!target) return;
      const nextLayers: Partial<Record<LiveOverlayZone, LiveQueueItem | null>> =
        {
          ...onAirLayers,
          [zone]: null,
        };
      const remaining = (["top", "side", "lower"] as const)
        .map((z) => (z === zone ? null : onAirLayers[z]))
        .filter((x): x is LiveQueueItem => Boolean(x));

      if (remaining.length > 0) {
        const nextMap: Partial<Record<LiveOverlayZone, LiveQueueItem>> = {};
        for (const item of remaining) nextMap[item.zone] = item;
        setOnAirLayers(nextMap);
        const nextPrimary = remaining[remaining.length - 1] ?? null;
        setOnAirId(nextPrimary?.id ?? null);
        publishLiveOutput(
          "take",
          nextPrimary,
          undefined,
          undefined,
          nextLayers,
        );
        setNotice(
          tr("{{value0}} 레이어를 내렸습니다.", {
            value0: tr(zoneLabels[zone]),
          }),
        );
        return;
      }

      publishLiveOutput("out", target, undefined, undefined, nextLayers);
      setExiting(true);
      if (exitTimer.current) window.clearTimeout(exitTimer.current);
      exitTimer.current = window.setTimeout(() => {
        setOnAirLayers({});
        setOnAirId(null);
        setExiting(false);
        exitTimer.current = null;
      }, 200);
      setNotice(tr("현재 자막을 자연 퇴장(OUT)했습니다."));
    },
    [onAirLayers, publishLiveOutput],
  );

  const handleOut = useCallback(() => {
    if (onAirCards.length === 0) return;
    publishLiveOutput("out", onAirItem, undefined, undefined, {
      top: null,
      side: null,
      lower: null,
    });
    setExiting(true);
    if (exitTimer.current) window.clearTimeout(exitTimer.current);
    exitTimer.current = window.setTimeout(() => {
      setOnAirLayers({});
      setOnAirId(null);
      setExiting(false);
      exitTimer.current = null;
    }, 200);
    setNotice(tr("현재 자막을 자연 퇴장(OUT)했습니다."));
  }, [onAirCards.length, onAirItem, publishLiveOutput]);

  const handleCut = useCallback(() => {
    if (exitTimer.current) {
      window.clearTimeout(exitTimer.current);
      exitTimer.current = null;
    }
    setExiting(false);
    setOnAirLayers({});
    setOnAirId(null);
    publishLiveOutput("cut", null, undefined, undefined, {
      top: null,
      side: null,
      lower: null,
    });
    setNotice(tr("출력을 즉시 소거(CUT)했습니다."));
  }, [publishLiveOutput]);

  // Keyboard shortcuts: Space = TAKE (strictly blocked inside editable fields)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        !target ||
        target.isContentEditable ||
        ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(target.tagName) ||
        document.querySelector('[role="dialog"]')
      ) {
        return;
      }
      if (event.code === "Space" && !event.repeat) {
        event.preventDefault();
        handleTake();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleTake]);

  const confirmProposal = (proposal: LiveProposal, takeImmediately = false) => {
    const autoStyle = autoHtmlOnConfirm
      ? defaultMotionStyleForKind(proposal.kind)
      : undefined;
    const autoDoc =
      autoHtmlOnConfirm && autoStyle
        ? synthesizeLiveHtmlDocument({
            cameraPreset,
            customLayout,
            zone: proposal.zone,
            kind: proposal.kind,
            styleTheme,
            motionStyle: autoStyle,
            headline: proposal.headline,
            subtext: proposal.subtext,
            author: proposal.author,
            badge: proposal.badge,
          })
        : undefined;
    const nextItem: LiveQueueItem = {
      id: crypto.randomUUID(),
      proposalId: proposal.id,
      kind: proposal.kind,
      zone: proposal.zone,
      title: proposal.title,
      headline: proposal.headline,
      subtext: proposal.subtext,
      author: proposal.author,
      badge: proposal.badge,
      templateId: proposal.templateId,
      templateKind: proposal.templateKind,
      inputs: proposal.inputs,
      airedCount: takeImmediately ? 1 : 0,
      lastAiredAt: takeImmediately ? new Date().toISOString() : undefined,
      ...(autoDoc
        ? {
            htmlGraphic: autoDoc,
            htmlStyle: autoStyle,
            htmlSource: "synthesized" as const,
          }
        : {}),
    };
    setProposals((prev) =>
      prev.map((item) =>
        item.id === proposal.id ? { ...item, status: "confirmed" } : item,
      ),
    );
    setQueue((prev) => [...prev, nextItem]);
    setPreviewId(nextItem.id);
    if (takeImmediately) {
      takeItem(nextItem.id, nextItem);
      setNotice(
        tr("승인 후 즉시 송출했습니다: {{value0}}", {
          value0: nextItem.headline,
        }),
      );
    } else {
      setNotice(
        autoDoc
          ? tr(
              "‘{{value0}}’ 자막을 승인하고 AI HTML 모션을 자동 합성했습니다.",
              { value0: nextItem.headline },
            )
          : tr("‘{{value0}}’ 자막을 승인해 송출 대기 큐에 추가했습니다.", {
              value0: nextItem.headline,
            }),
      );
    }
  };

  const confirmAllPending = () => {
    if (!pendingProposals.length) return;
    const added: LiveQueueItem[] = pendingProposals.map((proposal) => {
      const autoStyle = autoHtmlOnConfirm
        ? defaultMotionStyleForKind(proposal.kind)
        : undefined;
      const autoDoc =
        autoHtmlOnConfirm && autoStyle
          ? synthesizeLiveHtmlDocument({
              cameraPreset,
              customLayout,
              zone: proposal.zone,
              kind: proposal.kind,
              styleTheme,
              motionStyle: autoStyle,
              headline: proposal.headline,
              subtext: proposal.subtext,
              author: proposal.author,
              badge: proposal.badge,
            })
          : undefined;
      return {
        id: crypto.randomUUID(),
        proposalId: proposal.id,
        kind: proposal.kind,
        zone: proposal.zone,
        title: proposal.title,
        headline: proposal.headline,
        subtext: proposal.subtext,
        author: proposal.author,
        badge: proposal.badge,
        templateId: proposal.templateId,
        templateKind: proposal.templateKind,
        inputs: proposal.inputs,
        airedCount: 0,
        ...(autoDoc
          ? {
              htmlGraphic: autoDoc,
              htmlStyle: autoStyle,
              htmlSource: "synthesized" as const,
            }
          : {}),
      };
    });
    const confirmedIds = new Set(pendingProposals.map((p) => p.id));
    setProposals((prev) =>
      prev.map((p) =>
        confirmedIds.has(p.id) ? { ...p, status: "confirmed" } : p,
      ),
    );
    setQueue((prev) => [...prev, ...added]);
    if (!previewId && added[0]) setPreviewId(added[0].id);
    setNotice(
      tr("제안 {{value0}}건을 모두 승인해 송출 큐에 담았습니다.", {
        value0: added.length,
      }),
    );
  };

  const dismissProposal = (id: string) => {
    setProposals((prev) =>
      prev.map((p) => (p.id === id ? { ...p, status: "dismissed" } : p)),
    );
    if (editingProposalId === id) setEditingProposalId(null);
  };

  const submitFeed = async () => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    const nowIso = new Date().toISOString();
    const parsed = liveFeedEventSchema.safeParse({
      id: crypto.randomUUID(),
      category,
      rawText: trimmed,
      author: authorInput.trim() || undefined,
      sourceLabel: sourceLabel.trim() || undefined,
      capturedAt: nowIso,
    });
    if (!parsed.success) {
      setNotice(tr("입력 내용의 길이나 형식을 확인해 주세요."));
      return;
    }
    const feed = parsed.data;
    setFeeds((prev) => [feed, ...prev].slice(0, 30));

    // 1. Live note shortcut: straight into Confirm Queue (and optional TAKE)
    if (category === "live_note") {
      const local = generateLocalLiveProposals(
        feed,
        () => crypto.randomUUID(),
        nowIso,
      );
      const first = local[0];
      if (first) {
        setProposals((prev) => [{ ...first, status: "confirmed" }, ...prev]);
        confirmProposal(first, instantTakeOnEnter);
      }
      setRawText("");
      return;
    }

    // 2. Script / Q&A / Data feed -> try server AI first if configured, else deterministic local analyzer
    setSuggesting(true);
    try {
      let generated: LiveProposal[] | null = null;
      if (category === "script" && onServerSuggest && serverAiAvailable) {
        try {
          generated = await onServerSuggest(feed, styleBrief);
        } catch {
          generated = null;
        }
      }
      const next =
        generated && generated.length > 0
          ? generated
          : generateLocalLiveProposals(feed, () => crypto.randomUUID(), nowIso);
      setProposals((prev) => [...next, ...prev]);
      setRawText("");
      if (category === "qa") setAuthorInput("");
      setNotice(
        tr(
          "{{value0}}건의 자막 제안을 생성했습니다. 확인 후 승인(Confirm)해 큐에 올리세요.",
          { value0: next.length },
        ),
      );
    } finally {
      setSuggesting(false);
    }
  };

  const handleImportExternalProposals = (payload: LiveProposalImport) => {
    const nowIso = new Date().toISOString();
    const feedId = crypto.randomUUID();
    const imported: LiveProposal[] = payload.proposals.map((item) => ({
      id: crypto.randomUUID(),
      feedId,
      kind: item.kind,
      status: "pending",
      zone: item.zone ?? defaultZoneForKind(item.kind),
      title: item.title ?? item.headline.slice(0, 48),
      headline: item.headline,
      subtext: item.subtext ?? "",
      author: item.author,
      badge: item.badge ?? "AI",
      sourceQuote: item.sourceQuote,
      createdAt: nowIso,
    }));
    setProposals((prev) => [...imported, ...prev]);
    setNotice(
      tr("외부 AI/MCP 제안 {{value0}}건을 제안함으로 가져왔습니다.", {
        value0: imported.length,
      }),
    );
  };

  const moveQueueItem = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= queue.length) return;
    setQueue((prev) => {
      const next = [...prev];
      const current = next[index];
      const swap = next[target];
      if (!current || !swap) return prev;
      next[index] = swap;
      next[target] = current;
      return next;
    });
  };

  const removeQueueItem = (id: string) => {
    setQueue((prev) => prev.filter((item) => item.id !== id));
    const activeEntry = onAirCards.find((entry) => entry.id === id);
    if (activeEntry) {
      handleOutZone(activeEntry.zone);
    }
    if (previewId === id) setPreviewId(null);
  };

  const handleApplyHtmlGraphic = (
    itemId: string,
    document: LiveHtmlDocument,
    style: LiveHtmlMotionStyle,
    source: LiveHtmlSource,
  ) => {
    let updatedItem: LiveQueueItem | null = null;
    setQueue((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        updatedItem = {
          ...item,
          htmlGraphic: document,
          htmlStyle: style,
          htmlSource: source,
        };
        return updatedItem;
      }),
    );
    setPreviewId(itemId);
    if (updatedItem) {
      const committed: LiveQueueItem = updatedItem;
      const isLive = onAirLayers[committed.zone]?.id === itemId && !exiting;
      if (isLive) {
        const nextLayers = { ...onAirLayers, [committed.zone]: committed };
        setOnAirLayers(nextLayers);
        publishLiveOutput("take", committed, undefined, undefined, nextLayers);
      }
      setNotice(
        tr("‘{{value0}}’ 항목에 HTML 모션 그래픽을 적용했습니다.", {
          value0: committed.headline,
        }),
      );
    }
  };

  const handleClearHtmlGraphic = (itemId: string) => {
    let updatedItem: LiveQueueItem | null = null;
    setQueue((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const {
          htmlGraphic: _doc,
          htmlStyle: _style,
          htmlSource: _src,
          ...rest
        } = item;
        updatedItem = rest;
        return rest;
      }),
    );
    if (updatedItem) {
      const committed: LiveQueueItem = updatedItem;
      if (onAirLayers[committed.zone]?.id === itemId && !exiting) {
        const nextLayers = { ...onAirLayers, [committed.zone]: committed };
        setOnAirLayers(nextLayers);
        publishLiveOutput("take", committed, undefined, undefined, nextLayers);
      }
    }
    setNotice(tr("HTML 모션을 해제하고 기본 방송 카드로 전환했습니다."));
  };

  const syncSynthesizedHtmlItems = (
    nextPreset: LiveCameraPreset,
    nextTheme: LiveStyleTheme,
    nextCustomLayout: LiveCustomLayout | null,
  ) => {
    const resynthesize = (item: LiveQueueItem): LiveQueueItem => {
      if (!item.htmlGraphic || item.htmlSource !== "synthesized") return item;
      const nextDoc = synthesizeLiveHtmlDocument({
        cameraPreset: nextPreset,
        customLayout: nextCustomLayout,
        zone: item.zone,
        kind: item.kind,
        styleTheme: nextTheme,
        motionStyle: item.htmlStyle ?? defaultMotionStyleForKind(item.kind),
        headline: item.headline,
        subtext: item.subtext,
        author: item.author,
        badge: item.badge,
      });
      return { ...item, htmlGraphic: nextDoc };
    };

    setQueue((prev) => prev.map(resynthesize));
    const nextLayers: Partial<Record<LiveOverlayZone, LiveQueueItem>> = {};
    let hasActive = false;
    for (const z of ["top", "side", "lower"] as const) {
      const entry = onAirLayers[z];
      if (entry) {
        nextLayers[z] = resynthesize(entry);
        hasActive = true;
      }
    }
    if (hasActive && !exiting) {
      setOnAirLayers(nextLayers);
      const primary =
        (onAirId
          ? Object.values(nextLayers).find((e) => e?.id === onAirId)
          : null) ??
        Object.values(nextLayers)[0] ??
        null;
      publishLiveOutput(
        "take",
        primary,
        nextPreset,
        nextTheme,
        nextLayers,
        nextCustomLayout,
      );
    }
  };

  const handleCameraPresetChange = (nextPreset: LiveCameraPreset) => {
    setCameraPreset(nextPreset);
    setCustomLayout(null);
    syncSynthesizedHtmlItems(nextPreset, styleTheme, null);
  };

  const handleStyleThemeChange = (nextTheme: LiveStyleTheme) => {
    setStyleTheme(nextTheme);
    syncSynthesizedHtmlItems(cameraPreset, nextTheme, customLayout);
  };

  const handleUpdateCustomLayout = (nextLayout: LiveCustomLayout) => {
    setCustomLayout(nextLayout);
    syncSynthesizedHtmlItems(cameraPreset, styleTheme, nextLayout);
  };

  const handleAddSpeakerMask = () => {
    const resolved = resolveLiveCameraLayout(cameraPreset, customLayout);
    if (resolved.speakerMasks.length >= 8) return;
    const idx = resolved.speakerMasks.length + 1;
    const offset = ((idx - 1) % 3) * 0.16;
    const next: LiveCustomLayout = {
      name: resolved.name,
      zones: resolved.zones,
      speakerMasks: [
        ...resolved.speakerMasks,
        {
          id: `speaker-${Date.now()}`,
          label: tr("인물 영역 {{value0}}", { value0: idx }),
          x: Math.min(0.7, 0.22 + offset),
          y: 0.18,
          width: 0.24,
          height: 0.54,
        },
      ],
    };
    handleUpdateCustomLayout(next);
  };

  const handleResetCustomLayout = () => {
    setCustomLayout(null);
    setEditLayout(false);
    syncSynthesizedHtmlItems(cameraPreset, styleTheme, null);
  };

  const handleImportGridSelection = async (gridId: string) => {
    if (!onImportGrid || !gridId) return;
    const imported = await onImportGrid(gridId);
    if (imported) {
      handleUpdateCustomLayout(imported);
      setShowSafeZones(true);
      setNotice(
        tr("작업공간 그리드 ‘{{value0}}’ 구도를 적용했습니다.", {
          value0: imported.name ?? "",
        }),
      );
    }
  };

  const loadSampleFeed = () => {
    if (category === "qa") {
      setRawText(
        "[우주덕후] 블랙홀 사건의 지평선 안에서는 정말 시간이 멈추나요?\n과학소년: 제임스 웹 망원경으로 외계 생명체 흔적을 찾을 수 있을까요?",
      );
      return;
    }
    if (category === "data_feed") {
      setSourceLabel(tr("우주 망원경 비교"));
      setRawText(
        "허블 반사경: 2.4m\n제임스 웹 반사경: 6.5m\n관측 감도: 약 100배 향상",
      );
      return;
    }
    if (category === "live_note") {
      setRawText(
        tr("잠시 후 Q&A 코너로 넘어갑니다\n채팅으로 질문을 남겨 주세요"),
      );
      return;
    }
    setRawText(
      [
        "# 1부 · 제임스 웹 망원경의 새로운 우주 관측",
        "",
        "게스트: 궤도 (과학 커뮤니케이터)",
        "",
        "“초기 은하는 기존 이론보다 훨씬 빠르게 성장했습니다.” - 최신 관측 논문",
        "",
        "적외선 감도: 허블 우주 망원경 대비 100배 향상된 심우주 관측 성능",
      ].join("\n"),
    );
  };

  const feedPlaceholder =
    category === "script"
      ? tr(
          "라이브 대본, 기사 요약, 메모를 붙여넣으세요. (# 챕터, 게스트: 이름 (직함), “인용구”, 핵심 수치를 자동 분류합니다)",
        )
      : category === "qa"
        ? tr(
            "유튜브 라이브 채팅이나 질문을 붙여넣으세요. 예: [시청자] 질문 내용 (여러 줄 일괄 붙여넣기 가능)",
          )
        : category === "data_feed"
          ? tr(
              "핵심 수치나 JSON / ‘항목: 값’ 데이터를 붙여넣으세요. 예: 기준금리: 3.00%",
            )
          : tr("방송 중 띄울 한 줄 자막을 입력하고 Enter를 누르세요.");

  const displayedCards = useMemo(() => {
    if (monitorTab === "pgm") return onAirCards;
    return previewItem ? [previewItem] : [];
  }, [monitorTab, onAirCards, previewItem]);
  const activeCameraSpec = resolveLiveCameraLayout(cameraPreset, customLayout);

  return (
    <div className="page live-studio-page">
      <WorkHeader parents={parents} title={tr("라이브 퀵 스튜디오")}>
        <div className="ls-header-tools">
          <span className="ls-mode-pill">
            <Sparkles size={12} aria-hidden="true" />
            {tr("AI 크리에이터 허브")}
          </span>
          {onToggleSimpleMenu && (
            <Button
              type="button"
              variant="quiet"
              size="sm"
              aria-pressed={simpleMenuActive}
              onClick={onToggleSimpleMenu}
            >
              <Layers size={14} aria-hidden="true" />
              {simpleMenuActive ? tr("방송국 전체 메뉴") : tr("간편 메뉴 모드")}
            </Button>
          )}
          <Button
            type="button"
            variant="quiet"
            size="sm"
            onClick={() => setCameraDialogOpen(true)}
          >
            <Camera size={14} aria-hidden="true" />
            {tr("카메라 구도")}
          </Button>
          <Button
            type="button"
            variant="quiet"
            size="sm"
            aria-pressed={youtube.status === "connected" || speech.listening}
            onClick={() => setConnectorsDialogOpen(true)}
          >
            <Radio size={14} aria-hidden="true" />
            {tr("실시간 커넥터")}
          </Button>
          <Button
            type="button"
            variant="quiet"
            size="sm"
            onClick={() => setMcpDialogOpen(true)}
          >
            <Sparkles size={14} aria-hidden="true" />
            {tr("MCP · AI 연동")}
          </Button>
          <Button
            type="button"
            variant={obsUrl ? "quiet" : "default"}
            size="sm"
            onClick={() => setObsDialogOpen(true)}
          >
            <Tv size={14} aria-hidden="true" />
            {tr("OBS 연결")}
          </Button>
        </div>
      </WorkHeader>

      <div className="ls-desk">
        {/* Column 1: Data Feed Ingestion + AI Proposal Confirm Inbox */}
        <section
          className="ls-col ls-col-feed"
          aria-label={tr("데이터 피드 및 AI 자막 제안함")}
        >
          <header className="ls-col-head">
            <h2>
              <Sparkles size={15} aria-hidden="true" />
              {tr("피드 입력 · AI 제안함")}
            </h2>
            <Button
              type="button"
              variant="quiet"
              size="xs"
              onClick={loadSampleFeed}
            >
              {tr("예시 채우기")}
            </Button>
          </header>

          <div className="ls-col-scroll">
            {/* Phase 2: Quick Real-Time Connectors Strip (Live Mic STT & YouTube Live Chat) */}
            <div className="ls-connectors-bar">
              <button
                type="button"
                className="ls-connector-pill"
                data-active={speech.listening ? "true" : "false"}
                aria-pressed={speech.listening}
                onClick={() => {
                  if (!speech.supported) {
                    setConnectorsDialogOpen(true);
                    return;
                  }
                  if (speech.listening) speech.stop();
                  else speech.start();
                }}
              >
                {speech.listening ? (
                  <MicOff size={12} aria-hidden="true" />
                ) : (
                  <Mic size={12} aria-hidden="true" />
                )}
                <span>
                  {speech.listening ? tr("마이크 청취 중") : tr("마이크 STT")}
                </span>
              </button>

              <button
                type="button"
                className="ls-connector-pill"
                data-active={youtube.status === "connected" ? "true" : "false"}
                aria-pressed={youtube.status === "connected"}
                onClick={() => setConnectorsDialogOpen(true)}
              >
                <MessageSquare size={12} aria-hidden="true" />
                <span>
                  {youtube.status === "connected"
                    ? tr("YouTube 수신 {{value0}}", {
                        value0: youtube.receivedCount,
                      })
                    : tr("YouTube 채팅")}
                </span>
              </button>
            </div>

            {(speech.listening ||
              speech.interimText ||
              speech.bufferLines.length > 0) && (
              <div className="ls-stt-live-strip" aria-live="polite">
                <div className="ls-stt-live-text">
                  <strong>{tr("실시간 발화 버퍼")}</strong>
                  <p>
                    {speech.bufferLines.join(" ") ||
                      speech.interimText ||
                      tr("마이크로 말씀하시면 실시간으로 문장을 수집합니다…")}
                  </p>
                  {speech.interimText && speech.bufferLines.length > 0 && (
                    <small>{speech.interimText}</small>
                  )}
                </div>
                <div className="ls-stt-live-actions">
                  <Button
                    type="button"
                    size="xs"
                    disabled={speech.bufferLines.length === 0}
                    onClick={speech.flushToProposals}
                  >
                    {tr("자막 제안화")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={
                      speech.bufferLines.length === 0 && !speech.interimText
                    }
                    onClick={speech.clearBuffer}
                  >
                    {tr("비우기")}
                  </Button>
                </div>
              </div>
            )}

            <form
              className="ls-feed-composer"
              onSubmit={(e) => {
                e.preventDefault();
                void submitFeed();
              }}
            >
              <fieldset
                className="ls-feed-tabs"
                aria-label={tr("피드 데이터 카테고리")}
              >
                {(
                  [
                    ["script", tr("대본·자료"), FileText],
                    ["qa", tr("시청자 Q&A"), MessageSquare],
                    ["live_note", tr("즉석 한 줄"), Zap],
                    ["data_feed", tr("데이터 피드"), Database],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <button
                    key={id}
                    type="button"
                    className="ls-feed-tab"
                    aria-pressed={category === id}
                    onClick={() => setCategory(id)}
                  >
                    <Icon size={12} aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                ))}
              </fieldset>

              {category === "qa" && (
                <Input
                  aria-label={tr("질문자 이름 (선택)")}
                  placeholder={tr(
                    "질문자 닉네임 (본문에 [이름]이 있으면 생략 가능)",
                  )}
                  value={authorInput}
                  maxLength={80}
                  onChange={(e) => setAuthorInput(e.target.value)}
                />
              )}

              {category === "data_feed" && (
                <Input
                  aria-label={tr("데이터 출처·제목 (선택)")}
                  placeholder={tr("예: 우주 망원경 비교, 실시간 주가 요약")}
                  value={sourceLabel}
                  maxLength={120}
                  onChange={(e) => setSourceLabel(e.target.value)}
                />
              )}

              <textarea
                className="ls-feed-textarea"
                aria-label={tr("피드 데이터 입력")}
                placeholder={feedPlaceholder}
                value={rawText}
                maxLength={30000}
                onChange={(e) => setRawText(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    category === "live_note" &&
                    e.key === "Enter" &&
                    !e.shiftKey
                  ) {
                    e.preventDefault();
                    void submitFeed();
                  }
                }}
              />

              <div className="ls-feed-actions">
                {category === "live_note" ? (
                  <label className="ls-checkbox-row">
                    <input
                      type="checkbox"
                      checked={instantTakeOnEnter}
                      onChange={(e) => setInstantTakeOnEnter(e.target.checked)}
                    />
                    <span>{tr("입력 즉시 ON AIR 송출")}</span>
                  </label>
                ) : (
                  <p className="ls-feed-hint">
                    {serverAiAvailable && category === "script"
                      ? tr("연결된 AI 모델로 자막 제안을 생성합니다.")
                      : tr(
                          "비정형 텍스트도 자동으로 자막 카드로 구조화합니다.",
                        )}
                  </p>
                )}
                <Button
                  type="submit"
                  size="sm"
                  disabled={!rawText.trim() || suggesting}
                >
                  {suggesting
                    ? tr("제안 생성 중…")
                    : category === "live_note"
                      ? instantTakeOnEnter
                        ? tr("즉시 송출 (TAKE)")
                        : tr("대기 큐에 바로 추가")
                      : tr("자막 제안 받기")}
                </Button>
              </div>
            </form>

            {notice && (
              <p className="ls-notice-bar" role="status">
                {notice}
              </p>
            )}

            <div className="ls-inbox-head">
              <h3>
                {tr("AI 제안함 (승인 대기)")}
                <span className="ls-count">{pendingProposals.length}</span>
              </h3>
              {pendingProposals.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={confirmAllPending}
                >
                  <CheckCheck size={13} aria-hidden="true" />
                  {tr("모두 승인")}
                </Button>
              )}
            </div>

            {pendingProposals.length > 0 ? (
              <ul className="ls-proposal-list">
                {pendingProposals.map((proposal) => {
                  const isEditing = editingProposalId === proposal.id;
                  return (
                    <li key={proposal.id} className="ls-proposal-card">
                      <div className="ls-proposal-meta">
                        <span className="ls-kind-tag">
                          {tr(proposalKindLabels[proposal.kind])}
                        </span>
                        <span className="ls-zone-tag">
                          {tr(zoneLabels[proposal.zone])}
                        </span>
                        {proposal.author && (
                          <span className="ls-zone-tag">{proposal.author}</span>
                        )}
                      </div>

                      {isEditing ? (
                        <div className="ls-proposal-edit">
                          <Input
                            aria-label={tr("제안 핵심 문구 수정")}
                            value={editDraft.headline}
                            maxLength={200}
                            onChange={(e) =>
                              setEditDraft((prev) => ({
                                ...prev,
                                headline: e.target.value,
                              }))
                            }
                          />
                          <Input
                            aria-label={tr("제안 보조 설명 수정")}
                            value={editDraft.subtext}
                            maxLength={500}
                            placeholder={tr("보조 설명 (선택)")}
                            onChange={(e) =>
                              setEditDraft((prev) => ({
                                ...prev,
                                subtext: e.target.value,
                              }))
                            }
                          />
                          <select
                            aria-label={tr("제안 배치 구역")}
                            value={editDraft.zone}
                            onChange={(e) =>
                              setEditDraft((prev) => ({
                                ...prev,
                                zone: e.target.value as LiveOverlayZone,
                              }))
                            }
                          >
                            <option value="lower">
                              {tr("하단 자막 영역")}
                            </option>
                            <option value="side">
                              {tr("사이드 카드 영역")}
                            </option>
                            <option value="top">{tr("상단 챕터 영역")}</option>
                          </select>
                          <div className="ls-proposal-actions">
                            <Button
                              type="button"
                              size="xs"
                              onClick={() => {
                                if (!editDraft.headline.trim()) return;
                                setProposals((prev) =>
                                  prev.map((p) =>
                                    p.id === proposal.id
                                      ? {
                                          ...p,
                                          headline: editDraft.headline.trim(),
                                          subtext: editDraft.subtext.trim(),
                                          zone: editDraft.zone,
                                        }
                                      : p,
                                  ),
                                );
                                setEditingProposalId(null);
                              }}
                            >
                              {tr("수정 반영")}
                            </Button>
                            <Button
                              type="button"
                              variant="quiet"
                              size="xs"
                              onClick={() => setEditingProposalId(null)}
                            >
                              {tr("취소")}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <strong className="ls-proposal-headline">
                            {proposal.headline}
                          </strong>
                          {proposal.subtext && (
                            <p className="ls-proposal-sub">
                              {proposal.subtext}
                            </p>
                          )}
                          {proposal.sourceQuote && (
                            <p className="ls-proposal-quote">
                              {proposal.sourceQuote}
                            </p>
                          )}
                          <div className="ls-proposal-actions">
                            <Button
                              type="button"
                              variant="quiet"
                              size="xs"
                              className="ls-confirm-btn"
                              onClick={() => confirmProposal(proposal, false)}
                            >
                              <Check size={13} aria-hidden="true" />
                              {tr("승인 (큐 추가)")}
                            </Button>
                            <Button
                              type="button"
                              variant="quiet"
                              size="xs"
                              aria-label={tr("제안 수정: {{value0}}", {
                                value0: proposal.headline,
                              })}
                              onClick={() => {
                                setEditingProposalId(proposal.id);
                                setEditDraft({
                                  headline: proposal.headline,
                                  subtext: proposal.subtext,
                                  zone: proposal.zone,
                                });
                              }}
                            >
                              <Pencil size={12} aria-hidden="true" />
                              {tr("수정")}
                            </Button>
                            <Button
                              type="button"
                              variant="quiet"
                              size="icon-xs"
                              className="ls-row-hover-action"
                              aria-label={tr("제안 거절: {{value0}}", {
                                value0: proposal.headline,
                              })}
                              onClick={() => dismissProposal(proposal.id)}
                            >
                              <X size={13} aria-hidden="true" />
                            </Button>
                          </div>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="ls-empty-box">
                {tr(
                  "위에서 대본·시청자 Q&A·데이터를 입력하면 AI 자막 제안이 여기에 쌓입니다. Confirm(승인)한 자막만 방송 대기열로 넘어갑니다.",
                )}
              </div>
            )}
          </div>
        </section>

        {/* Column 2: Camera-Aware Stage Monitor + Broadcast Transport + OBS Quick Bar */}
        <section
          className="ls-col ls-col-stage"
          aria-label={tr("카메라 구도 모니터 및 송출 제어")}
        >
          <header className="ls-col-head">
            <h2>
              <Tv size={15} aria-hidden="true" />
              {tr("라이브 모니터 · 송출")}
            </h2>
            <div className="ls-monitor-tabs">
              <Button
                type="button"
                variant={editLayout ? "default" : "quiet"}
                size="xs"
                aria-pressed={editLayout}
                onClick={() => {
                  const next = !editLayout;
                  setEditLayout(next);
                  if (next) setShowSafeZones(true);
                }}
              >
                <Move size={12} aria-hidden="true" />
                {editLayout ? tr("편집 완료") : tr("구역 편집")}
              </Button>
              <fieldset
                className="ui-segmented ls-monitor-switch"
                aria-label={tr("모니터 보기 전환")}
              >
                <button
                  type="button"
                  aria-pressed={monitorTab === "pgm"}
                  onClick={() => setMonitorTab("pgm")}
                >
                  {tr("ON AIR (PGM)")}
                </button>
                <button
                  type="button"
                  aria-pressed={monitorTab === "pvw"}
                  onClick={() => setMonitorTab("pvw")}
                >
                  {tr("대기 (PVW)")}
                </button>
              </fieldset>
            </div>
          </header>

          <div className="ls-stage-scroll">
            <LiveStudioMonitor
              cameraPreset={cameraPreset}
              customLayout={customLayout}
              editLayout={editLayout}
              onUpdateLayout={handleUpdateCustomLayout}
              cameraImageUrl={null}
              referenceMedia={referenceMedia.state}
              showSafeZones={showSafeZones}
              styleTheme={styleTheme}
              mode={monitorTab}
              card={displayedCards[0] ?? null}
              cards={displayedCards}
              onAir={onAirCards.length > 0}
              exiting={exiting}
            />

            {onAirCards.length > 0 && (
              <section
                className="ls-active-layers-bar"
                aria-label={tr("송출 중인 활성 레이어")}
              >
                {onAirCards.map((layerItem) => (
                  <div key={layerItem.zone} className="ls-active-layer-pill">
                    <span className="ls-layer-zone-tag">
                      {tr(zoneLabels[layerItem.zone])}
                    </span>
                    <span className="ls-layer-title">{layerItem.headline}</span>
                    <button
                      type="button"
                      className="ls-layer-out-btn"
                      aria-label={tr("{{value0}} 레이어 내리기", {
                        value0: tr(zoneLabels[layerItem.zone]),
                      })}
                      onClick={() => handleOutZone(layerItem.zone)}
                    >
                      OUT
                    </button>
                  </div>
                ))}
              </section>
            )}

            <fieldset
              className="ls-transport"
              aria-label={tr("방송 송출 제어")}
            >
              <Button
                type="button"
                className="ls-take-btn"
                disabled={!previewItem}
                onClick={handleTake}
              >
                <Play size={14} aria-hidden="true" />
                {tr("TAKE")}
              </Button>
              <Button
                type="button"
                variant="quiet"
                className="ui-tonal-action"
                disabled={queue.length === 0}
                onClick={handleNextTake}
              >
                <SkipForward size={14} aria-hidden="true" />
                {tr("다음 TAKE")}
              </Button>
              <Button
                type="button"
                variant="quiet"
                className="ui-tonal-action"
                disabled={!onAirItem}
                onClick={handleOut}
              >
                <Square size={13} aria-hidden="true" />
                {tr("OUT")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={!onAirItem}
                onClick={handleCut}
              >
                {tr("CUT")}
              </Button>
            </fieldset>

            <div className="ls-obs-bar">
              <div className="ls-obs-bar-copy">
                <strong>
                  <Tv size={14} aria-hidden="true" />
                  {tr("OBS 브라우저 소스 · 투명 오버레이")}
                </strong>
                <small>
                  {obsUrl
                    ? tr("연결 URL 준비됨 · 1920×1080 · {{value0}}", {
                        value0: activeCameraSpec.isCustom
                          ? activeCameraSpec.name
                          : tr(activeCameraSpec.name),
                      })
                    : tr(
                        "안전 영역: {{value0}} · OBS 연결 설정을 열어 주소를 복사하세요",
                        {
                          value0: activeCameraSpec.isCustom
                            ? activeCameraSpec.name
                            : tr(activeCameraSpec.name),
                        },
                      )}
                </small>
              </div>
              <div className="ls-obs-bar-actions">
                <Button
                  type="button"
                  variant="quiet"
                  className="ui-tonal-action"
                  size="sm"
                  onClick={() => setObsDialogOpen(true)}
                >
                  {obsUrl ? tr("OBS 주소 관리") : tr("OBS 주소 발급")}
                </Button>
                {onOpenPlayoutWorkspace && (
                  <Button
                    type="button"
                    variant="quiet"
                    size="sm"
                    onClick={onOpenPlayoutWorkspace}
                  >
                    <ExternalLink size={13} aria-hidden="true" />
                    {tr("Pro 송출대")}
                  </Button>
                )}
              </div>
            </div>

            {outputSyncError && (
              <p role="alert" className="ls-alert">
                {outputSyncError}
              </p>
            )}
          </div>
        </section>

        {/* Column 3: Confirmed Live Queue (Approved Items Only) */}
        <section
          className="ls-col ls-col-queue"
          aria-label={tr("승인된 송출 대기 큐")}
        >
          <header className="ls-col-head">
            <h2>
              <CheckCheck size={15} aria-hidden="true" />
              {tr("승인된 송출 큐")}
              <span className="ls-count">{queue.length}</span>
            </h2>
            {onExportCuesheet && queue.length > 0 && (
              <Button
                type="button"
                variant="quiet"
                size="xs"
                disabled={exportingCuesheet}
                onClick={() => void onExportCuesheet(queue)}
              >
                {exportingCuesheet ? tr("저장 중…") : tr("큐시트로 저장")}
              </Button>
            )}
          </header>

          <div className="ls-col-scroll">
            <label className="ls-auto-html-bar">
              <input
                type="checkbox"
                checked={autoHtmlOnConfirm}
                onChange={(e) => setAutoHtmlOnConfirm(e.target.checked)}
              />
              <Wand2 size={12} aria-hidden="true" />
              <span>{tr("승인 시 HTML 모션 자동 생성")}</span>
            </label>

            {queue.length > 0 ? (
              <ul className="ls-queue-list">
                {queue.map((item, index) => {
                  const isLiveItem = onAirLayers[item.zone]?.id === item.id;
                  const state = isLiveItem
                    ? "on-air"
                    : previewItem?.id === item.id
                      ? "preview"
                      : "queued";
                  return (
                    <li
                      key={item.id}
                      className="ls-queue-card"
                      data-state={state}
                    >
                      <button
                        type="button"
                        className="ls-queue-select"
                        onClick={() => {
                          setPreviewId(item.id);
                          setMonitorTab("pvw");
                        }}
                      >
                        <div className="ls-queue-top">
                          <span className="ls-queue-index">
                            #{index + 1} · {tr(proposalKindLabels[item.kind])}
                            {item.htmlGraphic && (
                              <span className="ls-html-tag">HTML</span>
                            )}
                          </span>
                          <span className="ls-state-pill" data-state={state}>
                            {state === "on-air"
                              ? tr("ON AIR")
                              : state === "preview"
                                ? tr("PVW 대기")
                                : item.airedCount > 0
                                  ? tr("송출 {{value0}}회", {
                                      value0: item.airedCount,
                                    })
                                  : tr("대기")}
                          </span>
                        </div>
                        <strong className="ls-proposal-headline">
                          {item.headline}
                        </strong>
                        {item.subtext && (
                          <p className="ls-proposal-sub">{item.subtext}</p>
                        )}
                      </button>

                      <div className="ls-queue-actions">
                        <Button
                          type="button"
                          size="xs"
                          variant={state === "preview" ? "default" : "quiet"}
                          className={
                            state === "preview" ? undefined : "ui-tonal-action"
                          }
                          onClick={() => takeItem(item.id)}
                        >
                          <Play size={11} aria-hidden="true" />
                          {state === "on-air" ? tr("재송출") : tr("TAKE")}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="quiet"
                          aria-pressed={Boolean(item.htmlGraphic)}
                          aria-label={tr("HTML 모션 설정: {{value0}}", {
                            value0: item.headline,
                          })}
                          onClick={() => setHtmlStudioItemId(item.id)}
                        >
                          <Wand2 size={11} aria-hidden="true" />
                          {item.htmlGraphic ? tr("HTML 편집") : tr("HTML 모션")}
                        </Button>
                        <Button
                          type="button"
                          variant="quiet"
                          size="icon-xs"
                          className="ls-row-hover-action"
                          disabled={index === 0}
                          aria-label={tr("큐 위로 이동")}
                          onClick={() => moveQueueItem(index, -1)}
                        >
                          <ArrowUp size={12} />
                        </Button>
                        <Button
                          type="button"
                          variant="quiet"
                          size="icon-xs"
                          className="ls-row-hover-action"
                          disabled={index === queue.length - 1}
                          aria-label={tr("큐 아래로 이동")}
                          onClick={() => moveQueueItem(index, 1)}
                        >
                          <ArrowDown size={12} />
                        </Button>
                        <Button
                          type="button"
                          variant="quiet"
                          size="icon-xs"
                          className="ls-row-hover-action"
                          aria-label={tr("큐 항목 삭제")}
                          onClick={() => removeQueueItem(item.id)}
                        >
                          <Trash2 size={12} />
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="ls-empty-box">
                {tr(
                  "아직 승인된 자막이 없습니다. 좌측 AI 제안함에서 승인(Confirm)하거나 ‘즉석 한 줄’로 바로 추가하세요.",
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      <CameraSetupDialog
        open={cameraDialogOpen}
        onOpenChange={setCameraDialogOpen}
        cameraPreset={cameraPreset}
        onCameraPresetChange={handleCameraPresetChange}
        hasCustomLayout={Boolean(customLayout)}
        editLayout={editLayout}
        onEditLayoutChange={setEditLayout}
        onAddSpeakerMask={handleAddSpeakerMask}
        onResetCustomLayout={handleResetCustomLayout}
        availableGrids={availableGrids}
        onImportGrid={onImportGrid ? handleImportGridSelection : undefined}
        importingGrid={importingGrid}
        styleTheme={styleTheme}
        onStyleThemeChange={handleStyleThemeChange}
        styleBrief={styleBrief}
        onStyleBriefChange={setStyleBrief}
        showSafeZones={showSafeZones}
        onShowSafeZonesChange={setShowSafeZones}
        cameraImageName={
          referenceMedia.state.kind !== "none"
            ? referenceMedia.state.label
            : null
        }
        referenceMedia={referenceMedia.state}
        onCameraImageSelect={(file) => {
          referenceMedia.selectImageFile(file);
        }}
        onVideoSelect={(file) => {
          referenceMedia.selectVideoFile(file);
        }}
        onStartLiveCamera={(deviceId) => referenceMedia.startCamera(deviceId)}
        onCameraImageClear={() => referenceMedia.clearBackdrop()}
        onSaveAsGrid={
          onSaveAsGrid
            ? () => onSaveAsGrid(cameraPreset, customLayout)
            : undefined
        }
        savingGrid={savingGrid}
      />

      <LiveConnectorsDialog
        open={connectorsDialogOpen}
        onOpenChange={setConnectorsDialogOpen}
        youtube={youtube}
        speech={speech}
      />

      <ObsConnectDialog
        open={obsDialogOpen}
        onOpenChange={setObsDialogOpen}
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelectProject={(id) => onSelectProject?.(id)}
        obsUrl={obsUrl}
        issuingUrl={issuingObsUrl}
        urlError={obsUrlError}
        onIssueObsUrl={() => onIssueObsUrl?.()}
        onOpenOutputWindow={
          obsUrl
            ? () => {
                const win = window.open(
                  obsUrl,
                  "_blank",
                  "noopener,noreferrer",
                );
                if (win) win.opener = null;
              }
            : undefined
        }
        isReference={isReference}
      />

      <McpPromptDialog
        open={mcpDialogOpen}
        onOpenChange={setMcpDialogOpen}
        promptText={mcpPromptText}
        onImportProposals={handleImportExternalProposals}
      />

      <LiveHtmlStudioDialog
        open={Boolean(htmlStudioItemId)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setHtmlStudioItemId(null);
        }}
        item={queue.find((entry) => entry.id === htmlStudioItemId) ?? null}
        cameraPreset={cameraPreset}
        customLayout={customLayout}
        styleTheme={styleTheme}
        styleBrief={styleBrief}
        serverHtmlAiAvailable={serverHtmlAiAvailable}
        onServerGenerateHtml={onServerGenerateHtml}
        onSaveToLibrary={onSaveHtmlToLibrary}
        onApply={handleApplyHtmlGraphic}
        onClearHtml={handleClearHtmlGraphic}
      />
    </div>
  );
}
