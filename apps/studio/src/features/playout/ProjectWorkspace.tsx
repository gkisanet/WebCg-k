import { useBlocker, useLocation } from "@tanstack/react-router";
import {
  canonicalJson,
  type GraphicPublication,
  type HtmlGraphicPublication,
  htmlPublicationSchema,
  type ImageSource,
  isCuesheetHtml,
  minimumPlayoutWidth,
  type PlayoutEdit,
  type PlayoutProject,
  type PlayoutSourceApplyRequest,
  type PlayoutUrgentPlacement,
  parseGraphicPublication,
  playoutLayoutSection,
  playoutStepCells,
  playoutUsageReference,
  previewPlayoutBlocks,
  readPlayoutSourceOrigin,
  timelinePlayoutSequence,
} from "@webcg/contracts";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Flag,
  ListVideo,
  Maximize2,
  Pencil,
  Plus,
  X,
} from "lucide-react";
import {
  type ReactNode,
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { DetailHint } from "../../components/DetailPanel";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { TabsList, TabsTrigger } from "../../components/ui/tabs";
import { CuesheetImageField } from "../../connected/cuesheet/CuesheetImageField";
import { useDashboardOrigin } from "../../connected/dashboard/DashboardReturn";
import { connectedSearchParams } from "../../connected/shell/route-search";
import { useWorkPreference } from "../../connected/shell/use-work-preference";
import { tr, useLocale } from "../../i18n";
import { type GraphicApi, messageFor, RequestError } from "../../services/api";
import { WorkHeader } from "../../shell/WorkHeader";
import { WhiteboardPlayoutPanel } from "../whiteboards/WhiteboardPlayoutPanel";
import { broadcastBlockLabel } from "./aired-blocks";
import { BlockTransitionMenu } from "./BlockTransitionMenu";
import { CueUrgentAdd } from "./CueUrgentAdd";
import {
  ExecutionControls,
  hasConfirmedExecutionOutput,
  positionOutputReason,
} from "./ExecutionControls";
import { HintButton } from "./HintButton";
import { type HtmlProjectDraft, HtmlProjectFields } from "./HtmlProjectFields";
import { htmlWorkingUsage } from "./html-workflow";
import type { PanelId } from "./layout";
import {
  type MarkerDraft,
  MarkerPanel,
  markerDraftAccepted,
} from "./MarkerPanel";
import {
  MonitorBackdropProvider,
  MonitorTools,
  useMonitorAppearance,
} from "./MonitorTools";
import {
  type MotionStepDraft,
  NativeMotionProjectStep,
} from "./NativeMotionProjectStep";
import { PgmPanel } from "./PgmPanel";
import {
  PlayoutActivityDialog,
  PlayoutActivityList,
  usePlayoutActivity,
} from "./PlayoutActivity";
import { PlayoutAlertBand } from "./PlayoutAlertBand";
import { PlayoutPreview } from "./PlayoutPreview";
import {
  SourceReviewPanel,
  type SourceReviewSelectionDraft,
} from "./SourceReviewPanel";
import { Timeline } from "./Timeline";
import { TimePlanControls, type TimePlanDraft } from "./TimePlanControls";
import { TransitionPreview } from "./TransitionPreview";
import {
  adjacentTimelineStop,
  nearestTimelineStop,
  previewTimelinePosition,
  timelineStops,
} from "./timeline-position";
import { UrgentGraphicDialog } from "./UrgentGraphicDialog";
import { useAiredBlocks } from "./useAiredBlocks";
import { usePlayoutCommand } from "./usePlayoutCommand";
import { usePlayoutExecution } from "./usePlayoutExecution";
import { usePlayoutHtmlCardStates } from "./usePlayoutHtmlCardStates";
import { useSourceReview } from "./useSourceReview";
import { useTimelineHistory } from "./useTimelineHistory";
import { HtmlCardWorkspace } from "./workspace/HtmlCardWorkspace";
import { PanelWorkspace } from "./workspace/PanelWorkspace";
import { ProductWorkspaceMenu } from "./workspace/ProductWorkspaceSettings";
import type { ProductLayout } from "./workspace/product-layout";
import { openWorkspacePanel } from "./workspace/workspace-layout";
import "./workspace/product-workspace.css";
import { WaitingPlacement } from "./WaitingPlacement";

type TextDraft = { value: string; revision: number; original: string };
type ImageDraft = {
  value?: ImageSource;
  original?: ImageSource;
  revision: number;
};
type PlacementDraft = {
  startGu: number;
  widthGu: number;
  trackId: string;
  revision: number;
};
type RecordResult = {
  project: PlayoutProject;
  currentSourceRevision: number | null;
  conversionRequired?: boolean;
};
export function ProjectWorkspace({ api, id }: { api: GraphicApi; id: string }) {
  useLocale();
  return (
    <ProjectWorkspaceSession
      key={JSON.stringify([api.owner, api.workspace, id])}
      api={api}
      id={id}
    />
  );
}
function ProjectWorkspaceSession({ api, id }: { api: GraphicApi; id: string }) {
  useLocale();
  const fromDashboard = useDashboardOrigin();
  const sourceEntry =
    connectedSearchParams(useLocation({ select: (l) => l.searchStr })).get(
      "source",
    ) === "review";
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const [record, setRecord] = useState<RecordResult | null>(null),
    [error, setError] = useState("");
  const [attempt, retry] = useState(0),
    [refreshing, setRefreshing] = useState(true);
  const [blockedTakeReason, setBlockedTakeReason] = useState("");
  const [sequenceId, setSequenceId] = useState<string | null>(null),
    [selected, setSelected] = useState<string | null>(null),
    [preview, setPreview] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{
    sequenceId: string;
    gu: number;
  } | null>(null);
  const [cardPreview, setCardPreview] = useState<{
    sequenceId: string;
    blockId: string;
  } | null>(null);
  const previewStopKey = `webcg:playout:preview-stopped:${JSON.stringify([api.owner, api.workspace, id])}`;
  const [previewStopped, setPreviewStopped] = useState(() => {
    try {
      return localStorage.getItem(previewStopKey) === "true";
    } catch {
      return false;
    }
  });
  const [cardPreviewReady, setCardPreviewReady] = useState<{
    id: string | null;
    ready: boolean;
  }>({ id: null, ready: false });
  useEffect(() => {
    try {
      localStorage.setItem(previewStopKey, String(previewStopped));
    } catch {
      /* The current window still keeps its preview state. */
    }
  }, [previewStopKey, previewStopped]);
  const [textDrafts, setTextDrafts] = useState<Record<string, TextDraft>>({}),
    [placements, setPlacements] = useState<Record<string, PlacementDraft>>({});
  const [imageDrafts, setImageDrafts] = useState<Record<string, ImageDraft>>(
    {},
  );
  const [motionStepDrafts, setMotionStepDrafts] = useState<
    Record<string, MotionStepDraft>
  >({});
  const [htmlDrafts, setHtmlDrafts] = useState<
    Record<string, HtmlProjectDraft>
  >({});
  const [transitionTest, setTransitionTest] = useState<string | null>(null);
  const [htmlPublications, setHtmlPublications] = useState(
    new Map<string, HtmlGraphicPublication>(),
  );
  const [markerDrafts, setMarkerDrafts] = useState<Record<string, MarkerDraft>>(
    {},
  );
  const [markerWrite, setMarkerWrite] = useState<{
    sequenceId: string;
    kind: string;
    markerId?: string;
    revision: number;
  } | null>(null);
  const [urgentOpen, setUrgentOpen] = useState(false);
  const [urgentFormat, setUrgentFormat] = useState<"scene" | "html">("scene");
  const [waitingPlacements, setWaitingPlacements] = useState<
    Record<string, PlayoutUrgentPlacement>
  >({});
  const [publications, setPublications] = useState(
    new Map<string, GraphicPublication>(),
  );
  const [publicationErrors, setPublicationErrors] = useState(
    new Map<string, string>(),
  );
  const [htmlPublicationErrors, setHtmlPublicationErrors] = useState(
    new Map<string, string>(),
  );
  const pubError = [
    ...new Set([
      ...publicationErrors.values(),
      ...htmlPublicationErrors.values(),
    ]),
  ].join(" · ");
  const [activityOpen, setActivityOpen] = useState(false);
  const [sourceSelection, setSourceSelection] =
    useState<SourceReviewSelectionDraft | null>(null);
  useEffect(() => {
    void api;
    void id;
    setPublications(new Map());
    setHtmlPublications(new Map());
    setPublicationErrors(new Map());
    setHtmlPublicationErrors(new Map());
    setSourceSelection(null);
    setMarkerDrafts({});
    setMarkerWrite(null);
    setTextDrafts({});
    setHtmlDrafts({});
    setMotionStepDrafts({});
    setImageDrafts({});
    setPlacements({});
    setWaitingPlacements({});
    setUrgentOpen(false);
    setTimePlanDrafts({});
    setTimePlanOpen(false);
  }, [api, id]);
  const workspacePreferences = useWorkPreference("playout", { scope: api });
  const { current: layout, saved } = workspacePreferences.value;
  const setPreference = workspacePreferences.set;
  const setLayout = useCallback(
    (next: ProductLayout | ((old: ProductLayout) => ProductLayout)) => {
      setPreference((old) => ({
        ...old,
        current: typeof next === "function" ? next(old.current) : next,
      }));
    },
    [setPreference],
  );
  const setSaved = useCallback(
    (next: typeof saved | ((old: typeof saved) => typeof saved)) => {
      setPreference((old) => ({
        ...old,
        saved: typeof next === "function" ? next(old.saved) : next,
      }));
    },
    [setPreference],
  );
  const layoutNotice = workspacePreferences.unavailable
    ? "배치 설정은 현재 화면에서만 유지됩니다."
    : "";
  useEffect(() => {
    if (sourceEntry)
      setLayout((old) => ({ ...old, ...openWorkspacePanel(old, "changes") }));
  }, [sourceEntry, setLayout]);
  const [copyName, setCopyName] = useState("");
  const [copyOpen, setCopyOpen] = useState(false);
  const [copySourceId, setCopySourceId] = useState<string | null>(null);
  const [renameOpen, setRenameOpen] = useState(false),
    [renameName, setRenameName] = useState("");
  const pvwAppearance = useMonitorAppearance();
  const [expandedPvw, setExpandedPvw] = useState(false);
  const [timePlanOpen, setTimePlanOpen] = useState(false),
    [timePlanDrafts, setTimePlanDrafts] = useState<
      Record<string, TimePlanDraft>
    >({});
  const path = `/playout-projects/${encodeURIComponent(id)}`;
  const command = usePlayoutCommand(api, (project, body, key) => {
    if ("expectedCuesheetRevision" in (body as object))
      setSourceSelection(null);
    if ("reviewToken" in (body as object) && "placement" in (body as object)) {
      const request = body as { sequenceId: string; waitingId?: string };
      const before = record?.project.sequences.find(
        (s) => s.id === request.sequenceId,
      );
      const after = project.sequences.find((s) => s.id === request.sequenceId);
      const known = new Set(
        [...(before?.blocks ?? []), ...(before?.waiting ?? [])].map(
          (entry) => entry.id,
        ),
      );
      const entry = [...(after?.blocks ?? []), ...(after?.waiting ?? [])].find(
        (entry) => entry.id === request.waitingId || !known.has(entry.id),
      );
      setUrgentOpen(false);
      if (request.waitingId)
        setWaitingPlacements((old) => {
          const next = { ...old };
          delete next[request.waitingId as string];
          return next;
        });
      setSequenceId(request.sequenceId);
      if (
        entry &&
        (body as { placement: PlayoutUrgentPlacement }).placement
          .schedulingMode !== "manual"
      ) {
        setSelected(entry.id);
        showPanel("inspector");
      }
    }
    setRecord((r) => ({
      project,
      currentSourceRevision:
        "expectedCuesheetRevision" in (body as object)
          ? (body as PlayoutSourceApplyRequest).expectedCuesheetRevision
          : (r?.currentSourceRevision ?? project.source.revision),
    }));
    const edit = (body as PlayoutEdit).edit;
    if (!edit) return;
    editHistory.accept(record?.project, project, edit, key);
    if (
      ["blocks.duplicate", "blocks.delete", "blocks.revert"].includes(edit.kind)
    ) {
      const previous = record?.project.sequences.find(
        (item) => item.id === edit.sequenceId,
      );
      const current = project.sequences.find(
        (item) => item.id === edit.sequenceId,
      );
      const added = current?.blocks.find(
        (block) => !previous?.blocks.some((old) => old.id === block.id),
      );
      if (added) {
        setSelected(added.id);
        setPreview(null);
      } else if (
        selected &&
        !current?.blocks.some((block) => block.id === selected)
      ) {
        setSelected(null);
        setPreview(null);
      }
    }
    if (edit.kind === "sequence.time-plan")
      setTimePlanDrafts((items) => {
        const next = { ...items };
        delete next[edit.sequenceId];
        return next;
      });
    if (edit.kind === "sequence.rename") setRenameOpen(false);
    if (edit.kind === "sequence.duplicate") {
      setSequenceId(project.sequences.at(-1)?.id ?? null);
      setSelected(null);
      setPreview(null);
      setCopyOpen(false);
      setCopyName("");
      setCopySourceId(null);
    } else if (
      edit.kind === "block.motion-step" ||
      edit.kind === "waiting.motion-step"
    ) {
      setMotionStepDrafts((old) => {
        const next = { ...old };
        delete next[
          edit.kind === "block.motion-step" ? edit.blockId : edit.waitingId
        ];
        return next;
      });
    } else if (edit.kind === "block.html" || edit.kind === "waiting.html") {
      setHtmlDrafts((old) => {
        const next = { ...old };
        delete next[edit.kind === "block.html" ? edit.blockId : edit.waitingId];
        return next;
      });
    } else if (edit.kind === "block.text" || edit.kind === "waiting.text")
      setTextDrafts((old) => {
        const next = { ...old };
        delete next[
          `${edit.kind === "waiting.text" ? edit.waitingId : edit.blockId}:${edit.fieldId}`
        ];
        return next;
      });
    else if (edit.kind === "block.input" || edit.kind === "waiting.input")
      setImageDrafts((old) => {
        const next = { ...old };
        delete next[
          `${edit.kind === "waiting.input" ? edit.waitingId : edit.blockId}:${edit.fieldId}`
        ];
        return next;
      });
    else if (edit.kind === "block.place")
      setPlacements((old) => {
        const next = { ...old };
        delete next[edit.blockId];
        return next;
      });
  });
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setRefreshing(true);
    setError("");
    void api
      .request<RecordResult>(path, { signal: abort.signal })
      .then((r) => {
        if (!abort.signal.aborted) setRecord(r);
      })
      .catch((e) => {
        if (!abort.signal.aborted) {
          setError(messageFor(e));
          if (e instanceof RequestError && e.status === 403) {
            setRecord(null);
            void api.session.refreshAccess().catch(() => {});
          }
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setRefreshing(false);
      });
    return () => abort.abort();
  }, [api, path, attempt]);
  const project = record?.project;
  useEffect(() => {
    if (!markerWrite || !project || project.revision <= markerWrite.revision)
      return;
    const seq = project.sequences.find((s) => s.id === markerWrite.sequenceId),
      draft = markerDrafts[markerWrite.sequenceId];
    if (
      seq &&
      draft &&
      (markerWrite.kind === "marker.delete"
        ? !seq.markers?.some((m) => m.id === markerWrite.markerId)
        : markerDraftAccepted(draft, seq))
    ) {
      setMarkerDrafts((old) => {
        const next = { ...old };
        delete next[markerWrite.sequenceId];
        return next;
      });
    }
    setMarkerWrite(null);
  }, [project, markerWrite, markerDrafts]);

  const execution = usePlayoutExecution(api, project ?? null);
  const htmlCardStates = usePlayoutHtmlCardStates(api, project?.id);
  const lastPreviewCut = useRef("");
  const lastForcedStop = useRef("");
  useEffect(() => {
    const forcedKey = execution.session?.forcedStop
      ? `${execution.session.identity.sessionId}:${execution.session.forcedStop.atMs}`
      : "";
    const forced = !!forcedKey && forcedKey !== lastForcedStop.current;
    if (forced) lastForcedStop.current = forcedKey;
    const command = execution.command;
    const cut =
      command?.action.kind === "cut" &&
      command.status !== "failed" &&
      command.id !== lastPreviewCut.current;
    if (cut || forced) {
      if (cut && command) lastPreviewCut.current = command.id;
      setPreviewStopped(true);
      setCardPreview(null);
      setPreview(null);
    }
  }, [execution.command, execution.session]);
  const aired = useAiredBlocks(api, execution.session);
  const observedBlockIds =
    (execution.session?.forcedStop
      ? []
      : execution.session?.observed.snapshot.layers.map(
          (layer) => layer.blockId,
        )) ?? [];
  const confirmedOutput = hasConfirmedExecutionOutput(
    execution.session,
    execution.serverNow(),
  );
  const activeBlockIds = confirmedOutput ? observedBlockIds : [];
  const completedBlockIds = [...aired.ids].filter(
    (id) => !observedBlockIds.includes(id),
  );
  const editHistory = useTimelineHistory(project, (edit) => {
    if (
      api.allowed("playout.edit") &&
      !command.busy &&
      !command.pending &&
      !refreshing &&
      !error &&
      !record?.conversionRequired
    )
      command.run(`${path}/commands`, "playout.edit", {
        expectedRevision: project?.revision,
        edit,
      });
  });
  useEffect(() => {
    if (!execution.resetCount) return;
    setPreviewStopped(true);
    setCursor(null);
    setPreview(null);
    setSelected(null);
    setCardPreview(null);
  }, [execution.resetCount]);
  const executionReviewKey = JSON.stringify(
    execution.session
      ? {
          identity: execution.session.identity,
          sequence: execution.session.sequence,
          desiredHash: execution.session.desired.hash,
          observedHash: execution.session.observed.hash,
          observedSequence: execution.session.observed.sequence,
          observedBoot: execution.session.observed.bootId,
          armed: execution.session.armedSequence,
          pending: execution.commandPending,
          reconciliation: execution.session.reconciliationRequired,
          renderer: execution.session.renderer
            ? {
                bootId: execution.session.renderer.bootId,
                generation: execution.session.renderer.generation,
                restored: execution.session.renderer.restored,
              }
            : null,
        }
      : null,
  );
  const sequence =
    project?.sequences.find((s) => s.id === sequenceId) ??
    project?.sequences[0];
  const sourceWatch = useSourceReview(
    api,
    project ?? null,
    sequence?.id ?? null,
    `${attempt}:${executionReviewKey}`,
    command.busy ||
      !!command.pending ||
      refreshing ||
      !!error ||
      !!record?.conversionRequired,
  );
  const sourceReview = sourceWatch.current.response;
  const copySequence = project?.sequences.find((s) => s.id === copySourceId);
  const selectedBlock = sequence?.blocks.find((b) => b.id === selected) ?? null;
  const selectedWaiting =
    sequence?.waiting?.find((entry) => entry.id === selected) ?? null;
  const selectedEntry = selectedBlock ?? selectedWaiting;
  const focusedPreview = sequence?.blocks.find((block) => block.id === preview);
  const navigationStops = useMemo(
    () => (sequence ? timelineStops(sequence) : [0]),
    [sequence],
  );
  const playheadGu = sequence
    ? nearestTimelineStop(
        sequence,
        focusedPreview?.startGu ??
          (cursor?.sequenceId === sequence.id ? cursor.gu : 0),
        navigationStops,
      )
    : 0;
  const playheadRef = useRef(playheadGu);
  playheadRef.current = playheadGu;
  // Keep the cursor responsive while the heavier preview catches up. TAKE
  // always captures the immediate cursor, never the deferred preview position.
  const previewGu = useDeferredValue(playheadGu);
  const previewBlocks = useMemo(() => {
    if (previewStopped) return [];
    const cardSequence =
      cardPreview &&
      project?.sequences.find((item) => item.id === cardPreview.sequenceId);
    const timeline = sequence
      ? previewTimelinePosition(sequence, previewGu)
      : [];
    const cards =
      cardSequence && cardPreview
        ? previewPlayoutBlocks(cardSequence, cardPreview.blockId)
        : [];
    return [
      ...timeline.filter(
        (block) => !cards.some((card) => card.id === block.id),
      ),
      ...cards,
    ].map((block) =>
      isCuesheetHtml(block.usage)
        ? {
            ...block,
            usage: htmlWorkingUsage(
              block,
              execution.session?.observed.snapshot.layers.find(
                (layer) => layer.blockId === block.id,
              ),
              htmlDrafts[block.id],
              htmlCardStates.states[block.id]?.state,
              htmlPublications.get(
                `${block.usage.ref.id}@${block.usage.ref.revision}`,
              ),
            ),
          }
        : block,
    );
  }, [
    sequence,
    previewGu,
    cardPreview,
    project,
    previewStopped,
    execution.session,
    htmlDrafts,
    htmlCardStates.states,
    htmlPublications,
  ]);
  const standbyPreviewBlocks = useMemo(() => {
    if (!sequence) return [];
    const next = navigationStops.find((gu) => gu > previewGu) ?? Infinity;
    return Number.isFinite(next) ? previewTimelinePosition(sequence, next) : [];
  }, [sequence, previewGu, navigationStops]);
  const previewReadyId = cardPreview?.blockId ?? null;
  const receivePreviewReady = useCallback(
    (ready: boolean) =>
      setCardPreviewReady((old) =>
        old.id === previewReadyId && old.ready === ready
          ? old
          : { id: previewReadyId, ready },
      ),
    [previewReadyId],
  );
  const previewBlock = (id: string) => {
    setPreviewStopped(false);
    const block = sequence?.blocks.find((item) => item.id === id);
    if (!block || !sequence) return;
    playheadRef.current = block.startGu;
    setSelected(id);
    setPreview(id);
    setCursor({ sequenceId: sequence.id, gu: block.startGu });
  };
  const seekPreview = useCallback(
    (gu: number, deferSelection = false) => {
      setPreviewStopped(false);
      if (!sequence) return;
      const nextGu = nearestTimelineStop(sequence, gu, navigationStops);
      playheadRef.current = nextGu;
      const blocks = previewTimelinePosition(sequence, nextGu);
      setCursor({ sequenceId: sequence.id, gu: nextGu });
      setPreview(null);
      const select = () => setSelected(blocks.at(-1)?.id ?? null);
      if (deferSelection) startTransition(select);
      else select();
    },
    [sequence, navigationStops],
  );
  useEffect(() => {
    if (!project || !sequence || !api.allowed()) return;
    const movePlayhead = (event: KeyboardEvent) => {
      if (
        layout.panels.timeline === "hidden" ||
        !["ArrowLeft", "ArrowRight"].includes(event.key) ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.isComposing ||
        event.defaultPrevented ||
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
        ) ||
        document.querySelector('.playout-timeline[data-editing="true"]') ||
        (event.target instanceof Element &&
          event.target.closest(
            'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="tab"],[role="radio"],[role="radiogroup"],[role="slider"],[data-panel-body]:not([data-panel-body="timeline"]),.playout-resize,.playout-resize-handle,.playout-step-divider',
          ))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      seekPreview(
        adjacentTimelineStop(
          sequence,
          playheadRef.current,
          event.key === "ArrowLeft" ? -1 : 1,
          event.shiftKey ? 5 : 1,
          navigationStops,
        ),
        true,
      );
      document
        .querySelector<HTMLButtonElement>(".playout-playhead-handle")
        ?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", movePlayhead, true);
    return () => window.removeEventListener("keydown", movePlayhead, true);
  }, [
    project,
    sequence,
    api,
    layout.panels.timeline,
    navigationStops,
    seekPreview,
  ]);
  const refs = JSON.stringify([
    ...new Map(
      (
        project?.sequences.flatMap((s) => [
          ...s.blocks,
          ...(s.waiting ?? []),
        ]) ?? []
      )
        .filter((b) => !isCuesheetHtml(b.usage))
        .map((b) => {
          const r = playoutUsageReference(b.usage);
          return [`${r.id}@${r.revision}`, r] as const;
        }),
    ).entries(),
  ]);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    const entries = JSON.parse(refs) as Array<
      [string, { id: string; revision: number }]
    >;
    const keys = new Set(entries.map(([key]) => key));
    setPublicationErrors(new Map());
    // Keep matching immutable revisions during refresh, but discard removed refs.
    setPublications(
      (current) => new Map([...current].filter(([key]) => keys.has(key))),
    );
    for (const [key, ref] of entries) {
      void (async () => {
        const value = parseGraphicPublication(
          await api.request<GraphicPublication>(
            `/publications/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
            { signal: abort.signal },
          ),
        );
        if (
          value.workspaceId !== api.workspace ||
          value.definition.id !== ref.id ||
          value.definition.revision !== ref.revision
        )
          throw new Error("invalid_response");
        // An unrelated slow/failed publication must not hold the selected PVW.
        if (!abort.signal.aborted && api.allowed())
          setPublications((current) =>
            abort.signal.aborted ? current : new Map(current).set(key, value),
          );
      })().catch((e) => {
        if (!abort.signal.aborted) {
          setPublications((current) => {
            if (abort.signal.aborted || !current.has(key)) return current;
            const next = new Map(current);
            next.delete(key);
            return next;
          });
          setPublicationErrors((current) =>
            abort.signal.aborted
              ? current
              : new Map(current).set(key, messageFor(e)),
          );
        }
      });
    }
    return () => abort.abort();
  }, [api, refs, attempt]);
  const htmlRefs = JSON.stringify([
    ...new Map(
      (
        project?.sequences.flatMap((s) => [
          ...s.blocks,
          ...(s.waiting ?? []),
        ]) ?? []
      )
        .filter((b) => isCuesheetHtml(b.usage))
        .map((b) => {
          const ref = playoutUsageReference(b.usage);
          return [`${ref.id}@${ref.revision}`, ref] as const;
        }),
    ).entries(),
  ]);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    const entries = JSON.parse(htmlRefs) as Array<
      [string, { id: string; revision: number }]
    >;
    const keys = new Set(entries.map(([key]) => key));
    setHtmlPublicationErrors(new Map());
    setHtmlPublications(
      (current) => new Map([...current].filter(([key]) => keys.has(key))),
    );
    for (const [key, ref] of entries) {
      void (async () => {
        const pub = htmlPublicationSchema.parse(
          await api.request(
            `/html-publications/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
            { signal: abort.signal },
          ),
        );
        if (
          pub.workspaceId !== api.workspace ||
          pub.id !== ref.id ||
          pub.revision !== ref.revision
        )
          throw new Error("invalid_response");
        if (!abort.signal.aborted && api.allowed())
          setHtmlPublications((current) =>
            abort.signal.aborted ? current : new Map(current).set(key, pub),
          );
      })().catch((e) => {
        if (!abort.signal.aborted) {
          setHtmlPublications((current) => {
            if (abort.signal.aborted || !current.has(key)) return current;
            const next = new Map(current);
            next.delete(key);
            return next;
          });
          setHtmlPublicationErrors((current) =>
            abort.signal.aborted
              ? current
              : new Map(current).set(key, messageFor(e)),
          );
        }
      });
    }
    return () => abort.abort();
  }, [api, htmlRefs, attempt]);
  const activity = usePlayoutActivity(
    api,
    id,
    JSON.stringify([
      project?.revision,
      execution.session?.identity.sessionId,
      execution.command?.id,
      execution.command?.status,
      execution.session?.progress,
    ]),
    activityOpen ||
      (layout.panels.history !== "hidden" &&
        layout.active[layout.panels.history] === "history"),
  );
  const activityFieldLabels = useMemo(
    () =>
      new Map([
        ...[...htmlPublications.values()].flatMap((publication) =>
          publication.document.fields.map(
            (field) => [field.id, field.label] as const,
          ),
        ),
        ...[...publications.values()].flatMap((publication) =>
          publication.definition.base.fields.map(
            (field) => [field.id, field.label] as const,
          ),
        ),
      ]),
    [htmlPublications, publications],
  );
  const hasBlockingDraft =
    Object.keys(timePlanDrafts).length > 0 ||
    Object.keys(markerDrafts).length > 0 ||
    Object.keys(motionStepDrafts).length > 0 ||
    Object.keys(textDrafts).length > 0 ||
    Object.keys(imageDrafts).length > 0 ||
    Object.keys(placements).length > 0 ||
    Object.keys(waitingPlacements).length > 0 ||
    !!command.pending;
  const hasDraft = hasBlockingDraft || Object.keys(htmlDrafts).length > 0;
  useEffect(() => {
    if (!execution.busy && !execution.commandPending)
      setBlockedTakeReason((reason) =>
        reason === "현재 요청의 완료를 기다리세요." ? "" : reason,
      );
  }, [execution.busy, execution.commandPending]);
  useEffect(() => {
    if (project?.id && sequence?.id) setBlockedTakeReason("");
  }, [project?.id, sequence?.id]);
  const hasUnresolvedChanges =
    hasDraft ||
    execution.busy ||
    execution.uncertain ||
    Object.keys(markerDrafts).length > 0 ||
    (!!sourceSelection &&
      [...sourceSelection.choices.values()].some((choice) => choice.checked));
  const warmPositionRef = useRef(execution.warmPosition);
  warmPositionRef.current = execution.warmPosition;
  const warmSelection =
    sequence &&
    project &&
    execution.session &&
    execution.role === "main" &&
    !hasBlockingDraft &&
    !command.busy &&
    !refreshing &&
    !error &&
    !record?.conversionRequired &&
    !execution.uncertain &&
    !execution.autoRunning &&
    (!execution.commandPending || execution.preparingLocalTake) &&
    !execution.session.reconciliationRequired
      ? JSON.stringify({
          sequenceId: sequence.id,
          positionGu: playheadGu,
          basis: [
            project.id,
            project.revision,
            execution.session.identity.sessionId,
            execution.session.lease.epoch,
            execution.preparationSequence,
            execution.session.progress,
            execution.session.observed.hash,
            execution.session.renderer?.bootId,
            execution.session.renderer?.generation,
            execution.session.renderer?.restored,
          ],
        })
      : null;
  useEffect(() => {
    warmPositionRef.current(null);
    if (!warmSelection) return;
    const position = JSON.parse(warmSelection) as {
      sequenceId: string;
      positionGu: number;
    };
    // Coalesce rapid playhead scrubbing. TAKE acquires immediately if this timer
    // has not fired yet, or shares the exact in-flight preparation if it has.
    const timer = setTimeout(() => warmPositionRef.current(position), 75);
    return () => clearTimeout(timer);
  }, [warmSelection]);
  const dirtyItems = [
    ...Object.keys(motionStepDrafts).map((key) => ({
      key: `motion-step:${key}`,
      get label() {
        return tr("모션 시작 단계");
      },
      panel: "inspector" as const,
    })),
    ...Object.keys(textDrafts).map((key) => ({
      key: `text:${key}`,
      label: `문구 · ${project?.sequences.flatMap((s) => [...s.blocks, ...(s.waiting ?? [])]).find((b) => key.startsWith(`${b.id}:`))?.usage.title ?? "그래픽"}`,
      panel: "inspector" as const,
    })),
    ...Object.keys(imageDrafts).map((key) => ({
      key: `image:${key}`,
      get label() {
        return tr("이미지 입력");
      },
      panel: "inspector" as const,
    })),
    ...Object.keys(htmlDrafts).map((key) => ({
      key: `html:${key}`,
      label: `HTML 입력 · ${project?.sequences.flatMap((s) => [...s.blocks, ...(s.waiting ?? [])]).find((b) => b.id === key)?.usage.title ?? "그래픽"}`,
      panel: "inspector" as const,
    })),
    ...Object.keys(placements).map((key) => ({
      key: `placement:${key}`,
      get label() {
        return tr("블록 배치");
      },
      panel: "inspector" as const,
    })),
    ...Object.keys(waitingPlacements).map((key) => ({
      key: `waiting:${key}`,
      get label() {
        return tr("대기 그래픽 배치");
      },
      panel: "inspector" as const,
    })),
    ...Object.keys(markerDrafts).map((id) => ({
      key: `marker:${id}`,
      label: `마커·구간 · ${project?.sequences.find((s) => s.id === id)?.title ?? "시퀀스"}`,
      panel: "markers" as const,
    })),
  ];
  useBlocker({
    shouldBlockFn: () =>
      hasUnresolvedChanges &&
      !window.confirm(
        "저장하지 않은 변경이나 확인 중인 요청이 있습니다. 화면을 떠나시겠습니까?",
      ),
    enableBeforeUnload: false,
  });
  useEffect(() => {
    if (!hasUnresolvedChanges) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnresolvedChanges]);
  if (!project || !sequence || !api.allowed())
    return (
      <section className="page playout-page">
        <h1>{tr("송출 프로젝트")}</h1>
        <p role={error ? "alert" : "status"}>
          {error ||
            (!api.allowed()
              ? tr("프로젝트 열람 권한을 확인해 주세요.")
              : tr("프로젝트를 불러오고 있습니다."))}
        </p>
        <Button
          variant="quiet"
          className="ui-tonal-action"
          type="button"
          onClick={() => retry((n) => n + 1)}
        >
          {tr("다시 불러오기")}
        </Button>
      </section>
    );
  const outputBlocked =
    execution.autoRunning ||
    !!record?.conversionRequired ||
    command.busy ||
    !!command.pending ||
    refreshing ||
    !!error;
  const disabled = outputBlocked || !api.allowed("playout.edit");
  const selectedTrackLocked = !!sequence.tracks.find(
    (track) => track.id === selectedBlock?.trackId,
  )?.locked;
  const apply = (
    edit: PlayoutEdit["edit"],
    expectedRevision = project.revision,
  ) => {
    if (!disabled)
      command.run(`${path}/commands`, "playout.edit", {
        expectedRevision,
        edit,
      });
  };
  const showPanel = (panel: PanelId) => {
    setLayout((v) => ({ ...v, ...openWorkspacePanel(v, panel) }));
  };
  const selectedRef = selectedEntry
    ? playoutUsageReference(selectedEntry.usage)
    : null;
  const selectedNativeValues =
    selectedEntry && !isCuesheetHtml(selectedEntry.usage)
      ? selectedEntry.usage.data.values
      : {};
  const publication =
    selectedEntry && !isCuesheetHtml(selectedEntry.usage)
      ? publications.get(`${selectedRef?.id}@${selectedRef?.revision}`)
      : null;
  const fields =
    publication?.definition.base.fields.filter((f) => f.type === "string") ??
    [];
  const imageFields =
    publication?.definition.base.fields.filter(
      (field) => field.type === "image",
    ) ?? [];
  const selectedOrigin = selectedEntry
    ? readPlayoutSourceOrigin(selectedEntry)
    : null;
  const at = selectedBlock
    ? (placements[selectedBlock.id] ?? {
        startGu: selectedBlock.startGu,
        widthGu: selectedBlock.widthGu,
        trackId: selectedBlock.trackId,
        revision: project.revision,
      })
    : null;
  const sourceComparisonKnown =
    sourceWatch.fresh &&
    sourceReview?.review.projectRevision === project.revision &&
    sourceReview.review.sequenceId === sequence.id;
  const pendingSourceCount = sourceReview?.review.pendingCount ?? null;
  const sourceLabel = !sourceWatch.allowed
    ? "큐시트 변경 접근 제한"
    : !sourceComparisonKnown
      ? sourceWatch.current.paused || (!!sourceReview && !sourceWatch.fresh)
        ? "큐시트 변경 확인 중단"
        : "큐시트 변경 확인 중"
      : pendingSourceCount
        ? `큐시트 변경 ${pendingSourceCount}개`
        : "큐시트 고정본";
  const ordered = [...timelinePlayoutSequence(sequence).blocks].sort(
    (a, b) =>
      a.startGu - b.startGu ||
      sequence.tracks.findIndex((t) => t.id === a.trackId) -
        sequence.tracks.findIndex((t) => t.id === b.trackId),
  );
  const panelContents: Record<PanelId, ReactNode> = {
    markers: (
      <MarkerPanel
        sequence={sequence}
        revision={project.revision}
        disabled={disabled}
        playheadGu={playheadGu}
        seek={seekPreview}
        draft={markerDrafts[sequence.id] ?? null}
        change={(value) =>
          setMarkerDrafts((old) => {
            const next = { ...old };
            if (value) next[sequence.id] = value;
            else delete next[sequence.id];
            return next;
          })
        }
        apply={(edit, revision) => {
          setMarkerWrite({
            sequenceId: sequence.id,
            kind: edit.kind,
            ...(edit.kind === "marker.delete"
              ? { markerId: edit.markerId }
              : {}),
            revision,
          });
          apply(edit, revision);
        }}
      />
    ),
    outline: (
      <div className="playout-outline">
        <p>
          {tr("{{value0}} · {{value1}}개", {
            value0: sequence.title,
            value1: ordered.length,
          })}
        </p>
        {ordered.map((b) => (
          <Button
            variant="quiet"
            key={b.id}
            type="button"
            aria-pressed={selected === b.id}
            data-pvw={previewBlocks.some((block) => block.id === b.id)}
            data-aired={completedBlockIds.includes(b.id)}
            data-pgm={
              hasConfirmedExecutionOutput(
                execution.session,
                execution.serverNow(),
              ) &&
              execution.session?.observed.snapshot.layers.some(
                (layer) => layer.blockId === b.id,
              )
            }
            onClick={() => previewBlock(b.id)}
            style={{ paddingLeft: b.parentBlockId ? 22 : 10 }}
          >
            <span
              className="playout-outline-position"
              title={tr("시작 위치 {{value0}} GU", { value0: b.startGu })}
            >
              {String(b.startGu).padStart(2, "0")}
            </span>
            <span className="playout-outline-title">{b.usage.title}</span>
            <small>
              {!confirmedOutput && observedBlockIds.includes(b.id)
                ? tr("출력 미확인")
                : broadcastBlockLabel(
                    activeBlockIds.includes(b.id),
                    aired.ids.has(b.id),
                    aired.known,
                  )}
              {previewBlocks.some((block) => block.id === b.id) ? " · PVW" : ""}
            </small>
          </Button>
        ))}
        {!!sequence.waiting?.length && (
          <details className="playout-waiting" open>
            <summary>
              {tr("대기 목록 · {{value0}}개", {
                value0: sequence.waiting.length,
              })}
            </summary>
            {sequence.waiting.map((entry) => (
              <Button
                variant="quiet"
                type="button"
                key={entry.id}
                aria-pressed={selected === entry.id}
                onClick={() => {
                  setSelected(entry.id);
                  showPanel("inspector");
                }}
              >
                <span>{entry.usage.title}</span>
                <small>{tr("배치 대기")}</small>
              </Button>
            ))}
          </details>
        )}
      </div>
    ),
    inspector: selectedEntry ? (
      <fieldset
        className="playout-inspector"
        disabled={disabled || selectedTrackLocked}
      >
        {selectedTrackLocked && (
          <p role="status" className="playout-muted">
            {tr("잠긴 트랙 · 읽기 전용")}
          </p>
        )}
        <div className="playout-inspector-title">
          <h3>{selectedEntry.usage.title}</h3>
          <DetailHint label={tr("선택 그래픽 편집 안내")}>
            {tr(
              "이 프로젝트의 선택 블록만 편집합니다. 블록 선택은 편집용이며 PVW는 플레이헤드 위치를 표시합니다.",
            )}
          </DetailHint>
        </div>
        {!selectedBlock && <p role="status">{tr("배치 대기")}</p>}
        {selectedBlock && (
          <div className="playout-transition-summary">
            {(["in", "out"] as const).map((side) => {
              return (
                <div key={side}>
                  <span>
                    {side === "in" ? tr("IN · 등장") : tr("OUT · 퇴장")}
                  </span>
                  <BlockTransitionMenu
                    key={`${selectedBlock.id}:${side}`}
                    detail
                    block={selectedBlock}
                    motion={
                      isCuesheetHtml(selectedBlock.usage)
                        ? htmlPublications.get(
                            `${selectedBlock.usage.ref.id}@${selectedBlock.usage.ref.revision}`,
                          )?.document.playoutMotion
                        : undefined
                    }
                    test={() => setTransitionTest(selectedBlock.id)}
                    side={side}
                    sequenceId={sequence.id}
                    disabled={disabled}
                    change={apply}
                  />
                </div>
              );
            })}
          </div>
        )}
        {selectedBlock && selectedBlock.steps.length > 1 && (
          <fieldset
            className="playout-step-properties"
            disabled={disabled || hasDraft || selectedTrackLocked}
          >
            <legend>
              {tr("단계 분할선")}{" "}
              <DetailHint label={tr("단계 분할선 위치 안내")}>
                {tr(
                  "블록 시작 기준 위치입니다. 앞뒤 단계와 최소 한 칸 간격을 유지하며, 드래그 또는 아래 버튼으로 이동합니다.",
                )}
              </DetailHint>
            </legend>
            {playoutStepCells(
              selectedBlock.steps,
              selectedBlock.stepBoundariesGu,
            )
              .slice(1)
              .map((cell, index, cells) => {
                const offsets = cells.map((item) => item.offsetGu);
                const min = (offsets[index - 1] ?? 0) + 1;
                const max = (offsets[index + 1] ?? selectedBlock.widthGu) - 1;
                return (
                  <div key={cell.id} className="playout-step-property">
                    <span>
                      {tr("{{value0}}번 분할선", { value0: index + 1 })}
                    </span>
                    <output>{cell.offsetGu}</output>
                    {([-1, 1] as const).map((delta) => (
                      <HintButton
                        key={delta}
                        variant="quiet"
                        size="icon-xs"
                        aria-label={tr("{{value0}}번 분할선 {{value1}} 한 칸", {
                          value0: index + 1,
                          value1: delta < 0 ? tr("앞으로") : tr("뒤로"),
                        })}
                        hint={tr(
                          "그리드에 맞춰 이동 · 단계 사이 최소 한 칸 유지",
                        )}
                        disabled={
                          disabled ||
                          hasDraft ||
                          selectedTrackLocked ||
                          cell.offsetGu + delta < min ||
                          cell.offsetGu + delta > max
                        }
                        onClick={() =>
                          apply({
                            kind: "block.step-boundaries",
                            sequenceId: sequence.id,
                            blockId: selectedBlock.id,
                            stepBoundariesGu: offsets.map((offset, i) =>
                              i === index ? offset + delta : offset,
                            ),
                          })
                        }
                      >
                        {delta < 0 ? (
                          <ArrowLeft aria-hidden="true" />
                        ) : (
                          <ArrowRight aria-hidden="true" />
                        )}
                      </HintButton>
                    ))}
                  </div>
                );
              })}
          </fieldset>
        )}
        {isCuesheetHtml(selectedEntry.usage) && (
          <HtmlProjectFields
            key={selectedEntry.id}
            item={selectedEntry.usage}
            publication={htmlPublications.get(
              `${selectedRef?.id}@${selectedRef?.revision}`,
            )}
            revision={project.revision}
            draft={htmlDrafts[selectedEntry.id]}
            disabled={disabled}
            change={(draft) =>
              setHtmlDrafts((old) => ({ ...old, [selectedEntry.id]: draft }))
            }
            discard={() =>
              setHtmlDrafts((old) => {
                const next = { ...old };
                delete next[selectedEntry.id];
                return next;
              })
            }
            refresh={() => retry((n) => n + 1)}
            save={(item, revision) =>
              apply(
                selectedWaiting
                  ? {
                      kind: "waiting.html",
                      sequenceId: sequence.id,
                      waitingId: selectedEntry.id,
                      htmlInputs: item.htmlInputs,
                      htmlStep: item.htmlStep,
                    }
                  : {
                      kind: "block.html",
                      sequenceId: sequence.id,
                      blockId: selectedEntry.id,
                      htmlInputs: item.htmlInputs,
                      htmlStep: item.htmlStep,
                    },
                revision,
              )
            }
          />
        )}
        {!isCuesheetHtml(selectedEntry.usage) &&
          (!!publication?.definition.editorSource?.document.motion?.steps
            .length ||
            !!motionStepDrafts[selectedEntry.id]) && (
            <NativeMotionProjectStep
              key={selectedEntry.id}
              item={selectedEntry.usage}
              publication={publication}
              revision={project.revision}
              draft={motionStepDrafts[selectedEntry.id]}
              disabled={disabled}
              change={(draft) =>
                setMotionStepDrafts((old) => ({
                  ...old,
                  [selectedEntry.id]: draft,
                }))
              }
              discard={() =>
                setMotionStepDrafts((old) => {
                  const next = { ...old };
                  delete next[selectedEntry.id];
                  return next;
                })
              }
              refresh={() => retry((n) => n + 1)}
              save={(motionStep, expectedRevision) =>
                apply(
                  {
                    ...(selectedWaiting
                      ? {
                          kind: "waiting.motion-step" as const,
                          waitingId: selectedWaiting.id,
                        }
                      : {
                          kind: "block.motion-step" as const,
                          blockId: selectedEntry.id,
                        }),
                    sequenceId: sequence.id,
                    motionStep,
                  },
                  expectedRevision,
                )
              }
            />
          )}
        {!isCuesheetHtml(selectedEntry.usage) && !fields.length && (
          <p>{tr("편집할 문구 입력이 없습니다.")}</p>
        )}
        {fields.map((field) => {
          const key = `${selectedEntry.id}:${field.id}`,
            draft = textDrafts[key];
          const raw = Object.hasOwn(selectedNativeValues, field.id)
              ? selectedNativeValues[field.id]
              : undefined,
            current = typeof raw === "string" ? raw : (field.default ?? "");
          return (
            <div className="playout-field" key={key}>
              <label>
                {field.label}
                <textarea
                  aria-label={tr("프로젝트 문구 {{value0}}", {
                    value0: field.label,
                  })}
                  disabled={disabled}
                  value={draft?.value ?? current}
                  onChange={(e) =>
                    setTextDrafts((s) => ({
                      ...s,
                      [key]: {
                        value: e.target.value,
                        revision: s[key]?.revision ?? project.revision,
                        original: s[key]?.original ?? current,
                      },
                    }))
                  }
                />
              </label>
              {draft && (
                <>
                  <p>
                    {tr("원래: {{value0}}{{value1}}", {
                      value0: draft.original || tr("(빈 값)"),
                      value1:
                        draft.revision !== project.revision
                          ? ` / 현재 저장값: ${current || "(빈 값)"}`
                          : "",
                    })}
                  </p>
                  <div className="playout-tools">
                    <Button
                      variant="quiet"
                      className="ui-tonal-action"
                      type="button"
                      disabled={disabled}
                      onClick={() =>
                        apply(
                          {
                            ...(selectedWaiting
                              ? {
                                  kind: "waiting.text" as const,
                                  waitingId: selectedWaiting.id,
                                }
                              : {
                                  kind: "block.text" as const,
                                  blockId: selectedEntry.id,
                                }),
                            sequenceId: sequence.id,
                            fieldId: field.id,
                            value: draft.value,
                          },
                          project.revision,
                        )
                      }
                    >
                      <Check aria-hidden="true" />
                      {draft.revision !== project.revision
                        ? tr("현재 값 확인 후 내 문구 적용")
                        : tr("프로젝트에 문구 적용")}
                    </Button>
                    <Button
                      variant="quiet"
                      type="button"
                      disabled={disabled}
                      onClick={() =>
                        setTextDrafts((s) => {
                          const next = { ...s };
                          delete next[key];
                          return next;
                        })
                      }
                    >
                      <X aria-hidden="true" />
                      {tr(" 초안 버리기")}
                    </Button>
                  </div>
                </>
              )}
            </div>
          );
        })}
        {imageFields.map((field) => {
          const key = `${selectedEntry.id}:${field.id}`;
          const draft = imageDrafts[key];
          const raw = Object.hasOwn(selectedNativeValues, field.id)
            ? selectedNativeValues[field.id]
            : undefined;
          const current = raw && typeof raw === "object" ? raw : undefined;
          const photoChanged =
            !!draft &&
            canonicalJson(draft.original ?? null) !==
              canonicalJson(current ?? null);
          return (
            <div className="playout-field" key={key}>
              <CuesheetImageField
                api={api}
                label={field.label}
                required={field.required}
                source={draft ? draft.value : current}
                selected={!!(draft ? draft.value : current)}
                disabled={disabled}
                writeCapability="playout.edit"
                onChange={(value) =>
                  setImageDrafts((old) => ({
                    ...old,
                    [key]: {
                      value,
                      revision: old[key]?.revision ?? project.revision,
                      original: Object.hasOwn(old, key)
                        ? old[key]?.original
                        : current,
                    },
                  }))
                }
              />
              {draft && (
                <div className="playout-tools">
                  <Button
                    variant="quiet"
                    className="ui-tonal-action"
                    type="button"
                    disabled={disabled || photoChanged}
                    onClick={() =>
                      !photoChanged &&
                      apply({
                        ...(selectedWaiting
                          ? {
                              kind: "waiting.input" as const,
                              waitingId: selectedWaiting.id,
                            }
                          : {
                              kind: "block.input" as const,
                              blockId: selectedEntry.id,
                            }),
                        sequenceId: sequence.id,
                        fieldId: field.id,
                        ...(draft.value === undefined
                          ? {}
                          : { value: draft.value }),
                      })
                    }
                  >
                    {photoChanged
                      ? tr("저장된 사진이 변경됨 · 다시 선택 필요")
                      : tr("프로젝트에 사진 적용")}
                  </Button>
                  <Button
                    variant="quiet"
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      setImageDrafts((old) => {
                        const next = { ...old };
                        delete next[key];
                        return next;
                      })
                    }
                  >
                    <X aria-hidden="true" />
                    {tr(" 사진 초안 버리기")}
                  </Button>
                </div>
              )}
            </div>
          );
        })}
        {selectedOrigin?.kind === "cue" ? (
          <p className="playout-muted">
            <a
              href={`/cuesheets/${encodeURIComponent(selectedOrigin.cuesheetId)}/?workspace=${encodeURIComponent(api.workspace)}`}
              target="_blank"
              rel="noreferrer"
            >
              {tr("원본 큐시트 저장본 열기")}
            </a>
          </p>
        ) : (
          <p className="playout-muted">{tr("게시본에서 직접 추가")}</p>
        )}
        {selectedBlock && at && (
          <fieldset disabled={disabled} className="playout-placement-fields">
            <legend>{tr("타임라인 배치")}</legend>
            <div className="playout-tools">
              {([-1, 1] as const).map((direction) => {
                const siblings = ordered.filter(
                  (b) => b.trackId === selectedBlock.trackId,
                );
                const other =
                  siblings[
                    siblings.findIndex((b) => b.id === selectedBlock.id) +
                      direction
                  ];
                const compatible =
                  other &&
                  other.parentBlockId === selectedBlock.parentBlockId &&
                  playoutLayoutSection(other) ===
                    playoutLayoutSection(selectedBlock);
                return (
                  <Button
                    variant="quiet"
                    key={direction}
                    type="button"
                    disabled={!compatible}
                    title={tr("이웃 블록과 하위 그래픽을 함께 교환합니다.")}
                    onClick={() =>
                      other &&
                      apply({
                        kind: "block.swap",
                        sequenceId: sequence.id,
                        blockId: selectedBlock.id,
                        otherBlockId: other.id,
                      })
                    }
                  >
                    {direction === -1 ? (
                      <ArrowLeft aria-hidden="true" />
                    ) : (
                      <ArrowRight aria-hidden="true" />
                    )}
                    {direction === -1
                      ? tr("앞 순서로 교환")
                      : tr("뒤 순서로 교환")}
                  </Button>
                );
              })}
            </div>
            <label>
              {tr("트랙")}
              <select
                aria-label={tr("블록 트랙")}
                value={at.trackId}
                onChange={(e) =>
                  setPlacements((s) => ({
                    ...s,
                    [selectedBlock.id]: { ...at, trackId: e.target.value },
                  }))
                }
              >
                {sequence.tracks.map((t) => (
                  <option key={t.id} value={t.id} disabled={!!t.locked}>
                    {t.title}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor="block-start">
              {tr("시작 위치")}
              <Input
                id="block-start"
                aria-label={tr("블록 시작 위치")}
                type="number"
                min={0}
                max={100000}
                value={at.startGu}
                onChange={(e) =>
                  setPlacements((s) => ({
                    ...s,
                    [selectedBlock.id]: {
                      ...at,
                      startGu: Number(e.target.value),
                    },
                  }))
                }
              />
            </label>
            <label htmlFor="block-duration">
              {tr("폭")}
              <Input
                id="block-duration"
                aria-label={tr("블록 폭")}
                type="number"
                min={minimumPlayoutWidth(
                  selectedBlock.steps,
                  selectedBlock.stepBoundariesGu,
                )}
                step={1}
                max={100000}
                value={at.widthGu}
                onChange={(e) =>
                  setPlacements((s) => ({
                    ...s,
                    [selectedBlock.id]: {
                      ...at,
                      widthGu: Number(e.target.value),
                    },
                  }))
                }
              />
            </label>
            {placements[selectedBlock.id] && (
              <>
                <p>
                  {at.revision !== project.revision
                    ? tr(
                        "현재 배치: {{value0}} / {{value1}}. 아래 적용은 내 배치로 변경합니다.",
                        {
                          value0: selectedBlock.startGu,
                          value1: selectedBlock.widthGu,
                        },
                      )
                    : tr("선택 블록만 변경합니다.")}
                </p>
                <Button
                  variant="quiet"
                  className="ui-tonal-action"
                  type="button"
                  onClick={() =>
                    apply({
                      kind: "block.place",
                      sequenceId: sequence.id,
                      blockId: selectedBlock.id,
                      startGu: at.startGu,
                      widthGu: at.widthGu,
                      trackId: at.trackId,
                    })
                  }
                >
                  <Check aria-hidden="true" />
                  {tr(" 배치 적용")}
                </Button>
                <Button
                  variant="quiet"
                  type="button"
                  onClick={() =>
                    setPlacements((s) => {
                      const n = { ...s };
                      delete n[selectedBlock.id];
                      return n;
                    })
                  }
                >
                  <X aria-hidden="true" />
                  {tr(" 배치 초안 버리기")}
                </Button>
              </>
            )}
          </fieldset>
        )}
        {selectedWaiting && (
          <>
            <WaitingPlacement
              api={api}
              project={project}
              sequence={sequence}
              entry={selectedWaiting}
              refreshKey={executionReviewKey}
              blocked={
                disabled ||
                execution.busy ||
                execution.uncertain ||
                Object.keys(htmlDrafts).length > 0 ||
                Object.keys(motionStepDrafts).length > 0 ||
                Object.keys(textDrafts).length > 0 ||
                Object.keys(imageDrafts).length > 0 ||
                Object.keys(placements).length > 0
              }
              placement={
                waitingPlacements[selectedWaiting.id] ??
                selectedWaiting.requested
              }
              onChange={(placement) =>
                setWaitingPlacements((old) => ({
                  ...old,
                  [selectedWaiting.id]: placement,
                }))
              }
              onPlace={(body) =>
                command.run(
                  `${path}/waiting-place`,
                  "playout.waiting.place",
                  body,
                )
              }
            />
            {waitingPlacements[selectedWaiting.id] && (
              <Button
                variant="quiet"
                type="button"
                disabled={disabled}
                onClick={() =>
                  setWaitingPlacements((old) => {
                    const next = { ...old };
                    delete next[selectedWaiting.id];
                    return next;
                  })
                }
              >
                <X aria-hidden="true" />
                {tr(" 대기 배치 초안 버리기")}
              </Button>
            )}
          </>
        )}
        <p className="playout-muted">
          {tr("{{value0}}{{value1}}{{value2}} 이상", {
            value0:
              selectedOrigin?.kind === "cue"
                ? `출처 항목 r${selectedEntry.sourceItemRevision}`
                : `게시본 r${playoutUsageReference(selectedEntry.usage).revision}`,
            value1: " · ",
            value2: minimumPlayoutWidth(selectedEntry.steps),
          })}
        </p>
      </fieldset>
    ) : (
      <p className="playout-empty">{tr("그래픽 선택")}</p>
    ),
    changes: (
      <SourceReviewPanel
        api={api}
        project={project}
        sequenceId={sequence.id}
        blocked={
          !!record?.conversionRequired ||
          command.busy ||
          !!command.pending ||
          refreshing ||
          !!error ||
          Object.keys(htmlDrafts).length > 0 ||
          Object.keys(motionStepDrafts).length > 0 ||
          Object.keys(textDrafts).length > 0 ||
          Object.keys(imageDrafts).length > 0 ||
          Object.keys(placements).length > 0 ||
          Object.keys(waitingPlacements).length > 0 ||
          execution.busy ||
          execution.uncertain
        }
        onApply={(body) =>
          command.run(`${path}/source-apply`, "playout.source.apply", body)
        }
        watch={sourceWatch}
        publications={publications}
        htmlPublications={htmlPublications}
        previewBlockId={preview}
        onRefreshProject={() => retry((n) => n + 1)}
        selectionDraft={sourceSelection}
        onSelectionDraftChange={setSourceSelection}
        renderAddition={(addition, blocked) => (
          <CueUrgentAdd
            api={api}
            project={project}
            sequenceId={sequence.id}
            addition={addition}
            refreshKey={executionReviewKey}
            blocked={
              blocked ||
              disabled ||
              hasDraft ||
              execution.busy ||
              execution.uncertain
            }
            placement={{
              afterBlockId: null,
              parentBlockId: null,
              trackId: null,
            }}
            onAdd={(body) =>
              command.run(`${path}/urgent-add`, "playout.urgent.add", body)
            }
          />
        )}
      />
    ),
    history: project ? (
      <PlayoutActivityList
        project={project}
        activity={activity}
        fieldLabels={activityFieldLabels}
        currentActorId={api.owner}
      />
    ) : null,
  };
  const outputNotice = (
    <PlayoutAlertBand
      overlay={layout.pgm}
      messages={[
        error,
        pubError && `게시본 조회: ${pubError}`,
        command.error,
        execution.error,
        blockedTakeReason,
        execution.refreshError,
        aired.error && `송출 이력 조회: ${aired.error}`,
        execution.uncertain &&
          "명령 결과를 확인하지 못했습니다. 결과 확인으로 현재 출력을 확인하세요.",
        execution.session?.reconciliationRequired &&
          "출력 연결 복원이 필요합니다. 출력 창을 연결하고 결과를 확인하세요.",
      ]}
      actions={
        <>
          {(error || pubError || execution.refreshError) && (
            <Button
              variant="ghost"
              size="xs"
              disabled={refreshing || execution.busy}
              onClick={() => {
                retry((n) => n + 1);
                void execution.refresh();
              }}
            >
              {tr("다시 확인")}
            </Button>
          )}
          {(execution.uncertain ||
            execution.session?.reconciliationRequired) && (
            <Button
              variant="ghost"
              size="xs"
              disabled={execution.busy}
              onClick={() => void execution.resolve()}
            >
              {tr("결과 확인")}
            </Button>
          )}
          {command.pending && command.error && (
            <>
              <Button
                variant="ghost"
                size="xs"
                disabled={command.busy}
                onClick={() => void command.recover()}
              >
                {tr("저장 결과 확인")}
              </Button>
              <Button
                variant="ghost"
                size="xs"
                disabled={command.busy}
                onClick={() => void command.retry()}
              >
                {tr("동일 요청 재시도")}
              </Button>
            </>
          )}
        </>
      }
    />
  );
  const outputActions = (
    <ExecutionControls
      section="transport"
      playheadGu={playheadGu}
      execution={execution}
      project={project}
      sequenceId={sequence.id}
      selectedBlockId={selectedBlock?.id ?? null}
      hasDraft={hasBlockingDraft || outputBlocked}
    />
  );
  const sequenceTabs = (
    <nav className="playout-sequences" aria-label={tr("프로젝트 시퀀스")}>
      <TabsList
        variant="line"
        className="playout-sequence-list"
        aria-label={tr("프로젝트 시퀀스")}
      >
        {project.sequences.map((s) => (
          <div
            className="playout-sequence-tab"
            key={s.id}
            data-active={s.id === sequence.id}
          >
            <TabsTrigger
              value={s.id}
              aria-label={s.title}
              disabled={!!command.pending}
              title={s.title}
            >
              <ListVideo aria-hidden="true" />
              <span>{s.title}</span>
              {hasConfirmedExecutionOutput(
                execution.session,
                execution.serverNow(),
              ) &&
                execution.session?.observed.snapshot.layers.some(
                  (layer) => layer.sequenceRef.id === s.id,
                ) && (
                  <small className="playout-sequence-armed">{tr("출력")}</small>
                )}
              {s.id === sequence.id && <small>{tr("편집")}</small>}
            </TabsTrigger>
            {s.id === sequence.id && (
              <HintButton
                variant="ghost"
                size="icon-sm"
                aria-label={tr("시퀀스 이름 변경")}
                hint={tr("편집 중인 시퀀스 이름 변경")}
                reason={
                  disabled
                    ? tr("시퀀스 편집 권한과 저장 완료가 필요합니다.")
                    : hasDraft
                      ? tr("미적용 입력을 먼저 저장하거나 버리세요.")
                      : null
                }
                disabled={disabled || hasDraft}
                onClick={() => {
                  setRenameName(sequence.title);
                  setRenameOpen(true);
                }}
              >
                <Pencil aria-hidden="true" />
              </HintButton>
            )}
          </div>
        ))}
      </TabsList>
      <Button
        variant="ghost"
        size="icon-sm"
        type="button"
        aria-label={tr("시퀀스 추가")}
        title={
          project.sequences.length >= 16
            ? tr("시퀀스는 최대 16개까지 추가할 수 있습니다.")
            : tr("기존 시퀀스를 복사하여 추가")
        }
        disabled={disabled || project.sequences.length >= 16}
        onClick={() => {
          const source =
            project.sequences.length === 1 ? project.sequences[0] : null;
          setCopySourceId(source?.id ?? null);
          setCopyName(source ? `${source.title} 복사` : "");
          setCopyOpen(true);
        }}
      >
        <Plus aria-hidden="true" />
      </Button>
    </nav>
  );
  return (
    <section
      className="page playout-workspace playout-panel-workspace"
      onKeyDownCapture={(event) => {
        if (
          layout.panels.timeline === "hidden" ||
          event.code !== "Space" ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          event.shiftKey ||
          event.nativeEvent.isComposing ||
          event.defaultPrevented
        )
          return;
        if (
          document.querySelector(
            '[role="dialog"], [role="alertdialog"], [role="menu"]',
          )
        )
          return;
        if (
          event.target instanceof HTMLElement &&
          event.target.closest(
            "input,textarea,select,[contenteditable=true],button:not(.playout-block):not(.playout-playhead-handle),[role=button],[role=separator],.playout-resize,[data-panel-body]:not([data-panel-body=timeline])",
          )
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        const reason = event.currentTarget.querySelector(
          '.playout-timeline[data-editing="true"]',
        )
          ? "편집을 마친 뒤 TAKE하세요."
          : positionOutputReason(execution, hasBlockingDraft || outputBlocked);
        setBlockedTakeReason(reason ?? "");
        if (!reason)
          void execution.takePosition(sequence.id, playheadRef.current);
      }}
      onKeyUpCapture={(event) => {
        if (
          event.code === "Space" &&
          event.target instanceof HTMLElement &&
          event.target.closest(".playout-block,.playout-playhead-handle")
        )
          event.preventDefault();
      }}
    >
      <WorkHeader
        parents={[
          {
            get label() {
              return tr("송출 프로젝트");
            },
            get ariaLabel() {
              return tr("프로젝트 목록");
            },
            to: "/playout/",
            search: {
              workspace: api.workspace,
              ...(fromDashboard ? { fromDashboard } : {}),
            },
          },
        ]}
        title={project.title}
        notification={
          <PlayoutActivityDialog
            open={activityOpen}
            change={setActivityOpen}
            projectTitle={project.title}
            pendingCount={
              dirtyItems.length + Object.keys(timePlanDrafts).length
            }
          >
            {dirtyItems.length > 0 && (
              <fieldset
                className="playout-dirty-summary"
                aria-label={tr("미적용 입력")}
              >
                <span>
                  {hasBlockingDraft
                    ? tr("미적용 {{value0}}개 · 저장 후 송출 가능", {
                        value0: dirtyItems.length,
                      })
                    : tr("HTML PVW 변경 있음 · 카드에서 갱신 또는 다음")}
                </span>
                {dirtyItems.map((item) => (
                  <Button
                    key={item.key}
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setActivityOpen(false);
                      const key = item.key.slice(item.key.indexOf(":") + 1);
                      if (item.panel === "markers") setSequenceId(key);
                      else
                        for (const seq of project.sequences) {
                          const entry = [
                            ...seq.blocks,
                            ...(seq.waiting ?? []),
                          ].find(
                            (entry) =>
                              key === entry.id ||
                              key.startsWith(`${entry.id}:`),
                          );
                          if (entry) {
                            setSequenceId(seq.id);
                            setSelected(entry.id);
                            break;
                          }
                        }
                      showPanel(item.panel);
                    }}
                  >
                    {item.label}
                  </Button>
                ))}
              </fieldset>
            )}
            {Object.keys(timePlanDrafts).length > 0 && (
              <div className="playout-dirty-summary">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setActivityOpen(false);
                    const id = Object.keys(timePlanDrafts)[0];
                    if (id) setSequenceId(id);
                    setTimePlanOpen(true);
                  }}
                >
                  {tr("시간 계획 미적용 · 입력 확인")}
                </Button>
              </div>
            )}

            <PlayoutActivityList
              project={project}
              activity={activity}
              fieldLabels={activityFieldLabels}
              currentActorId={api.owner}
            />
          </PlayoutActivityDialog>
        }
      >
        <div className="playout-tools">
          {!api.allowed("playout.edit") && (
            <span className="playout-save-state">{tr("읽기 전용")}</span>
          )}
          <ExecutionControls
            section="header"
            execution={execution}
            project={project}
            sequenceId={sequence.id}
            selectedBlockId={selectedBlock?.id ?? null}
            hasDraft={hasBlockingDraft || !!record.conversionRequired}
          />
          <ProductWorkspaceMenu
            value={layout}
            change={setLayout}
            saved={saved}
            setSaved={setSaved}
            notice={layoutNotice}
            sourceLabel={sourceLabel}
          />
        </div>
      </WorkHeader>
      {record?.conversionRequired && (
        <section
          className="playout-conversion"
          aria-label={tr("그리드 배치 변환 미리보기")}
        >
          <strong>{tr("이전 프레임 배치의 그리드 배치 변환 미리보기")}</strong>
          <p>{tr("변환 미리보기 · 미저장 · 블록 최소 폭 2")}</p>
          <Button
            disabled={
              command.busy ||
              !!command.pending ||
              refreshing ||
              !!error ||
              !api.allowed("playout.edit")
            }
            onClick={() =>
              command.run(`${path}/grid-conversion`, "playout.convert", {
                expectedRevision: project.revision,
              })
            }
          >
            {tr("확인한 배치로 변환 저장")}
          </Button>
        </section>
      )}

      <div className="playout-work-body">
        <PanelWorkspace
          layout={layout}
          floatingControls={{
            panel: "timeline",
            content: (
              <ExecutionControls
                section="dashboard"
                execution={execution}
                project={project}
                sequenceId={sequence.id}
                selectedBlockId={selectedBlock?.id ?? null}
                hasDraft={hasBlockingDraft || !!record.conversionRequired}
              />
            ),
          }}
          change={(next) => setLayout((previous) => ({ ...previous, ...next }))}
          labels={{ changes: sourceLabel }}
          resizeLabel={tr("모니터와 타임라인 영역 조절")}
          panels={{
            whiteboard: (
              <WhiteboardPlayoutPanel api={api} execution={execution} />
            ),
            html: (
              <HtmlCardWorkspace
                api={api}
                project={project}
                sequenceId={sequence.id}
                execution={execution}
                command={command}
                disabled={disabled}
                outputBlocked={outputBlocked}
                hasDraft={hasDraft}
                hasBlockingDraft={hasBlockingDraft}
                previewId={cardPreview?.blockId ?? null}
                previewReady={
                  cardPreviewReady.id === cardPreview?.blockId &&
                  cardPreviewReady.ready
                }
                publications={htmlPublications}
                drafts={htmlDrafts}
                standbyStates={htmlCardStates.states}
                saveStandby={htmlCardStates.saveStandby}
                resetStandby={htmlCardStates.resetStandby}
                changeDraft={(id, draft) =>
                  setHtmlDrafts((old) => {
                    const next = { ...old };
                    if (draft) next[id] = draft;
                    else delete next[id];
                    return next;
                  })
                }
                save={(sequenceId, block, item, revision) =>
                  apply(
                    {
                      kind: "block.html",
                      sequenceId,
                      blockId: block.id,
                      htmlInputs: item.htmlInputs,
                      htmlStep: item.htmlStep,
                    },
                    revision,
                  )
                }
                remove={(sequenceId, id) =>
                  apply({ kind: "blocks.delete", sequenceId, blockIds: [id] })
                }
                preview={(sequenceId, blockId, hide) => {
                  setPreviewStopped(false);
                  setCardPreview((old) =>
                    hide && old?.blockId === blockId
                      ? null
                      : { sequenceId, blockId },
                  );
                }}
                refresh={() => retry((n) => n + 1)}
              />
            ),
            ...panelContents,
            timeline: (
              <Timeline
                htmlPublications={htmlPublications}
                testTransition={setTransitionTest}
                sequenceTabs={sequenceTabs}
                changeSequence={(id) => {
                  setPreviewStopped(false);
                  setSequenceId(id);
                  setCardPreview(null);
                  setSelected(null);
                  setPreview(null);
                }}
                sequence={timelinePlayoutSequence(sequence)}
                projectTitle={project.title}
                selected={selected}
                clearSelection={() => {
                  setSelected(null);
                  setPreview(null);
                }}
                select={(id) => {
                  setPreviewStopped(false);
                  setSelected(id);
                  setPreview(null);
                  setCursor({ sequenceId: sequence.id, gu: playheadGu });
                }}
                selectForEdit={(id) => {
                  setPreviewStopped(false);
                  setSelected(id);
                  setPreview(null);
                  setCursor({ sequenceId: sequence.id, gu: playheadGu });
                }}
                playheadGu={playheadGu}
                seek={seekPreview}
                disabled={disabled}
                trackDisabled={disabled || hasDraft}
                trackChange={apply}
                structureDisabled={disabled || hasDraft}
                structure={apply}
                place={(edit) => apply(edit)}
                batchPlace={(placements, cutAdjacent) =>
                  apply({
                    kind: "blocks.place",
                    sequenceId: sequence.id,
                    placements,
                    ...(cutAdjacent ? { cutAdjacent } : {}),
                  })
                }
                history={{
                  canUndo: editHistory.canUndo && !hasDraft,
                  canRedo: editHistory.canRedo && !hasDraft,
                  undo: editHistory.undo,
                  redo: editHistory.redo,
                }}
                transition={(edit) => apply(edit)}
                stepBoundaries={(edit) => apply(edit)}
                markerSlot={
                  <>
                    <TimePlanControls
                      sequence={sequence}
                      revision={project.revision}
                      disabled={disabled}
                      blocked={
                        hasDraft ||
                        !!record.conversionRequired ||
                        refreshing ||
                        !!error
                      }
                      execution={execution}
                      open={timePlanOpen}
                      onOpenChange={setTimePlanOpen}
                      draft={timePlanDrafts[sequence.id] ?? null}
                      change={(value) =>
                        setTimePlanDrafts((items) => {
                          const next = { ...items };
                          if (value) next[sequence.id] = value;
                          else delete next[sequence.id];
                          return next;
                        })
                      }
                      save={(events, expectedRevision) =>
                        apply(
                          {
                            kind: "sequence.time-plan",
                            sequenceId: sequence.id,
                            events,
                          },
                          expectedRevision,
                        )
                      }
                    />
                    <Button
                      variant="quiet"
                      size="icon-sm"
                      aria-label={tr("마커 관리")}
                      title={tr("마커 관리 패널")}
                      onClick={() => showPanel("markers")}
                    >
                      <Flag size={14} />
                    </Button>
                  </>
                }
                activeBlockIds={activeBlockIds}
                airedBlockIds={completedBlockIds}
                additionSlot={
                  <Button
                    variant="quiet"
                    size="icon-sm"
                    type="button"
                    aria-label={tr("그래픽 긴급 추가")}
                    title={tr("게시된 그래픽 긴급 추가")}
                    disabled={
                      disabled ||
                      hasDraft ||
                      execution.busy ||
                      execution.uncertain
                    }
                    onClick={() => {
                      setUrgentFormat("scene");
                      setUrgentOpen(true);
                    }}
                  >
                    <Plus size={15} />
                  </Button>
                }
              />
            ),
          }}
          monitors={
            <div className="playout-center">
              <div
                className="playout-monitors"
                data-pvw={layout.pvw}
                data-pgm={layout.pgm}
              >
                <section
                  className="playout-monitor pvw"
                  hidden={!layout.pvw}
                  aria-busy={!cardPreview && previewGu !== playheadGu}
                  data-checker={pvwAppearance.checker}
                  data-safe={pvwAppearance.safe}
                >
                  <div className="playout-panel-heading">
                    <h2>
                      PVW <small>{tr("미리보기")}</small>
                    </h2>
                    <span>
                      {cardPreview
                        ? project.sequences
                            .flatMap((sequence) => sequence.blocks)
                            .find((block) => block.id === cardPreview.blockId)
                            ?.usage.title
                        : (sequence.blocks.find((b) => b.id === preview)?.usage
                            .title ??
                          tr("{{value0}} · 개인 미리보기", {
                            value0: playheadGu,
                          }))}
                    </span>
                    <MonitorTools name="PVW" appearance={pvwAppearance} />
                    <HintButton
                      variant="ghost"
                      size="icon-xs"
                      aria-label={tr("PVW 모니터 확대")}
                      hint={tr("개인 미리보기 확대")}
                      onClick={() => setExpandedPvw(true)}
                    >
                      <Maximize2 aria-hidden="true" />
                    </HintButton>
                  </div>
                  <MonitorBackdropProvider value={pvwAppearance.backdrop.state}>
                    <PlayoutPreview
                      onReady={receivePreviewReady}
                      serverNow={execution.serverNow}
                      key={previewStopped ? "stopped" : "active"}
                      api={api}
                      blocks={previewBlocks}
                      standbyBlocks={previewStopped ? [] : standbyPreviewBlocks}
                      publications={publications}
                      htmlPublications={htmlPublications}
                    />
                  </MonitorBackdropProvider>
                </section>
                <section className="playout-monitor pgm" hidden={!layout.pgm}>
                  <PgmPanel
                    serverNow={execution.serverNow}
                    api={api}
                    project={project}
                    mode={execution.mode}
                    localPgm={execution.localPgm}
                    executionSession={execution.session}
                    actions={outputActions}
                  />
                  {outputNotice}
                </section>
              </div>
              {!layout.pgm && (
                <>
                  {outputActions}
                  {outputNotice}
                </>
              )}
              {execution.autoRunning && (
                <div className="playout-auto-running" role="status">
                  <span>{execution.autoStatus}</span>
                  <Button
                    variant="quiet"
                    className="ui-tonal-action"
                    size="sm"
                    onClick={() => execution.stopAuto()}
                  >
                    {tr("자동 진행 중단")}
                  </Button>
                </div>
              )}
            </div>
          }
        />
      </div>
      <TransitionPreview
        block={
          sequence.blocks.find((block) => block.id === transitionTest) ?? null
        }
        close={() => setTransitionTest(null)}
        api={api}
        publications={publications}
        htmlPublications={htmlPublications}
      />
      <footer className="playout-footer">
        <ExecutionControls
          section="status"
          execution={execution}
          project={project}
          sequenceId={sequence.id}
          selectedBlockId={selectedBlock?.id ?? null}
          hasDraft={hasBlockingDraft || !!record.conversionRequired}
        />
        <span>{tr("편집 중: {{value0}}", { value0: sequence.title })}</span>
      </footer>
      <UrgentGraphicDialog
        initialFormat={urgentFormat}
        api={api}
        project={project}
        sequenceId={sequence.id}
        selectedBlockId={selectedBlock?.id ?? null}
        refreshKey={executionReviewKey}
        open={urgentOpen}
        onOpenChange={setUrgentOpen}
        blocked={disabled || hasDraft || execution.busy || execution.uncertain}
        onPreviewRequest={(body, signal) =>
          api.playoutUrgentPreview(id, body, signal)
        }
        onAdd={(body) =>
          command.run(`${path}/urgent-add`, "playout.urgent.add", body)
        }
        commandFeedback={command.feedback}
      />
      <Dialog open={expandedPvw} onOpenChange={setExpandedPvw}>
        <DialogContent
          className="playout-monitor-dialog"
          data-checker={pvwAppearance.checker}
          data-safe={pvwAppearance.safe}
        >
          <DialogHeader>
            <DialogTitle>{tr("PVW · 개인 미리보기")}</DialogTitle>
            <DialogDescription>
              {tr("{{value0}} · {{value1}} · 저장 r{{value2}}", {
                value0: sequence.title,
                value1: playheadGu,
                value2: project.revision,
              })}
            </DialogDescription>
          </DialogHeader>
          <MonitorBackdropProvider value={pvwAppearance.backdrop.state}>
            <PlayoutPreview
              serverNow={execution.serverNow}
              key={previewStopped ? "stopped" : "active"}
              api={api}
              blocks={previewBlocks}
              standbyBlocks={previewStopped ? [] : standbyPreviewBlocks}
              publications={publications}
              htmlPublications={htmlPublications}
            />
          </MonitorBackdropProvider>
        </DialogContent>
      </Dialog>
      <Dialog
        open={renameOpen}
        onOpenChange={(open) => {
          if (!command.pending) setRenameOpen(open);
        }}
      >
        <DialogContent className="playout-dialog">
          <DialogHeader>
            <DialogTitle>{tr("시퀀스 이름 변경")}</DialogTitle>
            <DialogDescription>
              {tr("현재 편집 중인 시퀀스의 이름을 변경합니다.")}
            </DialogDescription>
          </DialogHeader>
          <label htmlFor="playout-sequence-name">
            {tr("이름")}
            <Input
              id="playout-sequence-name"
              maxLength={160}
              value={renameName}
              onChange={(e) => setRenameName(e.target.value)}
            />
          </label>
          {command.feedback}
          <div className="playout-tools">
            <Button
              disabled={
                disabled ||
                !renameName.trim() ||
                renameName.trim() === sequence.title
              }
              onClick={() =>
                apply({
                  kind: "sequence.rename",
                  sequenceId: sequence.id,
                  title: renameName.trim(),
                })
              }
            >
              {tr("이름 저장")}
            </Button>
            <Button
              variant="outline"
              disabled={!!command.pending}
              onClick={() => setRenameOpen(false)}
            >
              {tr("취소")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={copyOpen && api.allowed()}
        onOpenChange={(open) => {
          if (!command.pending) setCopyOpen(open);
        }}
      >
        <DialogContent
          className="playout-dialog"
          showCloseButton={!command.pending}
        >
          <DialogHeader>
            <DialogTitle>{tr("시퀀스 복제")}</DialogTitle>
            <DialogDescription>
              {copySequence
                ? tr(
                    "{{value0}}의 트랙·배치·입력·출처를 별도 시퀀스로 복사합니다.",
                    { value0: copySequence.title },
                  )
                : tr(
                    "복사할 시퀀스를 선택하세요. 트랙·배치·입력·출처를 함께 복사합니다.",
                  )}
            </DialogDescription>
          </DialogHeader>
          {project.sequences.length > 1 && (
            <label htmlFor="copy-sequence-source">
              {tr("복사할 시퀀스")}
              <select
                id="copy-sequence-source"
                aria-label={tr("복사할 시퀀스")}
                disabled={disabled || project.sequences.length >= 16}
                value={copySequence?.id ?? ""}
                onChange={(event) => {
                  const source = project.sequences.find(
                    (s) => s.id === event.target.value,
                  );
                  setCopySourceId(source?.id ?? null);
                  setCopyName((name) =>
                    !name || name === `${copySequence?.title} 복사`
                      ? source
                        ? `${source.title} 복사`
                        : ""
                      : name,
                  );
                }}
              >
                <option value="" disabled>
                  {tr("시퀀스를 선택하세요")}
                </option>
                {project.sequences.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label htmlFor="copy-sequence-title">
            {tr("시퀀스 이름")}
            <Input
              id="copy-sequence-title"
              aria-label={tr("새 시퀀스 이름")}
              disabled={
                disabled || !copySequence || project.sequences.length >= 16
              }
              maxLength={160}
              value={copyName}
              onChange={(e) => setCopyName(e.target.value)}
            />
          </label>
          <div className="playout-tools">
            <Button
              type="button"
              disabled={
                disabled ||
                !copySequence ||
                !copyName.trim() ||
                project.sequences.length >= 16
              }
              onClick={() =>
                copySequence &&
                project.sequences.length < 16 &&
                apply({
                  kind: "sequence.duplicate",
                  sequenceId: copySequence.id,
                  title: copyName.trim(),
                })
              }
            >
              <Copy aria-hidden="true" />
              {tr(" 복제 만들기")}
            </Button>
            <Button
              type="button"
              disabled={!!command.pending}
              onClick={() => setCopyOpen(false)}
            >
              {tr("취소")}
            </Button>
          </div>
          {command.feedback}
        </DialogContent>
      </Dialog>
    </section>
  );
}
