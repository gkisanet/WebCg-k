import {
  type GraphicPublication,
  isCuesheetHtml,
  type SceneElement,
} from "@webcg/contracts";
import {
  IDENTITY,
  localMatrix,
  type Matrix,
  multiply,
  transformPoint,
} from "@webcg/scene";
import { Layers, Maximize2, Square } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import {
  type MixedPreviewControl,
  MixedUsagePreview,
} from "../../components/MixedUsagePreview";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import type { HtmlLayerPlayback } from "../../features/playout/HtmlPreviewLayer";
import { tr, useLocale } from "../../i18n";
import type { CuesheetRecord, GraphicApi } from "../../services/api";
import type { HtmlCueDraft } from "../html-editor/HtmlCuesheet";
import { cuePreviewLayers, cuePreviewScope } from "./cuesheet-preview";
import type { TextDraft } from "./cuesheet-text";
import { useCuesheetHtmlPublications } from "./useCuesheetHtmlPublications";
import { useCuesheetPreviewLayers } from "./useCuesheetPreviewLayers";

function collectFieldBoxes(
  elements: readonly SceneElement[],
  parent: Matrix = IDENTITY,
): Array<{
  nodeId: string;
  fieldId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}> {
  const out: Array<{
    nodeId: string;
    fieldId: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }> = [];
  for (const node of elements) {
    const world = multiply(parent, localMatrix(node));
    if ((node.type === "text" || node.type === "image") && node.fieldId) {
      const corners = [
        transformPoint({ x: 0, y: 0 }, world),
        transformPoint({ x: node.width, y: 0 }, world),
        transformPoint({ x: 0, y: node.height }, world),
        transformPoint({ x: node.width, y: node.height }, world),
      ];
      const xs = corners.map((c) => c.x);
      const ys = corners.map((c) => c.y);
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      const maxX = Math.max(...xs);
      const maxY = Math.max(...ys);
      if (maxX > minX && maxY > minY) {
        out.push({
          nodeId: node.id,
          fieldId: node.fieldId,
          x: minX,
          y: minY,
          width: maxX - minX,
          height: maxY - minY,
        });
      }
    }
    if (node.type === "group") {
      out.push(...collectFieldBoxes(node.children, world));
    }
  }
  return out;
}

export function CuesheetGraphicPreview({
  api,
  record,
  selected,
  drafts,
  publications,
  htmlDrafts,
  tools,
  publicationError = "",
  retryPublication,
  composite: controlledComposite,
  onCompositeChange,
  activeFieldId = null,
  onHoverField,
  onSelectField,
}: {
  api: GraphicApi;
  record: CuesheetRecord;
  selected: string;
  drafts: Record<string, TextDraft>;
  publications: Map<string, GraphicPublication>;
  htmlDrafts?: Record<string, HtmlCueDraft>;
  tools?: ReactNode;
  publicationError?: string;
  retryPublication?: () => void;
  composite?: boolean;
  onCompositeChange?: (composite: boolean) => void;
  activeFieldId?: string | null;
  onHoverField?: (fieldId: string | null) => void;
  onSelectField?: (fieldId: string) => void;
}) {
  useLocale();
  const [localComposite, setLocalComposite] = useState(false);
  const composite = controlledComposite ?? localComposite;
  const setComposite = onCompositeChange ?? setLocalComposite;
  const control = useRef<MixedPreviewControl | null>(null),
    expandedControl = useRef<MixedPreviewControl | null>(null);
  const [ready, setReady] = useState(false),
    [expandedReady, setExpandedReady] = useState(false);
  const [loadingTarget, setLoadingTarget] = useState<HTMLSpanElement | null>(
      null,
    ),
    [expandedLoadingTarget, setExpandedLoadingTarget] =
      useState<HTMLDivElement | null>(null);
  const [playback, setPlayback] = useState<HtmlLayerPlayback>({
      step: "",
      visible: true,
      busy: false,
    }),
    [expandedPlayback, setExpandedPlayback] = useState<HtmlLayerPlayback>({
      step: "",
      visible: true,
      busy: false,
    });
  const pending = useMemo(
    () =>
      cuePreviewLayers(record.items, selected, composite, drafts, htmlDrafts),
    [record.items, selected, composite, drafts, htmlDrafts],
  );
  const html = useCuesheetHtmlPublications(api, pending.layers);
  const layers = useCuesheetPreviewLayers(
    api,
    pending.layers,
    JSON.stringify([record.cuesheet.id, selected, composite]),
    html.publications,
  );
  const hasParent = !!record.items.find((item) => item.id === selected)
    ?.parentId;
  const selectedHtml = record.items.some(
    (item) => item.id === selected && isCuesheetHtml(item),
  );
  const nativeError = layers.some(
    (layer) =>
      !isCuesheetHtml(layer.usage) &&
      !publications.has(
        `${layer.usage.instance.definitionRef.id}@${layer.usage.instance.definitionRef.revision}`,
      ),
  )
    ? publicationError
    : "";
  const preview = (expanded = false) =>
    pending.error ? (
      <p role="alert">{pending.error}</p>
    ) : layers.every((layer) => !isCuesheetHtml(layer.usage)) &&
      !nativeError ? (
      <UsagePreview
        api={api}
        loadingTarget={expanded ? expandedLoadingTarget : loadingTarget}
        textUpdateScope={JSON.stringify([
          record.cuesheet.id,
          selected,
          composite,
          cuePreviewScope(layers),
        ])}
        blocks={layers.flatMap((layer) =>
          isCuesheetHtml(layer.usage)
            ? []
            : [{ id: layer.id, usage: layer.usage }],
        )}
        publications={publications}
        label={
          expanded
            ? tr("확대 큐시트 그래픽 미리보기")
            : tr("큐시트 그래픽 미리보기")
        }
      />
    ) : (
      <MixedUsagePreview
        api={api}
        loadingTarget={expanded ? expandedLoadingTarget : loadingTarget}
        blocks={layers}
        publications={publications}
        htmlPublications={html.publications}
        control={expanded ? expandedControl : control}
        controlLayerId={selectedHtml ? selected : undefined}
        onHtmlState={expanded ? setExpandedPlayback : setPlayback}
        onReady={expanded ? setExpandedReady : setReady}
        error={html.error || nativeError}
        onRetry={() => {
          html.retry();
          retryPublication?.();
        }}
        label={
          expanded
            ? tr("확대 큐시트 그래픽 미리보기")
            : tr("큐시트 그래픽 미리보기")
        }
      />
    );
  const playbackControls = (expanded = false) => {
    const item = layers.find((layer) => layer.id === selected)?.usage;
    if (!item || !isCuesheetHtml(item)) return null;
    const doc = html.publications.get(
      `${item.ref.id}@${item.ref.revision}`,
    )?.document;
    const state = expanded ? expandedPlayback : playback;
    const ref = expanded ? expandedControl : control;
    const disabled = !(expanded ? expandedReady : ready) || state.busy;
    const step = state.step || item.htmlStep;
    return (
      <div className="html-playback-controls">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() =>
            void ref.current?.run(
              step === doc?.steps[0]?.id ? "show" : "goto",
              step,
            )
          }
        >
          {tr("재생")}
        </Button>
        <select
          aria-label={tr("미리보기 단계")}
          value={step}
          disabled={disabled}
          onChange={(event) =>
            void ref.current?.run("goto", event.target.value)
          }
        >
          {doc?.steps.map((step) => (
            <option key={step.id} value={step.id}>
              {step.label}
            </option>
          ))}
        </select>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => void ref.current?.run("out")}
        >
          {tr("퇴장")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => ref.current?.restart()}
        >
          {tr("처음부터")}
        </Button>
      </div>
    );
  };
  const firstLayer = layers.length === 1 ? layers[0] : undefined;
  const singleNativeLayer =
    firstLayer && !isCuesheetHtml(firstLayer.usage) ? firstLayer.usage : null;
  const singlePublication = singleNativeLayer
    ? publications.get(
        `${singleNativeLayer.instance.definitionRef.id}@${singleNativeLayer.instance.definitionRef.revision}`,
      )
    : undefined;
  const fieldOverlayData = useMemo(() => {
    if (!singlePublication || pending.error || nativeError) return null;
    const base = singlePublication.definition.base;
    const boxes = collectFieldBoxes(base.elements);
    if (!boxes.length) return null;
    const labels = new Map(base.fields.map((f) => [f.id, f.label]));
    return {
      width: base.width,
      height: base.height,
      boxes,
      labels,
    };
  }, [singlePublication, pending.error, nativeError]);
  return (
    <div className="cue-graphic-preview">
      <div className="cue-graphic-preview-screen">
        {preview()}
        {fieldOverlayData && (onHoverField || onSelectField) && (
          <svg
            className="cue-preview-field-overlay"
            viewBox={`0 0 ${fieldOverlayData.width} ${fieldOverlayData.height}`}
            preserveAspectRatio="xMidYMid meet"
            aria-label={tr("미리보기 입력 영역 선택")}
          >
            {fieldOverlayData.boxes.map((box) => {
              const label =
                fieldOverlayData.labels.get(box.fieldId) ?? box.fieldId;
              return (
                <foreignObject
                  key={box.nodeId}
                  className="cue-preview-field-slot"
                  x={box.x}
                  y={box.y}
                  width={box.width}
                  height={box.height}
                >
                  <button
                    type="button"
                    className="cue-preview-field-hit"
                    data-field-id={box.fieldId}
                    data-active={
                      activeFieldId === box.fieldId ? "true" : undefined
                    }
                    aria-label={tr("{{value0}} 입력으로 이동", {
                      value0: label,
                    })}
                    onMouseEnter={() => onHoverField?.(box.fieldId)}
                    onMouseLeave={() => onHoverField?.(null)}
                    onClick={() => onSelectField?.(box.fieldId)}
                  />
                </foreignObject>
              );
            })}
          </svg>
        )}
      </div>
      {playbackControls()}
      <div className="cue-graphic-preview-tools">
        <small>
          {composite
            ? tr("부모 합성 · {{value0}}개", { value0: layers.length })
            : tr("이번 그래픽")}
          <span ref={setLoadingTarget} />
        </small>
        <div>
          <Button
            type="button"
            variant={composite ? "secondary" : "ghost"}
            size="icon-sm"
            aria-label={
              composite ? tr("단독 미리보기") : tr("부모와 합성 미리보기")
            }
            title={
              hasParent
                ? composite
                  ? tr("단독 보기")
                  : tr("부모와 합성 보기")
                : tr("부모 그래픽 없음")
            }
            aria-pressed={composite}
            disabled={!hasParent}
            onClick={() => setComposite(!composite)}
          >
            {composite ? <Layers size={14} /> : <Square size={14} />}
          </Button>
          <Dialog>
            <DialogTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={
                  selectedHtml ? tr("HTML 미리보기 확대") : tr("미리보기 확대")
                }
                title={
                  selectedHtml ? tr("HTML 미리보기 확대") : tr("미리보기 확대")
                }
              >
                <Maximize2 size={14} />
              </Button>
            </DialogTrigger>
            <DialogContent className="cue-graphic-preview-expanded">
              <DialogHeader>
                <DialogTitle>
                  {selectedHtml
                    ? tr("HTML 그래픽 미리보기")
                    : tr("방송 그래픽 미리보기")}
                </DialogTitle>
                <DialogDescription>
                  {composite
                    ? tr("부모 그래픽과 현재 입력의 합성")
                    : tr("현재 항목의 방송 입력")}
                </DialogDescription>
              </DialogHeader>
              <div className="cue-graphic-preview-expanded-screen">
                {preview(true)}
              </div>
              <div ref={setExpandedLoadingTarget} style={{ minHeight: 18 }} />
              {playbackControls(true)}
            </DialogContent>
          </Dialog>
          {tools}
        </div>
      </div>
    </div>
  );
}
