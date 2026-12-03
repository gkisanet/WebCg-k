import {
  initialMotionFrame,
  type MotionTrack,
  motionDuration,
  restPose,
  sampleMotionStep,
} from "@webcg/contracts";
import {
  inverse,
  localMatrix,
  type Matrix,
  multiply,
  transformPoint,
} from "@webcg/scene";
import { Grid2X2, Maximize2, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { useWorkPreference } from "../../connected/shell/use-work-preference";
import { tr, useLocale } from "../../i18n";
import { type GridDocument, gridLayout } from "../grid/grid-model";
import { GraphicArtwork } from "./GraphicArtwork";
import { GraphicGradientHandles } from "./GraphicGradientHandles";
import { GraphicGridDialog } from "./GraphicLayoutDialogs";
import { GraphicReferenceTools } from "./GraphicReferenceTools";
import { GraphicTextWarnings } from "./GraphicTextWarnings";
import {
  patchGraphicAutoBoxFrame,
  resizeGraphicAutoBox,
  resolveGraphicAutoBoxes,
} from "./graphic-auto-box";
import {
  type GraphicDocument,
  type GraphicElement,
  patchElements,
  resizeGraphicElement,
  selectionIds,
} from "./graphic-document";
import {
  cssMatrix,
  graphicGroupFrame,
  graphicNodeGeometry,
  groupParentMatrix,
  moveGraphicSelection,
  nodeIsHidden,
  nodeIsLocked,
  nodeParentMatrix,
  selectedGraphicGroup,
  selectedGraphicLeafIds,
  selectionWorldBounds,
  toggleGraphicSelection,
} from "./graphic-groups";
import {
  graphicSelectionBox,
  graphicSelectionMatrix,
  graphicTextResizeOffset,
} from "./graphic-selection";
import {
  collectGraphicSnapLines,
  type GraphicSnapLines,
  snapGraphicMove,
  snapGraphicResize,
} from "./graphic-snap";
import {
  measuredInkBounds,
  measuredLayout,
  useGraphicAutoBoxes,
} from "./graphic-text-browser";
import {
  graphicFontFamily,
  graphicFontStyle,
  graphicFontWeight,
  graphicLeading,
  graphicTracking,
} from "./graphic-typography";
import type { GraphicEffectsController } from "./useGraphicEffects";
import type { GraphicMotionController } from "./useGraphicMotion";
import type { GraphicPaintController } from "./useGraphicPaint";
import { useGraphicSelectionBounds } from "./useGraphicSelectionBounds";

type Gesture = {
  mode: "move" | "resize" | "rotate";
  before: GraphicDocument;
  ids: string[];
  node: GraphicElement;
  point: { x: number; y: number };
  parent: Matrix;
  groupId?: string;
  origin: { x: number; y: number };
  lines: GraphicSnapLines;
  resizeOffset?: { x: number; y: number };
};
export function GraphicCanvas({
  document: source,
  title,
  selected: ids,
  editable,
  onSelect,
  onChange,
  grids = [],
  selectedGridId,
  onGridChange,
  textEditable = editable,
  paint,
  effects,
  motion,
  motionEdit,
  onMotionTrackChange,
  onMotionEditClose,
  onSelectMotionStep,
  artwork,
  onReference,
  onReferenceChange,
  onSampleColor,
  canSampleColor = false,
  onReferenceEditEnd,
}: {
  document: GraphicDocument;
  title: string;
  selected: string[];
  editable: boolean;
  onSelect: (ids: string[]) => void;
  onChange: (doc: GraphicDocument) => void;
  grids?: { id: string; title: string; grid: GridDocument }[];
  selectedGridId?: string;
  onGridChange?: (id: string) => void;
  textEditable?: boolean;
  paint?: GraphicPaintController;
  effects?: GraphicEffectsController;
  motion?: GraphicMotionController;
  motionEdit?: { stepId: string; track: MotionTrack } | null;
  onMotionTrackChange?: (stepId: string, track: MotionTrack) => void;
  onMotionEditClose?: () => void;
  onSelectMotionStep?: (stepId: string, nodeId: string) => void;
  artwork?: (document: GraphicDocument) => import("react").ReactNode;
  onReference?: () => void;
  onReferenceChange?: (
    reference: NonNullable<GraphicDocument["authoring"]>["reference"],
    batch?: string,
  ) => void;
  onSampleColor?: (color: string) => void;
  canSampleColor?: boolean;
  onReferenceEditEnd?: () => void;
}) {
  useLocale();
  const [transient, setTransient] = useState<GraphicDocument | null>(null);
  const authored = transient ?? source;
  const doc = useGraphicAutoBoxes(authored);
  const transientRef = useRef(transient);
  transientRef.current = transient;
  const board = useRef<HTMLDivElement>(null),
    viewport = useRef<HTMLDivElement>(null);
  const selectionBoxes = useGraphicSelectionBounds(doc, board);
  const selectionBox = (node: GraphicElement) =>
    selectionBoxes.get(node.id) ?? graphicSelectionBox(node);
  const gesture = useRef<Gesture | null>(null);
  const motionDrag = useRef<{
    stepId: string;
    track: MotionTrack;
    startPoint: { x: number; y: number };
    parent: Matrix;
    originTo: { x: number; y: number };
  } | null>(null);
  const [motionDraftTo, setMotionDraftTo] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const interactionSource = useRef<GraphicDocument | null>(null);
  const [editing, setEditing] = useState("");
  const preferences = useWorkPreference("graphic");
  const {
    baselines: showBaselines,
    showGrid,
    gridOpacity,
    safe,
  } = preferences.value;
  const setShowBaselines = (baselines: boolean) =>
    preferences.patch({ baselines });
  const setShowGrid = (showGrid: boolean) => preferences.patch({ showGrid });
  const setGridOpacity = (gridOpacity: number) =>
    preferences.patch({ gridOpacity });
  const setSafe = (safe: boolean) => preferences.patch({ safe });
  const [glyphAlignment, setGlyphAlignment] = useState("baseline");
  const [zoom, setZoom] = useState<number | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 720, height: 620 });
  const [gridOpen, setGridOpen] = useState(false),
    [gridId, setGridId] = useState("");
  const gridOpener = useRef<HTMLButtonElement | null>(null);
  const guide = grids.find((g) => g.id === (selectedGridId ?? gridId));
  const leafIds = selectedGraphicLeafIds(doc, ids);
  const nodes = doc.elements.filter((n) => leafIds.includes(n.id));
  const glyphNodes = nodes.filter(
    (n) => n.type === "text" && !nodeIsHidden(doc, n),
  );
  const glyphAlignAllowed =
    editable &&
    glyphNodes.length >= 2 &&
    glyphNodes.every(
      (n) =>
        !nodeIsLocked(doc, n) &&
        !doc.groups.some((g) => g.id === n.groupId && (g.autoBox || g.flow)),
    );
  const glyphGeometry = (node: GraphicElement) => {
    const world = graphicNodeGeometry(doc, node).world,
      b = measuredInkBounds(node) ?? selectionBox(node);
    const corners = [
      { x: b.x, y: b.y },
      { x: b.x + b.width, y: b.y },
      { x: b.x, y: b.y + b.height },
      { x: b.x + b.width, y: b.y + b.height },
    ].map((p) => transformPoint(p, world));
    const top = Math.min(...corners.map((p) => p.y)),
      bottom = Math.max(...corners.map((p) => p.y));
    return {
      node,
      top,
      bottom,
      left: Math.min(...corners.map((p) => p.x)),
      right: Math.max(...corners.map((p) => p.x)),
      baseline: transformPoint(
        { x: 0, y: measuredLayout(node).lines[0]?.y ?? node.fontSize },
        world,
      ).y,
    };
  };
  const alignGlyphs = () => {
    if (!glyphAlignAllowed) return;
    const boxes = glyphNodes.map(glyphGeometry),
      top = Math.min(...boxes.map((b) => b.top)),
      bottom = Math.max(...boxes.map((b) => b.bottom));
    const target =
      glyphAlignment === "top"
        ? top
        : glyphAlignment === "bottom"
          ? bottom
          : glyphAlignment === "middle"
            ? (top + bottom) / 2
            : Math.max(...boxes.map((b) => b.baseline));
    let next = authored;
    for (const box of boxes) {
      const current =
        glyphAlignment === "top"
          ? box.top
          : glyphAlignment === "bottom"
            ? box.bottom
            : glyphAlignment === "middle"
              ? (box.top + box.bottom) / 2
              : box.baseline;
      const parent = nodeParentMatrix(doc, box.node),
        local = inverse(parent),
        a = transformPoint({ x: 0, y: 0 }, local),
        b = transformPoint({ x: 0, y: target - current }, local);
      const original = authored.elements.find((n) => n.id === box.node.id);
      if (original)
        next = patchElements(next, [original.id], {
          x: original.x + b.x - a.x,
          y: original.y + b.y - a.y,
        });
    }
    onChange(next);
  };
  // The automatic background exposes its parent's size handle; its leaf geometry stays derived.
  const selectedGroup =
    selectedGraphicGroup(doc, ids) ??
    (!paint?.draft && nodes.length === 1
      ? doc.groups.find((g) => g.autoBox?.backgroundId === nodes[0]?.id)
      : undefined);
  const groupFrame = selectedGroup
    ? graphicGroupFrame(doc, selectedGroup.id)
    : undefined;
  const single =
    selectedGroup && groupFrame && nodes[0]
      ? {
          ...nodes[0],
          id: selectedGroup.id,
          name: selectedGroup.name,
          ...groupFrame,
          hidden: nodes.every((node) => nodeIsHidden(doc, node)),
          locked: !!selectedGroup.locked,
        }
      : nodes.length === 1
        ? nodes[0]
        : undefined;
  const movable =
    editable &&
    nodes.length > 0 &&
    nodes.every((n) => !nodeIsLocked(doc, n)) &&
    (!!selectedGroup ||
      !nodes.some((n) =>
        doc.groups.some((g) => g.id === n.groupId && (g.autoBox || g.flow)),
      ));
  const singleBox = single
    ? selectedGroup
      ? graphicSelectionBox(single)
      : selectionBox(single)
    : undefined;
  const [snapGuides, setSnapGuides] = useState<GraphicSnapLines>({
    vertical: [],
    horizontal: [],
  });
  useEffect(() => {
    const before = interactionSource.current;
    if (!before || JSON.stringify(before) === JSON.stringify(source)) return;
    gesture.current = null;
    interactionSource.current = null;
    transientRef.current = null;
    setTransient(null);
    setEditing("");
    setSnapGuides({ vertical: [], horizontal: [] });
  }, [source]);
  const bottomReserve = 64;
  const scale =
    zoom === null
      ? Math.max(
          0.02,
          Math.min(
            (viewportSize.width - 48) / doc.width,
            (viewportSize.height - 20 - bottomReserve) / doc.height,
          ),
        )
      : zoom / 100;
  useEffect(() => {
    if (!viewport.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0)
        setViewportSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
    });
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, []);
  const select = (id: string, additive = false, individual = false) => {
    const group = selectionIds(doc, id, individual);
    onSelect(additive ? toggleGraphicSelection(doc, ids, group) : group);
  };
  const pointAt = (event: { clientX: number; clientY: number }) => {
    const rect = board.current?.getBoundingClientRect();
    return rect
      ? {
          x: ((event.clientX - rect.left) * doc.width) / rect.width,
          y: ((event.clientY - rect.top) * doc.height) / rect.height,
        }
      : { x: 0, y: 0 };
  };
  const beginGesture = (
    event: React.PointerEvent<HTMLButtonElement>,
    node: GraphicElement,
    mode: Gesture["mode"],
  ) => {
    if (event.button !== 0 || editing) return;
    if (paint?.draft || effects?.draft) {
      paint?.cancel();
      effects?.cancel();
      select(
        node.id,
        event.ctrlKey || event.metaKey || event.shiftKey,
        event.altKey,
      );
      return;
    }
    event.stopPropagation();
    if (mode === "move" && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      select(node.id, true, event.altKey);
      return;
    }
    const isGroupHandle = mode !== "move" && selectedGroup?.id === node.id;
    const active = isGroupHandle
      ? [node.id]
      : mode === "move"
        ? leafIds.includes(node.id) && !event.altKey
          ? ids
          : selectionIds(doc, node.id, event.altKey)
        : [node.id];
    onSelect(active);
    if (
      doc.groups.some((g) => g.flow && g.id === node.groupId) &&
      !selectedGraphicGroup(doc, active)
    )
      return;
    if (
      !editable ||
      doc.elements.some(
        (n) =>
          selectedGraphicLeafIds(doc, active).includes(n.id) &&
          nodeIsLocked(doc, n),
      )
    )
      return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    interactionSource.current = source;
    gesture.current = {
      mode,
      before: source,
      ids: active,
      node: structuredClone(node),
      point: pointAt(event),
      parent: isGroupHandle
        ? groupParentMatrix(doc, node.id)
        : nodeParentMatrix(doc, node),
      groupId: isGroupHandle ? node.id : undefined,
      resizeOffset:
        mode === "resize" && !isGroupHandle && node.type === "text"
          ? graphicTextResizeOffset(
              node,
              graphicNodeGeometry(doc, node).world,
              pointAt(event),
            )
          : undefined,
      origin:
        isGroupHandle && groupFrame ? groupFrame.origin : { x: 0.5, y: 0.5 },
      lines: collectGraphicSnapLines({
        elements: doc.elements
          .filter((n) => !nodeIsHidden(doc, n))
          .map((n) => ({ id: n.id, ...graphicNodeGeometry(doc, n).box })),
        excludedIds: selectedGraphicLeafIds(doc, active),
        zones: guide
          ? gridLayout(guide.grid.root).areas.map((a) => ({
              x: a.x * doc.width,
              y: a.y * doc.height,
              width: a.width * doc.width,
              height: a.height * doc.height,
            }))
          : [],
        width: doc.width,
        height: doc.height,
      }),
    };
    setTransient(source);
  };
  const moveGesture = (event: React.PointerEvent<HTMLButtonElement>) => {
    const active = gesture.current;
    if (!active || !event.currentTarget.hasPointerCapture(event.pointerId))
      return;
    const point = pointAt(event);
    let next: GraphicDocument;
    if (active.mode === "move") {
      const delta = {
        x: Math.round(point.x - active.point.x),
        y: Math.round(point.y - active.point.y),
      };
      const box = selectionWorldBounds(active.before, active.ids);
      const snapped = snapGraphicMove(
        { ...box, x: box.x + delta.x, y: box.y + delta.y },
        active.lines,
      );
      setSnapGuides(snapped.guides);
      next = moveGraphicSelection(active.before, active.ids, {
        x: delta.x + snapped.delta.x,
        y: delta.y + snapped.delta.y,
      });
    } else if (active.mode === "resize") {
      const proportional = event.shiftKey || !!active.node.compound;
      const snapped = proportional
        ? { point, guides: { vertical: [], horizontal: [] } }
        : snapGraphicResize(point, active.lines);
      setSnapGuides(snapped.guides);
      const local = transformPoint(
        active.resizeOffset
          ? {
              x: snapped.point.x + active.resizeOffset.x,
              y: snapped.point.y + active.resizeOffset.y,
            }
          : snapped.point,
        inverse(active.parent),
      );
      if (active.groupId) {
        const frame = graphicGroupFrame(
          resolveGraphicAutoBoxes(active.before, measuredLayout),
          active.groupId,
        );
        const r = (frame.rotation * Math.PI) / 180,
          c = Math.cos(r),
          sn = Math.sin(r);
        const anchor = {
          x:
            frame.x +
            frame.origin.x * frame.width -
            c * frame.origin.x * frame.width +
            sn * frame.origin.y * frame.height,
          y:
            frame.y +
            frame.origin.y * frame.height -
            sn * frame.origin.x * frame.width -
            c * frame.origin.y * frame.height,
        };
        const dx = local.x - anchor.x,
          dy = local.y - anchor.y;
        let width = Math.max(12, c * dx + sn * dy),
          height = Math.max(12, -sn * dx + c * dy);
        if (proportional) {
          const ratio = Math.min(
            Math.max(width / frame.width, height / frame.height),
            7680 / frame.width,
            7680 / frame.height,
          );
          width = frame.width * ratio;
          height = frame.height * ratio;
        }
        width = Math.min(7680, width);
        height = Math.min(7680, height);
        const ox = frame.origin.x * width,
          oy = frame.origin.y * height;
        next = active.before.groups.find((g) => g.id === active.groupId)
          ?.autoBox
          ? resizeGraphicAutoBox(
              active.before,
              active.groupId,
              width,
              height,
              measuredLayout,
            )
          : patchGraphicAutoBoxFrame(
              active.before,
              active.groupId,
              {
                width,
                height,
                x: anchor.x - ox + c * ox - sn * oy,
                y: anchor.y - oy + sn * ox + c * oy,
              },
              measuredLayout,
            );
      } else
        next = patchElements(
          active.before,
          active.ids,
          resizeGraphicElement(active.node, local, proportional),
        );
    } else {
      setSnapGuides({ vertical: [], horizontal: [] });
      const local = transformPoint(point, inverse(active.parent));
      const start = transformPoint(active.point, inverse(active.parent));
      const angleAt = (p: { x: number; y: number }) =>
        (Math.atan2(
          p.y - active.node.y - active.node.height * active.origin.y,
          p.x - active.node.x - active.node.width * active.origin.x,
        ) *
          180) /
        Math.PI;
      const delta = ((angleAt(local) - angleAt(start) + 540) % 360) - 180;
      const angle = ((active.node.rotation + delta + 540) % 360) - 180;
      const rotation =
        Math.round(angle / (event.shiftKey ? 15 : 1)) *
        (event.shiftKey ? 15 : 1);
      next = active.groupId
        ? patchGraphicAutoBoxFrame(
            active.before,
            active.groupId,
            { rotation },
            measuredLayout,
          )
        : patchElements(active.before, active.ids, { rotation });
    }
    transientRef.current = next;
    setTransient(next);
  };
  const finish = (cancel = false) => {
    if (!gesture.current && !editing) return;
    gesture.current = null;
    interactionSource.current = null;
    const next = transientRef.current;
    transientRef.current = null;
    setTransient(null);
    setSnapGuides({ vertical: [], horizontal: [] });
    setEditing("");
    if (!cancel && next) onChange(next);
  };
  return (
    <section
      className="ga-stage"
      aria-label={tr("그래픽 작업 화면")}
      data-interacting={!!transient}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          (gesture.current || editing) &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          event.stopPropagation();
          finish(true);
        }
      }}
    >
      <div className="ga-viewport" ref={viewport}>
        {motion?.active && (
          <div className="gm-preview-status">
            <span role="status">{motion.label}</span>
            <Button variant="quiet" size="sm" onClick={motion.design}>
              {tr("디자인으로 돌아가기")}
            </Button>
          </div>
        )}
        {!motion?.active && motionEdit && (
          <div className="gm-preview-status">
            <span role="status">
              {tr("도착 위치 편집 중 · 캔버스에서 도형을 드래그하세요")}
            </span>
            <Button variant="quiet" size="sm" onClick={onMotionEditClose}>
              {tr("완료")}
            </Button>
          </div>
        )}

        <div
          className="ga-board-surround"
          style={{
            width: `max(100%, ${doc.width * scale + 48}px)`,
            height: `max(100%, ${doc.height * scale + 20 + bottomReserve}px)`,
            paddingBottom: bottomReserve,
          }}
        >
          <div
            ref={board}
            className="ga-board"
            style={{ width: doc.width * scale, height: doc.height * scale }}
          >
            {artwork ? (
              artwork(doc)
            ) : (
              <GraphicArtwork
                document={doc}
                title={title}
                motion={motion?.frame}
                motionBackground={
                  motion?.active ? motion.background : undefined
                }
              />
            )}
            {showBaselines && !motion?.active && (
              <svg
                className="ga-text-baselines"
                viewBox={`0 0 ${doc.width} ${doc.height}`}
                aria-hidden="true"
              >
                {glyphNodes.map((node) => {
                  const b = glyphGeometry(node);
                  return (
                    <line
                      key={node.id}
                      x1={b.left}
                      x2={b.right}
                      y1={b.baseline}
                      y2={b.baseline}
                      stroke="#f5a623"
                      strokeWidth={2 / scale}
                      strokeDasharray={`${6 / scale} ${3 / scale}`}
                    />
                  );
                })}
              </svg>
            )}
            <button
              type="button"
              className="ga-clear-selection"
              aria-label={tr("문서 선택")}
              onClick={() => onSelect([])}
            />
            {doc.elements
              .filter((n) => !nodeIsHidden(doc, n) && !motion?.active)
              .map((node) => (
                <button
                  type="button"
                  key={node.id}
                  className="ga-node-hit"
                  data-node-id={node.id}
                  aria-label={tr("요소 선택: {{value0}}", {
                    value0: node.name,
                  })}
                  aria-pressed={leafIds.includes(node.id)}
                  style={{
                    left: 0,
                    top: 0,
                    width: selectionBox(node).width * scale,
                    height: selectionBox(node).height * scale,
                    transformOrigin: "0 0",
                    transform: cssMatrix(
                      graphicSelectionMatrix(
                        graphicNodeGeometry(doc, node).world,
                        selectionBox(node),
                      ),
                      scale,
                    ),
                  }}
                  onPointerDown={(event) => beginGesture(event, node, "move")}
                  onPointerMove={moveGesture}
                  onPointerUp={() => finish()}
                  onPointerCancel={() => finish(true)}
                  onLostPointerCapture={() => finish()}
                  onClick={(event) => {
                    if (event.detail === 0)
                      select(
                        node.id,
                        event.ctrlKey || event.metaKey || event.shiftKey,
                        event.altKey,
                      );
                  }}
                  onDoubleClick={() => {
                    select(node.id, false, true);
                    if (
                      editable &&
                      textEditable &&
                      !nodeIsLocked(doc, node) &&
                      node.type === "text"
                    ) {
                      setEditing(node.id);
                      interactionSource.current = source;
                      setTransient(source);
                      transientRef.current = source;
                    }
                  }}
                >
                  <span className="sr-only">{node.name}</span>
                </button>
              ))}
            {!motion?.active &&
              !motionEdit &&
              doc.motion?.steps.length &&
              doc.elements
                .filter((n) => !nodeIsHidden(doc, n))
                .map((node) => {
                  const badges = (doc.motion?.steps ?? []).flatMap(
                    (step, idx) => {
                      const track = step.tracks.find(
                        (t) => t.nodeId === node.id,
                      );
                      return track
                        ? [
                            {
                              stepId: step.id,
                              number: idx + 1,
                              kind: track.kind,
                            },
                          ]
                        : [];
                    },
                  );
                  if (!badges.length) return null;
                  const box = selectionBox(node);
                  const corner = transformPoint(
                    { x: box.x, y: box.y },
                    graphicNodeGeometry(doc, node).world,
                  );
                  return (
                    <div
                      key={`badges-${node.id}`}
                      className="ga-motion-badges"
                      style={{
                        left: corner.x * scale,
                        top: corner.y * scale,
                      }}
                    >
                      {badges.slice(0, 3).map((b) => (
                        <button
                          key={`${b.stepId}-${b.number}`}
                          type="button"
                          className="ga-motion-badge"
                          data-motion-kind={b.kind}
                          aria-label={tr("{{value0}} {{value1}}단계 동작", {
                            value0: node.name,
                            value1: b.number,
                          })}
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelectMotionStep?.(b.stepId, node.id);
                          }}
                        >
                          {b.number}
                        </button>
                      ))}
                    </div>
                  );
                })}
            {!motion?.active &&
              motionEdit &&
              (() => {
                const targetNode = doc.elements.find(
                  (n) => n.id === motionEdit.track.nodeId,
                );
                if (!targetNode) return null;
                const steps = doc.motion?.steps ?? [];
                const idx = steps.findIndex((s) => s.id === motionEdit.stepId);
                const prevStep = idx > 0 ? steps[idx - 1] : undefined;
                const beforePose =
                  (prevStep
                    ? sampleMotionStep(
                        doc,
                        prevStep.id,
                        motionDuration(prevStep),
                      )
                    : initialMotionFrame(doc))[targetNode.id] ?? restPose;
                const activeTo = motionDraftTo ?? motionEdit.track.to;
                const world = graphicNodeGeometry(doc, targetNode).world;
                const startWorld = transformPoint(
                  {
                    x: beforePose.x + targetNode.width / 2,
                    y: beforePose.y + targetNode.height / 2,
                  },
                  world,
                );
                const targetWorld = transformPoint(
                  {
                    x: activeTo.x + targetNode.width / 2,
                    y: activeTo.y + targetNode.height / 2,
                  },
                  world,
                );
                const targetBox = selectionBox(targetNode);
                const targetTopLeft = transformPoint(
                  {
                    x: targetBox.x + activeTo.x,
                    y: targetBox.y + activeTo.y,
                  },
                  world,
                );
                const finishMotionDrag = (cancel = false) => {
                  const active = motionDrag.current;
                  motionDrag.current = null;
                  const finalTo = motionDraftTo;
                  setMotionDraftTo(null);
                  if (!cancel && active && finalTo) {
                    onMotionTrackChange?.(active.stepId, {
                      ...active.track,
                      to: {
                        ...active.track.to,
                        x: Math.max(
                          -7680,
                          Math.min(7680, Math.round(finalTo.x)),
                        ),
                        y: Math.max(
                          -7680,
                          Math.min(7680, Math.round(finalTo.y)),
                        ),
                      },
                    });
                  }
                };
                return (
                  <div className="ga-motion-pose-overlay">
                    <svg
                      className="ga-motion-path"
                      viewBox={`0 0 ${doc.width} ${doc.height}`}
                      aria-hidden="true"
                    >
                      <line
                        x1={startWorld.x}
                        y1={startWorld.y}
                        x2={targetWorld.x}
                        y2={targetWorld.y}
                        stroke="currentColor"
                        strokeWidth={2 / scale}
                        strokeDasharray={`${6 / scale} ${4 / scale}`}
                      />
                      <circle
                        cx={startWorld.x}
                        cy={startWorld.y}
                        r={5 / scale}
                        fill="currentColor"
                      />
                    </svg>
                    <button
                      type="button"
                      className="ga-motion-pose-handle"
                      aria-label={tr("{{value0}} 도착 위치 드래그", {
                        value0: targetNode.name,
                      })}
                      style={{
                        left: targetTopLeft.x * scale,
                        top: targetTopLeft.y * scale,
                        width: targetBox.width * scale,
                        height: targetBox.height * scale,
                      }}
                      onPointerDown={(event) => {
                        if (event.button !== 0) return;
                        event.preventDefault();
                        event.stopPropagation();
                        event.currentTarget.setPointerCapture(event.pointerId);
                        motionDrag.current = {
                          stepId: motionEdit.stepId,
                          track: motionEdit.track,
                          startPoint: pointAt(event),
                          parent: nodeParentMatrix(doc, targetNode),
                          originTo: {
                            x: motionEdit.track.to.x,
                            y: motionEdit.track.to.y,
                          },
                        };
                        setMotionDraftTo({
                          x: motionEdit.track.to.x,
                          y: motionEdit.track.to.y,
                        });
                      }}
                      onPointerMove={(event) => {
                        const active = motionDrag.current;
                        if (
                          !active ||
                          !event.currentTarget.hasPointerCapture(
                            event.pointerId,
                          )
                        )
                          return;
                        const current = pointAt(event);
                        const inv = inverse(active.parent);
                        const a = transformPoint(active.startPoint, inv);
                        const b = transformPoint(current, inv);
                        setMotionDraftTo({
                          x: Math.round(active.originTo.x + b.x - a.x),
                          y: Math.round(active.originTo.y + b.y - a.y),
                        });
                      }}
                      onPointerUp={() => finishMotionDrag()}
                      onPointerCancel={() => finishMotionDrag(true)}
                      onLostPointerCapture={() => finishMotionDrag(true)}
                    >
                      <span className="ga-motion-pose-pill">
                        {`ΔX ${Math.round(activeTo.x)}, ΔY ${Math.round(activeTo.y)}`}
                      </span>
                    </button>
                  </div>
                );
              })()}
            <div className="ga-snap-guides" aria-hidden="true">
              {snapGuides.vertical.map((x) => (
                <span
                  key={`x-${x}`}
                  className="ga-snap-vertical"
                  data-snap-x={x}
                  style={{ left: x * scale }}
                />
              ))}
              {snapGuides.horizontal.map((y) => (
                <span
                  key={`y-${y}`}
                  className="ga-snap-horizontal"
                  data-snap-y={y}
                  style={{ top: y * scale }}
                />
              ))}
            </div>
            {safe && !motion?.active && <div className="ga-safe-guide" />}
            {showGrid && guide && !motion?.active && (
              <div
                className="ga-grid-guide"
                style={{ opacity: gridOpacity / 100 }}
              >
                {gridLayout(guide.grid.root).areas.map((area) => (
                  <div
                    key={area.node.id}
                    style={{
                      left: `${area.x * 100}%`,
                      top: `${area.y * 100}%`,
                      width: `${area.width * 100}%`,
                      height: `${area.height * 100}%`,
                    }}
                  >
                    <span>{area.node.name}</span>
                  </div>
                ))}
              </div>
            )}
            {single &&
              singleBox &&
              movable &&
              !single.hidden &&
              !editing &&
              !paint?.draft &&
              !effects?.draft && (
                <div
                  className="ga-selection-handles"
                  style={{
                    left: 0,
                    top: 0,
                    width: singleBox.width * scale,
                    height: singleBox.height * scale,
                    transformOrigin: "0 0",
                    transform: cssMatrix(
                      selectedGroup && groupFrame
                        ? multiply(
                            groupParentMatrix(doc, selectedGroup.id),
                            localMatrix({
                              x: groupFrame.x,
                              y: groupFrame.y,
                              width: groupFrame.width,
                              height: groupFrame.height,
                              rotationDeg: groupFrame.rotation,
                              origin: groupFrame.origin,
                            }),
                          )
                        : graphicSelectionMatrix(
                            graphicNodeGeometry(doc, single).world,
                            singleBox,
                          ),
                      scale,
                    ),
                  }}
                >
                  <button
                    type="button"
                    className="ga-rotate-handle"
                    aria-label={
                      selectedGroup
                        ? tr("선택 그룹 회전")
                        : tr("선택 요소 회전")
                    }
                    onPointerDown={(event) =>
                      beginGesture(event, single, "rotate")
                    }
                    onPointerMove={moveGesture}
                    onPointerUp={() => finish()}
                    onPointerCancel={() => finish(true)}
                    onLostPointerCapture={() => finish()}
                  >
                    <RotateCw size={13} />
                  </button>
                  <button
                    type="button"
                    className="ga-resize-handle"
                    aria-label={
                      selectedGroup
                        ? tr("선택 그룹 크기 조절")
                        : tr("선택 요소 크기 조절")
                    }
                    onPointerDown={(event) =>
                      beginGesture(event, single, "resize")
                    }
                    onPointerMove={moveGesture}
                    onPointerUp={() => finish()}
                    onPointerCancel={() => finish(true)}
                    onLostPointerCapture={() => finish()}
                  />
                </div>
              )}
            {single &&
              !selectedGroup &&
              !single.hidden &&
              paint?.draft?.fill && (
                <div
                  className="ga-parent-controls"
                  style={{
                    transform: cssMatrix(nodeParentMatrix(doc, single), scale),
                  }}
                >
                  <GraphicGradientHandles
                    node={single}
                    scale={scale}
                    paint={paint}
                    pointAt={(event) =>
                      transformPoint(
                        pointAt(event),
                        inverse(nodeParentMatrix(doc, single)),
                      )
                    }
                  />
                </div>
              )}
            {editing &&
              (() => {
                const node = doc.elements.find((n) => n.id === editing);
                return node ? (
                  <textarea
                    className="ga-inline-text"
                    aria-label={tr("캔버스 문구 편집")}
                    ref={(el) => el?.focus()}
                    value={node.text}
                    maxLength={4000}
                    style={{
                      left: 0,
                      top: 0,
                      width: Math.max(120, node.width * scale),
                      height: Math.max(70, node.height * scale),
                      fontSize: Math.max(14, node.fontSize * scale),
                      fontFamily: graphicFontFamily(node),
                      fontStyle: graphicFontStyle(node),
                      fontWeight: graphicFontWeight(node),
                      letterSpacing: `${graphicTracking(node) / 100}em`,
                      lineHeight: graphicLeading(node) / 100,
                      textAlign: node.align,
                      transformOrigin: "0 0",
                      transform: cssMatrix(
                        graphicNodeGeometry(doc, node).world,
                        scale,
                      ),
                    }}
                    onChange={(event) => {
                      const next = patchElements(authored, [node.id], {
                        text: event.target.value,
                      });
                      transientRef.current = next;
                      setTransient(next);
                    }}
                    onBlur={() => finish()}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) {
                        event.stopPropagation();
                        return;
                      }
                      if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        finish(true);
                      } else if (
                        (event.ctrlKey || event.metaKey) &&
                        event.key === "Enter"
                      ) {
                        event.preventDefault();
                        event.currentTarget.blur();
                      } else event.stopPropagation();
                    }}
                  />
                ) : null;
              })()}
          </div>
        </div>
      </div>
      <div className="ga-stage-footer">
        <GraphicTextWarnings document={doc} onSelect={(id) => onSelect([id])} />
        {glyphNodes.length > 0 && (
          <fieldset
            className="ga-production-actions"
            aria-label={tr("글자 경계 정렬 도구")}
          >
            <label>
              <input
                type="checkbox"
                checked={showBaselines}
                onChange={(e) => setShowBaselines(e.target.checked)}
              />
              {tr("글자 기준선")}
            </label>
            <select
              aria-label={tr("글자 경계 정렬")}
              value={glyphAlignment}
              onChange={(e) => setGlyphAlignment(e.target.value)}
            >
              <option value="top">{tr("글자 윗선")}</option>
              <option value="middle">{tr("글자 중앙")}</option>
              <option value="bottom">{tr("글자 아랫선")}</option>
              <option value="baseline">{tr("글자 기준선")}</option>
            </select>
            <Button
              variant="quiet"
              size="xs"
              disabled={!glyphAlignAllowed}
              onClick={alignGlyphs}
            >
              {tr("글자 정렬 적용")}
            </Button>
          </fieldset>
        )}
        <div className="ga-hud-zoom">
          <span className="ga-hud-dim" title={tr("방향키 1px · Shift 10px")}>
            {doc.width} × {doc.height}
          </span>
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={tr("축소")}
            onClick={() => setZoom(Math.max(5, Math.round(scale * 100) - 10))}
          >
            <ZoomOut size={14} />
          </Button>
          <output aria-label={tr("확대 비율")}>
            {Math.round(scale * 100)}%
          </output>
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={tr("확대")}
            onClick={() => setZoom(Math.min(200, Math.round(scale * 100) + 10))}
          >
            <ZoomIn size={14} />
          </Button>
          <Button variant="quiet" size="xs" onClick={() => setZoom(null)}>
            <Maximize2 size={13} />
            {tr("화면 맞춤")}
          </Button>
        </div>
        {onReference && onReferenceChange && (
          <GraphicReferenceTools
            reference={doc.authoring?.reference}
            board={board}
            editable={editable}
            onChoose={onReference}
            onChange={onReferenceChange}
            onSample={onSampleColor ?? (() => {})}
            canSample={canSampleColor}
            onEditEnd={onReferenceEditEnd}
          />
        )}
        <div className="ga-hud-guides">
          <Button
            variant="quiet"
            size="xs"
            onClick={(event) => {
              gridOpener.current = event.currentTarget;
              setGridOpen(true);
            }}
          >
            <Grid2X2 size={13} />
            {guide ? tr("그리드 변경") : tr("그리드 선택")}
          </Button>
          {guide && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={showGrid}
                  onChange={(e) => setShowGrid(e.target.checked)}
                />
                {tr("표시")}
              </label>
              <input
                aria-label={tr("그리드 투명도")}
                type="range"
                min="10"
                max="90"
                value={gridOpacity}
                onChange={(e) => setGridOpacity(Number(e.target.value))}
              />
            </>
          )}
          <label>
            <input
              type="checkbox"
              checked={safe}
              onChange={(e) => setSafe(e.target.checked)}
            />
            {tr("안전 영역")}
          </label>
        </div>
      </div>
      <GraphicGridDialog
        open={gridOpen}
        onOpenChange={(open) => {
          setGridOpen(open);
          if (!open)
            requestAnimationFrame(() =>
              gridOpener.current?.focus({ preventScroll: true }),
            );
        }}
        grids={grids}
        onApply={(id) => {
          setGridId(id);
          onGridChange?.(id);
          setShowGrid(true);
        }}
      />
    </section>
  );
}
