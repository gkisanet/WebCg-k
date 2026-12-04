import {
  duplicatePlayoutBlocks,
  type HtmlGraphicPublication,
  isCuesheetHtml,
  minimumPlayoutWidth,
  type PlayoutBlock,
  type PlayoutEdit,
  type PlayoutPlacement,
  type PlayoutSequence,
  placePlayoutBlocks,
  playoutSelectedBranches,
  playoutStepCells,
} from "@webcg/contracts";
import {
  CircleHelp,
  Copy,
  Expand,
  Eye,
  EyeOff,
  FoldHorizontal,
  LocateFixed,
  LockKeyhole,
  Plus,
  Redo2,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  StepBack,
  StepForward,
  Trash2,
  Undo2,
  UnfoldHorizontal,
  UnlockKeyhole,
} from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Tabs, TabsContent } from "../../components/ui/tabs";
import { useTranslator } from "../../i18n";
import { BlockMotionTiming } from "./BlockMotionTiming";
import { BlockTransitionMenu } from "./BlockTransitionMenu";
import { HintButton } from "./HintButton";
import {
  closeTimelineGaps,
  insertTimelineGap,
  moveTimelineSelection,
  removeTimelineGap,
  selectedBranches,
  snapTimelineDelta,
  type TimelineGap,
  timelineGaps,
} from "./timeline-editing";
import {
  adjacentTimelineStop,
  timelineEnd,
  timelineGuAtPointer,
  timelineRuler,
  timelineStops,
  timelineTrackGutter,
} from "./timeline-position";
import { anchoredTimelineScroll, clampTimelineZoom } from "./timeline-viewport";

type Placement = Extract<PlayoutEdit["edit"], { kind: "block.place" }>;
function rippleEditReason(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (message === "timeline_track_locked")
    return "이동할 그래픽에 잠긴 트랙이 포함되어 있습니다. 잠금을 먼저 해제하세요.";
  if (message === "timeline_parent_range")
    return "부모 그래픽의 유지 범위를 벗어납니다. 부모 범위나 배치를 먼저 조정하세요.";
  return message && !message.startsWith("timeline_")
    ? message
    : "뒤쪽 그래픽을 이동할 수 없습니다. 겹침·부모 범위·최대 위치를 확인하세요.";
}
export function Timeline({
  sequence,
  projectTitle = "",
  selected,
  select,
  selectForEdit,
  clearSelection,
  htmlPublications,
  testTransition,
  disabled,
  place,
  executionSlot,
  sequenceTabs,
  changeSequence,
  activeBlockIds = [],
  airedBlockIds = [],
  additionSlot,
  markerSlot,
  transition,
  stepBoundaries,
  playheadGu,
  seek,
  batchPlace,
  history,
  followSlot,
  sharedPlayheadGu,
  structure,
  structureDisabled,
  trackChange,
  trackDisabled,
}: {
  sequence: PlayoutSequence;
  projectTitle?: string;
  selected: string | null;
  select: (id: string) => void;
  selectForEdit: (id: string) => void;
  clearSelection?: () => void;
  htmlPublications: Map<string, HtmlGraphicPublication>;
  testTransition: (id: string) => void;
  disabled: boolean;
  place: (edit: Placement) => void;
  executionSlot?: ReactNode;
  sequenceTabs?: ReactNode;
  changeSequence: (id: string) => void;
  activeBlockIds?: readonly string[];
  airedBlockIds?: readonly string[];
  additionSlot?: ReactNode;
  markerSlot?: ReactNode;
  transition: (
    edit: Extract<PlayoutEdit["edit"], { kind: "block.transitions" }>,
  ) => void;
  stepBoundaries: (
    edit: Extract<PlayoutEdit["edit"], { kind: "block.step-boundaries" }>,
  ) => void;
  playheadGu: number;
  seek: (gu: number) => void;
  batchPlace: (placements: PlayoutPlacement[], cutAdjacent?: boolean) => void;
  history: {
    canUndo: boolean;
    canRedo: boolean;
    undo: () => void;
    redo: () => void;
  };
  followSlot?: ReactNode;
  sharedPlayheadGu?: number | null;
  structure: (
    edit: Extract<
      PlayoutEdit["edit"],
      { kind: "blocks.duplicate" | "blocks.delete" }
    >,
  ) => void;
  structureDisabled: boolean;
  trackDisabled: boolean;
  trackChange: (
    edit: Extract<
      PlayoutEdit["edit"],
      { kind: "track.add" | "track.lock" | "track.visibility" }
    >,
  ) => void;
}) {
  const tr = useTranslator();
  const [zoom, setZoom] = useState(1),
    [drag, setDrag] = useState<{
      id: string;
      start: number;
      width?: number;
      trackDelta?: number;
      invalid?: boolean;
    } | null>(null);
  const [multiple, setMultiple] = useState<string[] | null>(null);
  const [editOpen, setEditOpen] = useState(false),
    [deltaGu, setDeltaGu] = useState("1"),
    [editError, setEditError] = useState("");
  const [proposal, setProposal] = useState<PlayoutPlacement[] | null>(null);
  const [closeGaps, setCloseGaps] = useState(false);
  const [selectedEmptyGap, setSelectedEmptyGap] = useState<TimelineGap | null>(
    null,
  );
  const emptyGaps = useMemo(() => timelineGaps(sequence), [sequence]);
  const chosen = selectedEmptyGap
    ? []
    : multiple !== null
      ? multiple.filter((id) =>
          sequence.blocks.some((block) => block.id === id),
        )
      : selected
        ? [selected]
        : [];
  const lockedTracks = new Set(
    sequence.tracks.filter((track) => track.locked).map((track) => track.id),
  );
  const timingBlock =
    chosen.length === 1
      ? sequence.blocks.find((block) => block.id === chosen[0])
      : undefined;
  const selectionLocked = selectedBranches(sequence, chosen).some((id) => {
    const block = sequence.blocks.find((block) => block.id === id);
    return block && lockedTracks.has(block.trackId);
  });
  const [stepDrag, setStepDrag] = useState<{
    id: string;
    boundaries: number[];
  } | null>(null);
  const stepDragRef = useRef<{
    id: string;
    index: number;
    x: number;
    initial: number[];
    latest: number[];
  } | null>(null);
  const cancelStepDrag = () => {
    stepDragRef.current = null;
    setStepDrag(null);
  };
  const saveStepBoundaries = (block: PlayoutBlock, boundaries: number[]) => {
    const initial = playoutStepCells(block.steps, block.stepBoundariesGu)
      .slice(1)
      .map((cell) => cell.offsetGu);
    if (disabled || initial.every((at, i) => at === boundaries[i])) return;
    stepBoundaries({
      kind: "block.step-boundaries",
      sequenceId: sequence.id,
      blockId: block.id,
      stepBoundariesGu: boundaries,
    });
  };
  const timelineRoot = useRef<HTMLElement>(null);
  const didPan = useRef(false);
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null);
  const preferredGapTrack = sequence.blocks.find(
    (block) => block.id === (selected ?? chosen[0]),
  )?.trackId;
  const gap = useMemo(() => {
    try {
      return {
        placements: insertTimelineGap(sequence, playheadGu, preferredGapTrack),
        reason: null,
      };
    } catch (error) {
      return { placements: [], reason: rippleEditReason(error) };
    }
  }, [sequence, playheadGu, preferredGapTrack]);
  const rippleReview = useMemo(() => {
    if (!selectedEmptyGap)
      return {
        placements: [],
        get reason() {
          return tr("그래픽 사이의 빈 공간을 먼저 선택하세요.");
        },
      };
    try {
      return {
        placements: removeTimelineGap(sequence, selectedEmptyGap),
        reason: null,
      };
    } catch (error) {
      return { placements: [], reason: rippleEditReason(error) };
    }
  }, [sequence, selectedEmptyGap, tr]);
  const selectEmptyGap = (empty: TimelineGap) => {
    setMultiple([]);
    clearSelection?.();
    setSelectedEmptyGap(empty);
    setEditError("");
  };
  const removeEmptyGap = () => {
    if (
      structureDisabled ||
      rippleReview.reason ||
      !rippleReview.placements.length
    ) {
      setEditError(
        structureDisabled
          ? "현재 편집을 마치거나 편집 권한을 확인하세요."
          : (rippleReview.reason ?? "빈 공간을 먼저 선택하세요."),
      );
      return;
    }
    timelineRoot.current?.focus({ preventScroll: true });
    batchPlace(rippleReview.placements, true);
    setSelectedEmptyGap(null);
    setMultiple([]);
  };
  useEffect(() => {
    setSelectedEmptyGap((current) =>
      current &&
      emptyGaps.some(
        (gap) =>
          gap.trackId === current.trackId &&
          gap.leftBlockId === current.leftBlockId &&
          gap.rightBlockId === current.rightBlockId &&
          gap.startGu === current.startGu &&
          gap.endGu === current.endGu,
      )
        ? current
        : null,
    );
  }, [emptyGaps]);
  const [hand, setHand] = useState(false);
  const pan = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const pendingScroll = useRef<number | null>(null);
  const viewportState = useRef({ zoom, sequenceId: sequence.id });
  const knownBlocks = useRef({
    sequenceId: sequence.id,
    ids: new Set(sequence.blocks.map((block) => block.id)),
  });
  const [guide, setGuide] = useState<number | null>(null);
  const anchor = useRef<string | null>(null);
  const [marquee, setMarquee] = useState<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const marqueeRef = useRef<{
    x: number;
    y: number;
    ids: string[];
    gap?: TimelineGap;
    moved: boolean;
  } | null>(null);
  const dragIds = useRef<string[]>([]),
    didDrag = useRef(false);
  const resizeRef = useRef<{
    id: string;
    edge: "start" | "end";
    x: number;
    start: number;
    width: number;
    latestStart: number;
    latestWidth: number;
  } | null>(null);
  useEffect(() => {
    void sequence.id;
    setMultiple(null);
    setProposal(null);
    setEditOpen(false);
    setDeleteIds(null);
    setHand(false);
  }, [sequence.id]);
  useEffect(() => {
    if (selected) setSelectedEmptyGap(null);
    setMultiple(null);
  }, [selected]);
  useEffect(() => {
    void sequence.revision;
    stepDragRef.current = null;
    setStepDrag(null);
    setProposal(null);
    dragRef.current = null;
    resizeRef.current = null;
    setDrag(null);
    setGuide(null);
    setDeleteIds(null);
    const known = knownBlocks.current;
    if (known.sequenceId === sequence.id) {
      const added = sequence.blocks.filter((block) => !known.ids.has(block.id));
      if (added.length) {
        setMultiple(added.map((block) => block.id));
        anchor.current = added[0]?.id ?? null;
      }
    }
    knownBlocks.current = {
      sequenceId: sequence.id,
      ids: new Set(sequence.blocks.map((block) => block.id)),
    };
  }, [sequence.revision, sequence.id, sequence.blocks]);
  const dragRef = useRef<{
    id: string;
    x: number;
    start: number;
    latest: number;
    y: number;
    trackDelta: number;
  } | null>(null);
  const scale = 50 * zoom;
  const [rulerViewport, setRulerViewport] = useState({ width: 0, left: 0 });
  const contentEnd = timelineEnd(sequence);
  const displayedExtent = useRef({ sequenceId: sequence.id, end: 0 });
  const end = timelineEnd(
    sequence,
    Math.max(
      (rulerViewport.width - timelineTrackGutter) / scale,
      playheadGu,
      displayedExtent.current.sequenceId === sequence.id
        ? displayedExtent.current.end
        : 0,
    ),
  );
  // Keep exposed blank space when zooming back in, so the zoom anchor does not jump.
  useLayoutEffect(() => {
    displayedExtent.current = { sequenceId: sequence.id, end };
  }, [sequence.id, end]);
  const stops = timelineStops(sequence);
  const previous = stops.filter((gu) => gu < playheadGu).at(-1);
  const next = stops.find((gu) => gu > playheadGu);
  const contentRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const measure = () =>
      setRulerViewport((previous) => {
        const width = node.clientWidth,
          left = node.scrollLeft;
        return previous.width === width && previous.left === left
          ? previous
          : { width, left };
      });
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    node.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", measure);
    };
  }, []);
  const setAnchoredZoom = (value: number, offset?: number) => {
    const node = scrollRef.current;
    if (!node) return;
    const next = clampTimelineZoom(value);
    if (next === viewportState.current.zoom) return;
    pendingScroll.current = anchoredTimelineScroll(
      node.scrollLeft,
      viewportState.current.zoom,
      next,
      offset ?? node.clientWidth / 2,
      timelineTrackGutter,
    );
    viewportState.current.zoom = next;
    setZoom(next);
  };
  useLayoutEffect(() => {
    viewportState.current.zoom = zoom;
    if (pendingScroll.current !== null && scrollRef.current) {
      scrollRef.current.scrollLeft = pendingScroll.current;
      pendingScroll.current = null;
    }
  }, [zoom]);
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const next = clampTimelineZoom(
          viewportState.current.zoom * Math.exp(-event.deltaY * 0.002),
        );
        pendingScroll.current = anchoredTimelineScroll(
          pendingScroll.current ?? node.scrollLeft,
          viewportState.current.zoom,
          next,
          event.clientX - node.getBoundingClientRect().left,
          timelineTrackGutter,
        );
        viewportState.current.zoom = next;
        setZoom(next);
      } else if (event.shiftKey) {
        event.preventDefault();
        node.scrollLeft +=
          event.deltaX || event.deltaY * (event.deltaMode === 1 ? 16 : 1);
      }
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, []);
  const duplicate = () => {
    if (structureDisabled || selectionLocked || !chosen.length) return;
    try {
      let id = 0;
      duplicatePlayoutBlocks(sequence, chosen, () => `preview-copy-${++id}`);
      setEditError("");
      structure({
        kind: "blocks.duplicate",
        sequenceId: sequence.id,
        blockIds: chosen,
      });
    } catch {
      setEditError(
        "복사본을 넣을 빈 공간이 없습니다. 부모 범위·트랙 배치·500개 한도를 확인하세요.",
      );
    }
  };
  const validDeleteIds =
    deleteIds?.filter((id) =>
      sequence.blocks.some((block) => block.id === id),
    ) ?? [];
  const deletion = validDeleteIds.length
    ? playoutSelectedBranches(sequence, validDeleteIds)
    : [];
  const fit = (selection: boolean) => {
    const node = scrollRef.current;
    if (!node) return;
    const blocks = selection
      ? sequence.blocks.filter((block) => chosen.includes(block.id))
      : sequence.blocks;
    const start =
      selection && blocks.length
        ? Math.min(...blocks.map((block) => block.startGu))
        : 0;
    const finish =
      selection && blocks.length
        ? Math.max(...blocks.map((block) => block.startGu + block.widthGu))
        : contentEnd;
    const nextZoom = Math.max(
      0.02,
      Math.min(
        3,
        (node.clientWidth - timelineTrackGutter - 20) /
          Math.max(2, finish - start + 1) /
          50,
      ),
    );
    setZoom(nextZoom);
    requestAnimationFrame(() => {
      node.scrollLeft = start * 50 * nextZoom;
    });
  };
  const clickBlock = (id: string, extend: boolean, range: boolean) => {
    if (didDrag.current) {
      didDrag.current = false;
      return;
    }
    setSelectedEmptyGap(null);
    if (range && anchor.current) {
      const ordered = [...sequence.blocks].sort(
        (a, b) =>
          sequence.tracks.findIndex((track) => track.id === a.trackId) -
            sequence.tracks.findIndex((track) => track.id === b.trackId) ||
          a.startGu - b.startGu,
      );
      const from = ordered.findIndex((block) => block.id === anchor.current);
      const to = ordered.findIndex((block) => block.id === id);
      if (from >= 0 && to >= 0)
        setMultiple(
          ordered
            .slice(Math.min(from, to), Math.max(from, to) + 1)
            .map((block) => block.id),
        );
    } else if (extend) {
      setMultiple(
        chosen.includes(id)
          ? chosen.filter((value) => value !== id)
          : [...chosen, id],
      );
      anchor.current = id;
    } else {
      setMultiple([id]);
      select(id);
      anchor.current = id;
    }
  };
  const invalidPlacement = (placements: PlayoutPlacement[]) => {
    try {
      placePlayoutBlocks(sequence, placements);
      return false;
    } catch {
      return true;
    }
  };
  const saveResize = (
    block: PlayoutBlock,
    startGu: number,
    widthGu: number,
  ) => {
    if (disabled || (startGu === block.startGu && widthGu === block.widthGu))
      return;
    if (
      invalidPlacement([
        { blockId: block.id, startGu, widthGu, trackId: block.trackId },
      ])
    ) {
      setEditError(
        "폭을 변경할 수 없습니다. 겹침·부모 범위·최소 폭을 확인하세요.",
      );
      return;
    }
    setEditError("");
    place({
      kind: "block.place",
      sequenceId: sequence.id,
      blockId: block.id,
      startGu,
      widthGu,
      trackId: block.trackId,
    });
  };
  const finishResize = (event: PointerEvent<HTMLElement>) => {
    const resize = resizeRef.current;
    resizeRef.current = null;
    setDrag(null);
    setGuide(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    const block = sequence.blocks.find((item) => item.id === resize?.id);
    if (resize && block)
      saveResize(block, resize.latestStart, resize.latestWidth);
  };
  const seekPointer = (event: PointerEvent<HTMLElement>) => {
    const content = contentRef.current;
    if (content)
      seek(
        timelineGuAtPointer(
          event.clientX,
          content.getBoundingClientRect().left,
          scale,
          end,
        ),
      );
  };
  const startSeek = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    seekPointer(event);
  };
  const moveSeek = (event: PointerEvent<HTMLElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      seekPointer(event);
  };
  const endSeek = (event: PointerEvent<HTMLElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      seekPointer(event);
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };
  const seekKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    let gu: number;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      gu = adjacentTimelineStop(
        sequence,
        playheadGu,
        event.key === "ArrowLeft" ? -1 : 1,
        event.shiftKey ? 5 : 1,
      );
    } else if (event.key === "Home") gu = 0;
    else if (event.key === "End") gu = stops.at(-1) ?? 0;
    else return;
    event.preventDefault();
    seek(gu);
  };
  const { positions: rulerPositions } = timelineRuler(
    end,
    rulerViewport.width,
    rulerViewport.left,
    scale,
  );
  const commit = (
    block: PlayoutBlock,
    startGu: number,
    trackId = block.trackId,
  ) => {
    const ids = selectedBranches(
      sequence,
      chosen.includes(block.id) ? chosen : [block.id],
    );
    const deltaTrack =
      sequence.tracks.findIndex((track) => track.id === trackId) -
      sequence.tracks.findIndex((track) => track.id === block.trackId);
    if (disabled || (startGu === block.startGu && !deltaTrack)) return;
    try {
      batchPlace(
        moveTimelineSelection(
          sequence,
          ids,
          startGu - block.startGu,
          deltaTrack,
        ),
      );
      setEditError("");
    } catch {
      setEditError(
        "이 위치로 이동할 수 없습니다. 트랙 잠금·겹침·부모 범위·트랙 범위를 확인하세요.",
      );
    }
  };
  return (
    <Tabs asChild value={sequence.id} onValueChange={changeSequence}>
      <section
        ref={timelineRoot}
        tabIndex={-1}
        className="playout-timeline"
        aria-label={tr("시퀀스 타임라인")}
        data-editing={!!drag || !!stepDrag || !!marquee || hand || undefined}
        onClickCapture={(event) => {
          if (
            event.defaultPrevented ||
            !(event.target instanceof Element) ||
            event.target.closest(
              'input,textarea,select,[contenteditable],button:not(.playout-block):not(.playout-playhead-handle),[role="separator"],[role="tab"],[role="menu"],[role="dialog"]',
            )
          )
            return;
          const root = event.currentTarget;
          queueMicrotask(() =>
            root
              .querySelector<HTMLButtonElement>(".playout-playhead-handle")
              ?.focus({ preventScroll: true }),
          );
        }}
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            (event.target instanceof HTMLElement &&
              event.target.closest(
                "input,textarea,select,[contenteditable=true],[role=dialog],[role=menu]",
              ))
          )
            return;
          if (
            (event.ctrlKey || event.metaKey) &&
            event.key.toLowerCase() === "d"
          ) {
            event.preventDefault();
            if (!event.repeat) duplicate();
            return;
          }
          if (event.key === "Delete" || event.key === "Backspace") {
            event.preventDefault();
            if (!event.repeat && selectedEmptyGap) {
              removeEmptyGap();
            } else if (
              !event.repeat &&
              !event.shiftKey &&
              !structureDisabled &&
              !selectionLocked &&
              chosen.length
            ) {
              setDeleteIds(chosen);
            }
            return;
          }
          if (event.key === "+" || event.key === "=" || event.key === "-") {
            event.preventDefault();
            setAnchoredZoom(zoom * (event.key === "-" ? 0.8 : 1.25));
            return;
          }
          if (
            (event.ctrlKey || event.metaKey) &&
            event.key.toLowerCase() === "z"
          ) {
            event.preventDefault();
            if (!disabled) {
              if (event.shiftKey && history.canRedo) history.redo();
              else if (!event.shiftKey && history.canUndo) history.undo();
            }
            return;
          }
          if (event.key === "Escape" && selectedEmptyGap) {
            event.preventDefault();
            setSelectedEmptyGap(null);
            setMultiple([]);
            return;
          }
          if (
            event.key !== "Escape" ||
            (!dragRef.current &&
              !resizeRef.current &&
              !marqueeRef.current &&
              !stepDragRef.current)
          )
            return;
          event.preventDefault();
          didDrag.current = true;
          cancelStepDrag();
          dragRef.current = null;
          resizeRef.current = null;
          marqueeRef.current = null;
          setDrag(null);
          setGuide(null);
          setMarquee(null);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setHand(false);
            pan.current = null;
          }
        }}
      >
        {sequenceTabs}
        <TabsContent value={sequence.id} className="playout-timeline-panel">
          <div className="playout-timeline-tools">
            <div className="playout-panel-heading">
              <h2>{tr("타임라인")}</h2>
              <HintButton
                variant="quiet"
                size="icon-sm"
                aria-label={tr("타임라인 편집 도움말")}
                hint={tr(
                  "← →: 블록·HTML 스텝 경계 이동 · Shift 경계 5개 · Alt ← →: 선택 블록 이동 · Ctrl/Cmd+D: 복제 · 빈 간격 클릭 후 Delete/Shift+Delete: 빈 공간 리플 삭제 · 그래픽 선택 후 Delete: 그래픽만 삭제 · Ctrl/Cmd+휠: 확대 · Shift+휠: 가로 이동 · Space: 화면 적용 · 휠 버튼: 화면 이동 · +/-: 확대/축소 · 빈 영역 드래그: 영역 선택 · Ctrl/Cmd 클릭: 선택 추가 · Shift 클릭: 범위 선택 · 부모 이동: 자식 포함 · Alt ↑ ↓ 트랙 · 드래그 중 Alt: 자석 정렬만 해제 · 정수 칸·단계 분할선: 항상 그리드 맞춤 · Esc: 취소",
                )}
              >
                <CircleHelp aria-hidden="true" />
              </HintButton>
              {additionSlot}
              {markerSlot}
              <HintButton
                variant="quiet"
                size="icon-sm"
                aria-label={tr("선택 블록 복제")}
                disabled={
                  structureDisabled || selectionLocked || !chosen.length
                }
                reason={
                  structureDisabled && !disabled
                    ? tr("미적용 입력을 먼저 저장하거나 취소하세요.")
                    : null
                }
                hint={tr(
                  "Ctrl/Cmd+D · 하위 블록 포함 · 뒤쪽 빈 공간에 독립 복사본 생성",
                )}
                onClick={duplicate}
              >
                <Copy aria-hidden="true" />
              </HintButton>
              <HintButton
                variant="quiet"
                size="icon-sm"
                aria-label={tr("선택 블록 삭제")}
                disabled={
                  structureDisabled || selectionLocked || !chosen.length
                }
                reason={
                  structureDisabled && !disabled
                    ? tr("미적용 입력을 먼저 저장하거나 취소하세요.")
                    : null
                }
                hint={tr("Delete · 하위 블록 포함 · 빈 공간 유지")}
                onClick={() => {
                  setDeleteIds(chosen);
                }}
              >
                <Trash2 aria-hidden="true" />
              </HintButton>
              <HintButton
                variant="quiet"
                size="icon-sm"
                aria-label={tr("리플 삭제")}
                disabled={structureDisabled || !!rippleReview.reason}
                reason={
                  structureDisabled
                    ? tr("현재 편집을 마치거나 편집 권한을 확인하세요.")
                    : rippleReview.reason
                }
                hint={tr(
                  "선택한 빈 공간을 없애고 같은 트랙의 뒤쪽 그래픽과 하위를 그 폭만큼 당깁니다. Delete/Shift+Delete · 실행 취소 가능",
                )}
                onClick={removeEmptyGap}
              >
                <FoldHorizontal aria-hidden="true" />
              </HintButton>
              <HintButton
                variant="quiet"
                size="icon-sm"
                aria-label={tr("현재 위치 한 칸 띄우기")}
                disabled={structureDisabled || !!gap.reason}
                reason={
                  structureDisabled
                    ? tr("미적용 입력을 먼저 저장하거나 취소하세요.")
                    : gap.reason
                }
                hint={tr(
                  "맞붙은 경계에서 같은 트랙·같은 부모의 뒤쪽 그래픽을 하위와 함께 1 GU 밀어 빈 칸을 만듭니다. 실행 취소로 복구할 수 있습니다.",
                )}
                onClick={() => {
                  if (!structureDisabled && gap.placements.length)
                    batchPlace(gap.placements);
                }}
              >
                <UnfoldHorizontal aria-hidden="true" />
              </HintButton>
              <HintButton
                variant="quiet"
                size="icon-sm"
                aria-label={tr("타임라인 전체 맞춤")}
                hint={tr("전체 배치 범위를 작업 폭에 맞춥니다.")}
                onClick={() => fit(false)}
              >
                <Expand aria-hidden="true" />
              </HintButton>
              <HintButton
                variant="quiet"
                size="icon-sm"
                aria-label={tr("타임라인 선택 맞춤")}
                disabled={!chosen.length}
                reason={!chosen.length ? tr("그래픽을 선택하세요.") : null}
                onClick={() => fit(true)}
              >
                <LocateFixed aria-hidden="true" />
              </HintButton>
              <HintButton
                variant="quiet"
                size="icon-sm"
                aria-label={tr("배치 실행 취소")}
                hint={tr("배치·복제·삭제 되돌리기 · Ctrl/Cmd+Z")}
                disabled={disabled || !history.canUndo}
                reason={
                  !history.canUndo
                    ? tr(
                        "되돌릴 편집이 없습니다. 다른 저장본을 확인하면 이력이 초기화됩니다.",
                      )
                    : null
                }
                onClick={history.undo}
              >
                <Undo2 aria-hidden="true" />
              </HintButton>
              <HintButton
                variant="quiet"
                size="icon-sm"
                aria-label={tr("배치 다시 실행")}
                disabled={disabled || !history.canRedo}
                reason={
                  !history.canRedo ? tr("다시 실행할 편집이 없습니다.") : null
                }
                onClick={history.redo}
              >
                <Redo2 aria-hidden="true" />
              </HintButton>
              <HintButton
                variant="quiet"
                size="icon-sm"
                aria-label={tr("선택 블록 편집")}
                disabled={disabled || !chosen.length}
                hint={tr("다중 선택·함께 이동·간격 닫기")}
                onClick={() => {
                  setProposal(null);
                  setEditError("");
                  setEditOpen(true);
                }}
              >
                <SlidersHorizontal aria-hidden="true" />
              </HintButton>
              <label className="playout-zoom">
                <span className="sr-only">{tr("타임라인 확대")}</span>
                <input
                  type="range"
                  aria-label={tr("타임라인 확대")}
                  min="0.02"
                  max="3"
                  step="0.01"
                  value={zoom}
                  aria-valuetext={`${Math.round(zoom * 100)}%`}
                  onChange={(event) =>
                    setAnchoredZoom(Number(event.target.value))
                  }
                />
                <output>{Math.round(zoom * 100)}%</output>
              </label>
            </div>
            <fieldset
              className="playout-position-toolbar"
              aria-label={tr("미리보기 위치 이동")}
            >
              <span className="playout-position-label">{tr("PVW 위치")}</span>
              <Button
                variant="quiet"
                size="icon-sm"
                aria-label={tr("미리보기 처음으로")}
                title={tr("처음으로")}
                disabled={playheadGu === 0}
                onClick={() => seek(0)}
              >
                <SkipBack aria-hidden="true" />
              </Button>
              <Button
                variant="quiet"
                size="icon-sm"
                aria-label={tr("미리보기 이전 위치")}
                title={tr("이전 그래픽·단계")}
                disabled={previous === undefined}
                onClick={() => previous !== undefined && seek(previous)}
              >
                <StepBack aria-hidden="true" />
              </Button>
              <label
                className="playout-position-input"
                htmlFor="playout-preview-gu"
              >
                <span className="sr-only">{tr("미리보기 위치")}</span>
                <Input
                  id="playout-preview-gu"
                  type="number"
                  aria-label={tr("미리보기 위치")}
                  min={0}
                  max={100_000}
                  step={1}
                  value={playheadGu}
                  onChange={(event) => {
                    if (event.target.value !== "")
                      seek(Number(event.target.value));
                  }}
                />
              </label>
              <Button
                variant="quiet"
                size="icon-sm"
                aria-label={tr("미리보기 다음 위치")}
                title={tr("다음 그래픽·단계")}
                disabled={next === undefined}
                onClick={() => next !== undefined && seek(next)}
              >
                <StepForward aria-hidden="true" />
              </Button>
              <Button
                variant="quiet"
                size="icon-sm"
                aria-label={tr("미리보기 마지막 위치")}
                title={tr("마지막 그래픽·단계")}
                disabled={playheadGu === (stops.at(-1) ?? 0)}
                onClick={() => seek(stops.at(-1) ?? 0)}
              >
                <SkipForward aria-hidden="true" />
              </Button>
              <Button
                variant="quiet"
                size="sm"
                aria-label={tr("playhead 위치 보기")}
                title={tr("현재 위치로 타임라인 스크롤")}
                onClick={() =>
                  scrollRef.current?.scrollTo({
                    left: Math.max(0, playheadGu * scale - 120),
                    behavior: "smooth",
                  })
                }
              >
                <LocateFixed aria-hidden="true" />
                {tr(" 현재 위치")}
              </Button>
            </fieldset>
            {timingBlock && (
              <BlockMotionTiming
                block={timingBlock}
                sequenceId={sequence.id}
                disabled={disabled || lockedTracks.has(timingBlock.trackId)}
                change={transition}
              />
            )}
            {followSlot}
            {(drag || chosen.length > 0 || selectedEmptyGap) && (
              <span className="playout-edit-readout" role="status">
                {drag
                  ? `${drag.start}${drag.width !== undefined ? ` · 폭 ${drag.width}` : ` · ${dragIds.current.length}개 이동`} ${drag.invalid ? "· 배치 불가" : ""}`
                  : selectedEmptyGap
                    ? tr("빈 공간 {{value0}}칸 선택", {
                        value0:
                          selectedEmptyGap.endGu - selectedEmptyGap.startGu,
                      })
                    : tr("{{value0}}개 선택", { value0: chosen.length })}
              </span>
            )}
          </div>
          {executionSlot && (
            <div className="playout-timeline-context">{executionSlot}</div>
          )}
          {editError && !editOpen && (
            <p className="playout-next-action" role="alert">
              {editError}
            </p>
          )}
          <div
            className="playout-timeline-scroll"
            ref={scrollRef}
            data-hand={hand || undefined}
            onClickCapture={(event) => {
              if (didPan.current) {
                event.preventDefault();
                event.stopPropagation();
                didPan.current = false;
              }
            }}
            onPointerDownCapture={(event) => {
              didPan.current = false;
              if (event.button !== 1) return;
              setHand(true);
              event.preventDefault();
              event.stopPropagation();
              pan.current = {
                x: event.clientX,
                y: event.clientY,
                left: event.currentTarget.scrollLeft,
                top: event.currentTarget.scrollTop,
              };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMoveCapture={(event) => {
              if (!pan.current) return;
              if (
                Math.abs(event.clientX - pan.current.x) > 3 ||
                Math.abs(event.clientY - pan.current.y) > 3
              )
                didPan.current = true;
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.scrollLeft =
                pan.current.left + pan.current.x - event.clientX;
              event.currentTarget.scrollTop =
                pan.current.top + pan.current.y - event.clientY;
            }}
            onPointerUpCapture={(event) => {
              if (pan.current) {
                event.stopPropagation();
                pan.current = null;
                setHand(false);
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
            }}
            onPointerCancel={() => {
              pan.current = null;
              setHand(false);
            }}
            onLostPointerCapture={() => {
              pan.current = null;
            }}
            onAuxClick={(event) => {
              if (event.button === 1) event.preventDefault();
            }}
          >
            <div
              className="playout-timeline-content"
              ref={contentRef}
              onPointerDown={(event) => {
                if (
                  event.button !== 0 ||
                  hand ||
                  !(event.target instanceof HTMLElement) ||
                  !event.target.matches(
                    ".playout-track-body,.playout-timeline-content,.playout-timeline-gap",
                  )
                )
                  return;
                const rect = event.currentTarget.getBoundingClientRect();
                const trackId =
                  event.target.closest<HTMLElement>(".playout-track")?.dataset
                    .trackId;
                const at =
                  (event.clientX - rect.left - timelineTrackGutter) / scale;
                const empty = emptyGaps.find(
                  (item) =>
                    item.trackId === trackId &&
                    item.startGu <= at &&
                    at < item.endGu,
                );
                setSelectedEmptyGap(null);
                marqueeRef.current = {
                  gap: empty,
                  moved: false,
                  x: event.clientX - rect.left,
                  y: event.clientY - rect.top,
                  ids:
                    event.ctrlKey || event.metaKey || event.shiftKey
                      ? chosen
                      : [],
                };
                setMultiple(marqueeRef.current.ids);
                event.currentTarget.setPointerCapture(event.pointerId);
                event.currentTarget.focus({ preventScroll: true });
              }}
              tabIndex={-1}
              onPointerMove={(event) => {
                const start = marqueeRef.current;
                if (!start) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const x = event.clientX - rect.left,
                  y = event.clientY - rect.top;
                const box = {
                  x: Math.min(start.x, x),
                  y: Math.min(start.y, y),
                  width: Math.abs(x - start.x),
                  height: Math.abs(y - start.y),
                };
                if (!start.moved && box.width <= 3 && box.height <= 3) return;
                start.moved = true;
                setMarquee(box);
                const ids = [
                  ...event.currentTarget.querySelectorAll<HTMLElement>(
                    ".playout-block-shell",
                  ),
                ]
                  .filter((element) => {
                    const block = element.getBoundingClientRect();
                    return (
                      block.right > rect.left + box.x &&
                      block.left < rect.left + box.x + box.width &&
                      block.bottom > rect.top + box.y &&
                      block.top < rect.top + box.y + box.height
                    );
                  })
                  .map((element) => element.dataset.blockId as string);
                setMultiple([...new Set([...start.ids, ...ids])]);
              }}
              onPointerUp={(event) => {
                const start = marqueeRef.current;
                if (!start) return;
                if (!start.moved && start.gap) selectEmptyGap(start.gap);
                marqueeRef.current = null;
                setMarquee(null);
                event.currentTarget.releasePointerCapture(event.pointerId);
              }}
              onPointerCancel={() => {
                marqueeRef.current = null;
                setMarquee(null);
              }}
              onLostPointerCapture={() => {
                marqueeRef.current = null;
                setMarquee(null);
              }}
              style={
                {
                  width: end * scale + timelineTrackGutter,
                  minWidth: "100%",
                  "--timeline-gutter": `${timelineTrackGutter}px`,
                  "--timeline-cell": `${scale}px`,
                } as CSSProperties
              }
            >
              {guide !== null && (
                <div
                  className="playout-snap-guide"
                  style={{ left: timelineTrackGutter + guide * scale }}
                />
              )}
              {marquee && (
                <div
                  className="playout-selection-box"
                  style={{
                    left: marquee.x,
                    top: marquee.y,
                    width: marquee.width,
                    height: marquee.height,
                  }}
                />
              )}
              {sharedPlayheadGu !== null && sharedPlayheadGu !== undefined && (
                <div
                  className="playout-shared-playhead"
                  data-gu={sharedPlayheadGu}
                  style={{
                    left: timelineTrackGutter + sharedPlayheadGu * scale,
                  }}
                >
                  <span>{tr("메인")}</span>
                </div>
              )}
              <div
                className="playout-playhead"
                data-gu={playheadGu}
                style={{ left: timelineTrackGutter + playheadGu * scale }}
              >
                <button
                  type="button"
                  className="playout-playhead-handle"
                  aria-label={tr("미리보기 playhead")}
                  title={tr("PVW {{value0}} · 드래그로 위치 이동", {
                    value0: playheadGu,
                  })}
                  onPointerDown={startSeek}
                  onPointerMove={moveSeek}
                  onPointerUp={endSeek}
                  onKeyDown={seekKey}
                >
                  <span className="sr-only">{playheadGu}</span>
                </button>
              </div>
              <div className="playout-timeline-ruler">
                {sequence.markers?.map((marker) => (
                  <button
                    type="button"
                    key={marker.id}
                    className="playout-marker-pin"
                    aria-label={tr("{{value0}} {{value1}}로 이동", {
                      value0: marker.label,
                      value1: marker.gu,
                    })}
                    onClick={() => seek(marker.gu)}
                    style={{
                      left: timelineTrackGutter + marker.gu * scale,
                      color: marker.color,
                    }}
                    title={`${marker.label} · ${marker.gu}`}
                  >
                    ◆
                  </button>
                ))}
                <div
                  className="playout-ruler"
                  role="slider"
                  tabIndex={0}
                  aria-label={tr("타임라인 미리보기 위치")}
                  aria-valuemin={0}
                  aria-valuemax={end}
                  aria-valuenow={playheadGu}
                  aria-valuetext={`PVW ${playheadGu}`}
                  aria-orientation="horizontal"
                  onPointerDown={startSeek}
                  onPointerMove={moveSeek}
                  onPointerUp={endSeek}
                  onKeyDown={seekKey}
                >
                  {sequence.range?.inGu !== null &&
                    sequence.range?.inGu !== undefined && (
                      <b
                        className="playout-range-in"
                        style={{
                          left:
                            timelineTrackGutter + sequence.range.inGu * scale,
                        }}
                        title={tr("구간 IN")}
                      >
                        I
                      </b>
                    )}
                  {sequence.range?.outGu !== null &&
                    sequence.range?.outGu !== undefined && (
                      <b
                        className="playout-range-out"
                        style={{
                          left:
                            timelineTrackGutter + sequence.range.outGu * scale,
                        }}
                        title={tr("구간 OUT")}
                      >
                        O
                      </b>
                    )}
                  <span className="playout-ruler-position" aria-hidden="true">
                    GU {playheadGu}
                  </span>
                  {rulerPositions.map((gu) => (
                    <i
                      key={gu}
                      data-gu={gu}
                      style={{ left: timelineTrackGutter + gu * scale }}
                    >
                      <span>{gu}</span>
                    </i>
                  ))}
                </div>
              </div>
              {sequence.tracks.map((track, ti) => (
                <div
                  key={track.id}
                  className="playout-track"
                  data-track-id={track.id}
                  data-locked={!!track.locked}
                  data-hidden={!!track.hidden}
                  data-drop-target={
                    !!dragRef.current &&
                    sequence.tracks.findIndex(
                      (item) =>
                        item.id ===
                        sequence.blocks.find((block) => block.id === drag?.id)
                          ?.trackId,
                    ) +
                      (drag?.trackDelta ?? 0) ===
                      ti
                  }
                >
                  <div
                    className="playout-track-title"
                    onPointerDown={(event) => event.stopPropagation()}
                  >
                    <span title={track.title}>{track.title}</span>
                    <div className="playout-track-actions">
                      <HintButton
                        variant="quiet"
                        size="icon-xs"
                        aria-label={tr("{{value0}} 잠금", {
                          value0: track.title,
                        })}
                        aria-pressed={!!track.locked}
                        disabled={trackDisabled}
                        reason={
                          trackDisabled && !disabled
                            ? tr("미적용 입력을 먼저 저장하거나 버리세요.")
                            : null
                        }
                        hint={
                          track.locked
                            ? tr("편집 잠금 해제 · 송출에는 영향 없음")
                            : tr("트랙 편집 잠금 · 이동·삭제·내용 변경 방지")
                        }
                        onClick={() =>
                          trackChange({
                            kind: "track.lock",
                            sequenceId: sequence.id,
                            trackId: track.id,
                            locked: !track.locked,
                          })
                        }
                      >
                        {track.locked ? (
                          <LockKeyhole aria-hidden="true" />
                        ) : (
                          <UnlockKeyhole aria-hidden="true" />
                        )}
                      </HintButton>
                      <HintButton
                        variant="quiet"
                        size="icon-xs"
                        aria-label={tr("{{value0}} 숨김", {
                          value0: track.title,
                        })}
                        aria-pressed={!!track.hidden}
                        disabled={trackDisabled}
                        reason={
                          trackDisabled && !disabled
                            ? tr("미적용 입력을 먼저 저장하거나 버리세요.")
                            : null
                        }
                        hint={
                          track.hidden
                            ? tr("트랙 표시 · PVW에 포함, Space로 송출 반영")
                            : tr(
                                "트랙 숨김 · PVW에서 제외, Space로 현재 출력 OUT",
                              )
                        }
                        onClick={() =>
                          trackChange({
                            kind: "track.visibility",
                            sequenceId: sequence.id,
                            trackId: track.id,
                            hidden: !track.hidden,
                          })
                        }
                      >
                        {track.hidden ? (
                          <EyeOff aria-hidden="true" />
                        ) : (
                          <Eye aria-hidden="true" />
                        )}
                      </HintButton>
                    </div>
                  </div>
                  <div className="playout-track-body">
                    {emptyGaps
                      .filter((empty) => empty.trackId === track.id)
                      .map((empty) => (
                        <button
                          type="button"
                          key={`${empty.leftBlockId}:${empty.rightBlockId}`}
                          className="playout-timeline-gap"
                          data-gap-start={empty.startGu}
                          data-gap-end={empty.endGu}
                          data-selected={
                            selectedEmptyGap?.trackId === empty.trackId &&
                            selectedEmptyGap.startGu === empty.startGu
                          }
                          aria-pressed={
                            selectedEmptyGap?.trackId === empty.trackId &&
                            selectedEmptyGap.startGu === empty.startGu
                          }
                          aria-label={tr(
                            "{{value0}} 빈 공간 {{value1}}–{{value2}} · {{value3}}칸",
                            {
                              value0: track.title,
                              value1: empty.startGu,
                              value2: empty.endGu,
                              value3: empty.endGu - empty.startGu,
                            },
                          )}
                          title={tr(
                            "빈 공간 선택 · Delete로 뒤쪽 그래픽 당기기",
                          )}
                          style={{
                            left: empty.startGu * scale,
                            width: (empty.endGu - empty.startGu) * scale,
                          }}
                          onClick={(event) => {
                            if (event.detail === 0) selectEmptyGap(empty);
                          }}
                        >
                          <span className="playout-timeline-gap-label">
                            {tr("{{value0}}칸", {
                              value0: empty.endGu - empty.startGu,
                            })}
                          </span>
                        </button>
                      ))}
                    {sequence.blocks
                      .filter((b) => b.trackId === track.id)
                      .map((block) => {
                        const blockDisabled = disabled || !!track.locked;
                        return (
                          <div
                            key={block.id}
                            className="playout-block-shell"
                            data-block-id={block.id}
                            data-invalid={
                              !!drag?.invalid &&
                              (drag.id === block.id ||
                                (!!dragRef.current &&
                                  dragIds.current.includes(block.id)))
                            }
                            style={{
                              transform:
                                dragRef.current &&
                                dragIds.current.includes(block.id)
                                  ? `translateY(${(drag?.trackDelta ?? 0) * (contentRef.current?.querySelector(".playout-track")?.getBoundingClientRect().height ?? 58)}px)`
                                  : undefined,
                              zIndex:
                                dragRef.current &&
                                dragIds.current.includes(block.id)
                                  ? 5
                                  : undefined,
                              left:
                                (drag?.id === block.id
                                  ? drag.start
                                  : drag &&
                                      dragIds.current.includes(block.id) &&
                                      dragRef.current
                                    ? block.startGu +
                                      drag.start -
                                      dragRef.current.start
                                    : block.startGu) * scale,
                              width: Math.max(
                                8,
                                (drag?.id === block.id
                                  ? (drag.width ?? block.widthGu)
                                  : block.widthGu) * scale,
                              ),
                            }}
                          >
                            <Button
                              variant="outline"
                              type="button"
                              className="playout-block"
                              data-selected={chosen.includes(block.id)}
                              data-pvw={
                                !track.hidden &&
                                playheadGu >= block.startGu &&
                                playheadGu < block.startGu + block.widthGu
                              }
                              data-active={activeBlockIds.includes(block.id)}
                              data-aired={
                                airedBlockIds.includes(block.id) &&
                                !activeBlockIds.includes(block.id)
                              }
                              data-steps={block.steps.length > 0}
                              data-hold={sequence.blocks.some(
                                (b) => b.parentBlockId === block.id,
                              )}
                              aria-label={tr("타임라인 {{value0}}", {
                                value0: block.usage.title,
                              })}
                              aria-pressed={chosen.includes(block.id)}
                              title={`${block.usage.title} · ${block.startGu}–${block.startGu + block.widthGu}${activeBlockIds.includes(block.id) ? " · PGM" : airedBlockIds.includes(block.id) ? " · 송출 완료 · 다시 송출 가능" : ""}`}
                              onClick={(event) =>
                                clickBlock(
                                  block.id,
                                  event.ctrlKey || event.metaKey,
                                  event.shiftKey,
                                )
                              }
                              onPointerDown={(e) => {
                                didDrag.current = false;
                                setEditError("");
                                if (e.ctrlKey || e.metaKey || e.shiftKey)
                                  return;
                                if (!chosen.includes(block.id)) {
                                  selectForEdit(block.id);
                                  setEditError("");
                                  setMultiple([block.id]);
                                }
                                anchor.current = block.id;
                                if (blockDisabled || e.button !== 0) return;
                                didDrag.current = false;
                                dragIds.current = selectedBranches(
                                  sequence,
                                  chosen.includes(block.id)
                                    ? chosen
                                    : [block.id],
                                );
                                dragRef.current = {
                                  id: block.id,
                                  x: e.clientX,
                                  start: block.startGu,
                                  latest: block.startGu,
                                  y: e.clientY,
                                  trackDelta: 0,
                                };
                                e.currentTarget.setPointerCapture(e.pointerId);
                              }}
                              onPointerMove={(e) => {
                                const d = dragRef.current;
                                if (!d || d.id !== block.id) return;
                                const raw = (e.clientX - d.x) / scale;
                                const snapped = !e.altKey
                                  ? snapTimelineDelta(
                                      sequence,
                                      dragIds.current,
                                      raw,
                                      scale,
                                      playheadGu,
                                    )
                                  : { delta: Math.round(raw), guide: null };
                                d.latest = d.start + snapped.delta;
                                const rows = [
                                  ...(contentRef.current?.querySelectorAll<HTMLElement>(
                                    ".playout-track",
                                  ) ?? []),
                                ];
                                const target = rows.findIndex((row) => {
                                  const r = row.getBoundingClientRect();
                                  return (
                                    e.clientY >= r.top && e.clientY < r.bottom
                                  );
                                });
                                d.trackDelta =
                                  target < 0 ? d.trackDelta : target - ti;
                                if (
                                  Math.abs(e.clientX - d.x) > 3 ||
                                  Math.abs(e.clientY - d.y) > 3
                                )
                                  didDrag.current = true;
                                let invalid = false;
                                try {
                                  moveTimelineSelection(
                                    sequence,
                                    dragIds.current,
                                    snapped.delta,
                                    d.trackDelta,
                                  );
                                } catch {
                                  invalid = true;
                                }
                                setGuide(snapped.guide);
                                setDrag({
                                  id: d.id,
                                  start: d.latest,
                                  trackDelta: d.trackDelta,
                                  invalid,
                                });
                              }}
                              onPointerUp={(e) => {
                                const d = dragRef.current;
                                dragRef.current = null;
                                setDrag(null);
                                if (
                                  e.currentTarget.hasPointerCapture(e.pointerId)
                                )
                                  e.currentTarget.releasePointerCapture(
                                    e.pointerId,
                                  );
                                setGuide(null);
                                if (d && didDrag.current) {
                                  const target =
                                    sequence.tracks[ti + d.trackDelta];
                                  if (target)
                                    commit(block, d.latest, target.id);
                                  else
                                    setEditError(
                                      "트랙 범위를 벗어나 이동할 수 없습니다.",
                                    );
                                }
                              }}
                              onPointerCancel={() => {
                                dragRef.current = null;
                                setDrag(null);
                                setGuide(null);
                              }}
                              onLostPointerCapture={() => {
                                dragRef.current = null;
                                setDrag(null);
                                setGuide(null);
                              }}
                              onKeyDown={(e) => {
                                if (
                                  (e.ctrlKey || e.metaKey) &&
                                  e.key.toLowerCase() === "z" &&
                                  !e.nativeEvent.isComposing
                                ) {
                                  e.preventDefault();
                                  if (!blockDisabled) {
                                    if (e.shiftKey && history.canRedo)
                                      history.redo();
                                    else if (!e.shiftKey && history.canUndo)
                                      history.undo();
                                  }
                                  return;
                                }
                                if (
                                  blockDisabled ||
                                  e.nativeEvent.isComposing ||
                                  e.repeat
                                )
                                  return;
                                if (
                                  e.key === "ArrowLeft" ||
                                  e.key === "ArrowRight"
                                ) {
                                  e.preventDefault();
                                  commit(
                                    block,
                                    Math.max(
                                      0,
                                      block.startGu +
                                        (e.key === "ArrowLeft" ? -1 : 1) *
                                          (e.shiftKey ? 5 : 1),
                                    ),
                                  );
                                } else if (
                                  e.altKey &&
                                  (e.key === "ArrowUp" || e.key === "ArrowDown")
                                ) {
                                  e.preventDefault();
                                  const target =
                                    sequence.tracks[
                                      ti + (e.key === "ArrowUp" ? -1 : 1)
                                    ];
                                  if (target)
                                    commit(block, block.startGu, target.id);
                                }
                              }}
                            >
                              <strong>
                                {projectTitle.trim() &&
                                block.usage.title.startsWith(
                                  `${projectTitle.trim()} `,
                                )
                                  ? block.usage.title
                                      .slice(projectTitle.trim().length)
                                      .trim() || block.usage.title
                                  : block.usage.title}
                              </strong>
                              {activeBlockIds.includes(block.id) && (
                                <span className="playout-block-pgm">PGM</span>
                              )}
                              {!activeBlockIds.includes(block.id) &&
                                airedBlockIds.includes(block.id) && (
                                  <span className="playout-block-pgm">
                                    {tr("송출 완료")}
                                  </span>
                                )}
                              {block.steps.length > 0 && (
                                <span
                                  className="playout-step-cells"
                                  role="img"
                                  aria-label={tr(
                                    "{{value0}}단계 · 분할선 드래그로 위치 조절",
                                    { value0: block.steps.length },
                                  )}
                                >
                                  {playoutStepCells(
                                    block.steps,
                                    stepDrag?.id === block.id
                                      ? stepDrag.boundaries
                                      : block.stepBoundariesGu,
                                    drag?.id === block.id
                                      ? (drag.width ?? block.widthGu)
                                      : block.widthGu,
                                  ).map((step, index) => (
                                    <span
                                      key={step.id}
                                      style={{
                                        left: step.offsetGu * scale,
                                        width: step.widthGu * scale,
                                      }}
                                      title={`${index + 1}. ${step.label} · ${step.widthGu}`}
                                    >
                                      {index + 1}. {step.label}
                                    </span>
                                  ))}
                                </span>
                              )}
                            </Button>
                            {playoutStepCells(
                              block.steps,
                              stepDrag?.id === block.id
                                ? stepDrag.boundaries
                                : block.stepBoundariesGu,
                              block.widthGu,
                            )
                              .slice(1)
                              .map((cell, index) => {
                                const initial = playoutStepCells(
                                  block.steps,
                                  block.stepBoundariesGu,
                                )
                                  .slice(1)
                                  .map((value) => value.offsetGu);
                                const min = (initial[index - 1] ?? 0) + 1;
                                const max =
                                  (initial[index + 1] ?? block.widthGu) - 1;
                                return (
                                  <button
                                    key={cell.id}
                                    type="button"
                                    role="slider"
                                    className="playout-step-divider"
                                    aria-label={tr(
                                      "{{value0}} {{value1}} 시작 분할선",
                                      {
                                        value0: block.usage.title,
                                        value1: cell.label,
                                      },
                                    )}
                                    aria-orientation="horizontal"
                                    aria-valuemin={block.startGu + min}
                                    aria-valuemax={block.startGu + max}
                                    aria-valuenow={
                                      block.startGu + cell.offsetGu
                                    }
                                    aria-valuetext={`${block.startGu + cell.offsetGu} · ${index + 2}단계`}
                                    title={tr(
                                      "{{value0}} · {{value1}} · 드래그 또는 ← → · Esc 취소",
                                      {
                                        value0: cell.label,
                                        value1: block.startGu + cell.offsetGu,
                                      },
                                    )}
                                    disabled={blockDisabled}
                                    style={{ left: cell.offsetGu * scale }}
                                    onClick={(event) => event.stopPropagation()}
                                    onPointerDown={(event) => {
                                      if (event.button !== 0 || blockDisabled)
                                        return;
                                      event.preventDefault();
                                      event.stopPropagation();
                                      event.currentTarget.focus();
                                      selectForEdit(block.id);
                                      setMultiple([block.id]);
                                      setEditError("");
                                      stepDragRef.current = {
                                        id: block.id,
                                        index,
                                        x: event.clientX,
                                        initial,
                                        latest: initial,
                                      };
                                      setStepDrag({
                                        id: block.id,
                                        boundaries: initial,
                                      });
                                      event.currentTarget.setPointerCapture(
                                        event.pointerId,
                                      );
                                    }}
                                    onPointerMove={(event) => {
                                      const value = stepDragRef.current;
                                      if (
                                        !value ||
                                        value.id !== block.id ||
                                        value.index !== index
                                      )
                                        return;
                                      const at = Math.max(
                                        min,
                                        Math.min(
                                          max,
                                          (value.initial[index] ?? 0) +
                                            Math.round(
                                              (event.clientX - value.x) / scale,
                                            ),
                                        ),
                                      );
                                      value.latest = value.initial.map(
                                        (offset, i) =>
                                          i === index ? at : offset,
                                      );
                                      setStepDrag({
                                        id: block.id,
                                        boundaries: value.latest,
                                      });
                                    }}
                                    onPointerUp={(event) => {
                                      const value = stepDragRef.current;
                                      cancelStepDrag();
                                      if (
                                        event.currentTarget.hasPointerCapture(
                                          event.pointerId,
                                        )
                                      )
                                        event.currentTarget.releasePointerCapture(
                                          event.pointerId,
                                        );
                                      if (value && !blockDisabled)
                                        saveStepBoundaries(block, value.latest);
                                    }}
                                    onPointerCancel={cancelStepDrag}
                                    onLostPointerCapture={cancelStepDrag}
                                    onKeyDown={(event) => {
                                      if (
                                        blockDisabled ||
                                        event.nativeEvent.isComposing ||
                                        event.repeat ||
                                        event.ctrlKey ||
                                        event.metaKey ||
                                        event.altKey ||
                                        stepDragRef.current
                                      )
                                        return;
                                      if (
                                        ![
                                          "ArrowLeft",
                                          "ArrowRight",
                                          "Home",
                                          "End",
                                        ].includes(event.key)
                                      )
                                        return;
                                      event.preventDefault();
                                      event.stopPropagation();
                                      const at =
                                        event.key === "Home"
                                          ? min
                                          : event.key === "End"
                                            ? max
                                            : Math.max(
                                                min,
                                                Math.min(
                                                  max,
                                                  cell.offsetGu +
                                                    (event.key === "ArrowLeft"
                                                      ? -1
                                                      : 1),
                                                ),
                                              );
                                      saveStepBoundaries(
                                        block,
                                        initial.map((offset, i) =>
                                          i === index ? at : offset,
                                        ),
                                      );
                                    }}
                                  />
                                );
                              })}
                            {(["start", "end"] as const).map((edge) => (
                              <button
                                key={edge}
                                type="button"
                                className={`playout-resize-handle playout-resize-${edge}`}
                                disabled={blockDisabled}
                                aria-label={tr(
                                  "{{value0}} {{value1}} 폭 조절",
                                  {
                                    value0: block.usage.title,
                                    value1:
                                      edge === "start" ? tr("시작") : tr("끝"),
                                  },
                                )}
                                title={tr(
                                  "블록 폭 조절 · 그래픽 재생 시간은 유지",
                                )}
                                onPointerDown={(event) => {
                                  if (event.button !== 0 || blockDisabled)
                                    return;
                                  event.preventDefault();
                                  selectForEdit(block.id);
                                  setEditError("");
                                  setMultiple([block.id]);
                                  event.currentTarget.setPointerCapture(
                                    event.pointerId,
                                  );
                                  resizeRef.current = {
                                    id: block.id,
                                    edge,
                                    x: event.clientX,
                                    start: block.startGu,
                                    width: block.widthGu,
                                    latestStart: block.startGu,
                                    latestWidth: block.widthGu,
                                  };
                                }}
                                onPointerMove={(event) => {
                                  const value = resizeRef.current;
                                  if (!value || value.id !== block.id) return;
                                  const raw = (event.clientX - value.x) / scale;
                                  const snapped = !event.altKey
                                    ? snapTimelineDelta(
                                        sequence,
                                        [block.id],
                                        raw,
                                        scale,
                                        playheadGu,
                                        edge,
                                      )
                                    : { delta: Math.round(raw), guide: null };
                                  const delta = snapped.delta,
                                    min = minimumPlayoutWidth(
                                      block.steps,
                                      block.stepBoundariesGu,
                                    );
                                  value.latestStart =
                                    edge === "start"
                                      ? Math.max(
                                          0,
                                          Math.min(
                                            value.start + value.width - min,
                                            value.start + delta,
                                          ),
                                        )
                                      : value.start;
                                  value.latestWidth =
                                    edge === "start"
                                      ? value.start +
                                        value.width -
                                        value.latestStart
                                      : Math.min(
                                          100000 - value.start,
                                          Math.max(min, value.width + delta),
                                        );
                                  const actualEdge =
                                    edge === "start"
                                      ? value.latestStart
                                      : value.latestStart + value.latestWidth;
                                  setGuide(
                                    actualEdge === snapped.guide
                                      ? snapped.guide
                                      : null,
                                  );
                                  setDrag({
                                    id: block.id,
                                    start: value.latestStart,
                                    width: value.latestWidth,
                                    invalid: invalidPlacement([
                                      {
                                        blockId: block.id,
                                        startGu: value.latestStart,
                                        widthGu: value.latestWidth,
                                        trackId: block.trackId,
                                      },
                                    ]),
                                  });
                                }}
                                onPointerUp={finishResize}
                                onPointerCancel={() => {
                                  resizeRef.current = null;
                                  setDrag(null);
                                  setGuide(null);
                                }}
                                onLostPointerCapture={() => {
                                  resizeRef.current = null;
                                  setDrag(null);
                                  setGuide(null);
                                }}
                                onKeyDown={(event) => {
                                  if (
                                    blockDisabled ||
                                    event.nativeEvent.isComposing ||
                                    event.repeat ||
                                    !["ArrowLeft", "ArrowRight"].includes(
                                      event.key,
                                    )
                                  )
                                    return;
                                  event.preventDefault();
                                  const delta =
                                      (event.key === "ArrowLeft" ? -1 : 1) *
                                      (event.shiftKey ? 5 : 1),
                                    startGu =
                                      edge === "start"
                                        ? Math.max(0, block.startGu + delta)
                                        : block.startGu,
                                    widthGu =
                                      edge === "start"
                                        ? block.widthGu +
                                          block.startGu -
                                          startGu
                                        : block.widthGu + delta;
                                  if (
                                    widthGu >=
                                      minimumPlayoutWidth(
                                        block.steps,
                                        block.stepBoundariesGu,
                                      ) &&
                                    startGu + widthGu <= 100000
                                  )
                                    saveResize(block, startGu, widthGu);
                                }}
                              />
                            ))}
                            <BlockTransitionMenu
                              block={block}
                              motion={
                                isCuesheetHtml(block.usage)
                                  ? htmlPublications.get(
                                      `${block.usage.ref.id}@${block.usage.ref.revision}`,
                                    )?.document.playoutMotion
                                  : undefined
                              }
                              test={() => testTransition(block.id)}
                              sequenceId={sequence.id}
                              side="in"
                              select={() => {
                                setMultiple([block.id]);
                                selectForEdit(block.id);
                              }}
                              disabled={blockDisabled}
                              change={transition}
                            />
                            <BlockTransitionMenu
                              block={block}
                              motion={
                                isCuesheetHtml(block.usage)
                                  ? htmlPublications.get(
                                      `${block.usage.ref.id}@${block.usage.ref.revision}`,
                                    )?.document.playoutMotion
                                  : undefined
                              }
                              test={() => testTransition(block.id)}
                              sequenceId={sequence.id}
                              side="out"
                              select={() => {
                                setMultiple([block.id]);
                                selectForEdit(block.id);
                              }}
                              disabled={blockDisabled}
                              change={transition}
                            />
                          </div>
                        );
                      })}
                  </div>
                </div>
              ))}
              <div
                className="playout-add-track"
                onPointerDown={(event) => event.stopPropagation()}
              >
                <HintButton
                  variant="quiet"
                  size="sm"
                  aria-label={tr("트랙 추가")}
                  disabled={trackDisabled || sequence.tracks.length >= 16}
                  reason={
                    sequence.tracks.length >= 16
                      ? tr("트랙은 최대 16개입니다.")
                      : trackDisabled && !disabled
                        ? tr("미적용 입력을 먼저 저장하거나 버리세요.")
                        : null
                  }
                  hint={tr("맨 아래에 빈 트랙 추가")}
                  onClick={() =>
                    trackChange({ kind: "track.add", sequenceId: sequence.id })
                  }
                >
                  <Plus aria-hidden="true" />
                  {tr(" 트랙")}
                </HintButton>
              </div>
              {!sequence.blocks.length && (
                <p>{tr("원본 큐시트에 그래픽이 없습니다.")}</p>
              )}
            </div>
          </div>

          <Dialog open={editOpen} onOpenChange={setEditOpen}>
            <DialogContent className="playout-dialog">
              <DialogHeader>
                <DialogTitle>
                  {tr("선택 블록 편집 · {{value0}}개", {
                    value0: chosen.length,
                  })}
                </DialogTitle>
                <DialogDescription>
                  {tr(
                    "Ctrl/⌘ 또는 Shift+클릭으로 여러 블록을 선택합니다. 변경 범위를 확인한 뒤 한 번에 저장합니다.",
                  )}
                </DialogDescription>
              </DialogHeader>
              <div className="playout-tools">
                <Button
                  variant="quiet"
                  className="ui-tonal-action"
                  disabled={disabled}
                  onClick={() => {
                    setMultiple(sequence.blocks.map((block) => block.id));
                    setProposal(null);
                  }}
                >
                  {tr("전체 선택")}
                </Button>
                <Button
                  variant="quiet"
                  className="ui-tonal-action"
                  disabled={disabled}
                  onClick={() => {
                    setMultiple(selectedBranches(sequence, chosen));
                    setProposal(null);
                  }}
                >
                  {tr("하위 함께 선택")}
                </Button>
              </div>
              <label htmlFor="timeline-move-gu">
                {tr("이동량")}
                <Input
                  id="timeline-move-gu"
                  type="number"
                  step={1}
                  value={deltaGu}
                  onChange={(e) => {
                    setDeltaGu(e.target.value);
                    setProposal(null);
                  }}
                />
              </label>
              <div className="playout-tools">
                <Button
                  variant="quiet"
                  className="ui-tonal-action"
                  disabled={
                    disabled ||
                    !deltaGu.trim() ||
                    !Number.isInteger(Number(deltaGu)) ||
                    Number(deltaGu) === 0
                  }
                  onClick={() => {
                    try {
                      setCloseGaps(false);
                      setProposal(
                        moveTimelineSelection(
                          sequence,
                          chosen,
                          Number(deltaGu),
                        ),
                      );
                      setEditError("");
                    } catch {
                      setProposal(null);
                      setEditError(
                        "겹침·부모 범위·배치 한도를 확인하세요. 필요한 하위 블록을 함께 선택할 수 있습니다.",
                      );
                    }
                  }}
                >
                  {tr("이동 검토")}
                </Button>
                <Button
                  variant="quiet"
                  className="ui-tonal-action"
                  disabled={disabled || chosen.length < 2}
                  onClick={() => {
                    try {
                      const values = closeTimelineGaps(sequence, chosen);
                      setCloseGaps(true);
                      setProposal(values);
                      setEditError(
                        values.length ? "" : "닫을 간격이 없습니다.",
                      );
                    } catch (error) {
                      setProposal(null);
                      setEditError(
                        error instanceof Error &&
                          error.message !== "timeline_overlap"
                          ? error.message
                          : "다른 블록과 겹칩니다. 선택 범위를 확인하세요.",
                      );
                    }
                  }}
                >
                  {tr("간격 닫기 검토")}
                </Button>
              </div>
              {editError && <p role="alert">{editError}</p>}
              {proposal && (
                <ul className="playout-geometry-review">
                  {proposal.map((item) => (
                    <li key={item.blockId}>
                      {
                        sequence.blocks.find(
                          (block) => block.id === item.blockId,
                        )?.usage.title
                      }{" "}
                      ·{" "}
                      {
                        sequence.blocks.find(
                          (block) => block.id === item.blockId,
                        )?.startGu
                      }{" "}
                      → {item.startGu}
                    </li>
                  ))}
                </ul>
              )}
              <div className="playout-tools">
                <Button
                  disabled={disabled || !proposal?.length}
                  onClick={() => {
                    if (proposal) batchPlace(proposal, closeGaps);
                    setEditOpen(false);
                  }}
                >
                  {tr("변경 {{value0}}개 적용", {
                    value0: proposal?.length ?? 0,
                  })}
                </Button>
                <Button variant="outline" onClick={() => setEditOpen(false)}>
                  {tr("취소")}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
          <Dialog
            open={!!deleteIds}
            onOpenChange={(open) => {
              if (!open) setDeleteIds(null);
            }}
          >
            <DialogContent
              className="playout-execution-dialog"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                timelineRoot.current?.focus({ preventScroll: true });
              }}
            >
              <DialogHeader>
                <DialogTitle>{tr("선택 블록 삭제")}</DialogTitle>
                <DialogDescription>
                  {tr(
                    "하위 블록을 포함한 {{value0}}개를 삭제합니다. 빈 공간은 유지됩니다. 현재 PGM은 그대로이며 실행 취소로 복구할 수 있습니다.",
                    { value0: deletion.length },
                  )}
                </DialogDescription>
              </DialogHeader>
              <ul className="playout-geometry-review">
                {deletion.slice(0, 12).map((block) => (
                  <li key={block.id}>{block.usage.title}</li>
                ))}
              </ul>
              {deletion.length > 12 && (
                <p>{tr("외 {{value0}}개", { value0: deletion.length - 12 })}</p>
              )}
              {!!sequence.timePlan?.some((event) =>
                deletion.some((block) => block.id === event.blockId),
              ) && <p>{tr("삭제 대상의 자동 진행 항목도 함께 제거됩니다.")}</p>}
              <div className="playout-tools">
                <Button
                  variant="destructive"
                  disabled={
                    structureDisabled || selectionLocked || !deletion.length
                  }
                  onClick={() => {
                    structure({
                      kind: "blocks.delete",
                      sequenceId: sequence.id,
                      blockIds: validDeleteIds,
                    });
                    setDeleteIds(null);
                  }}
                >
                  {tr("{{value0}}개 삭제", { value0: deletion.length })}
                </Button>
                <Button variant="outline" onClick={() => setDeleteIds(null)}>
                  {tr("취소")}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </TabsContent>
      </section>
    </Tabs>
  );
}
