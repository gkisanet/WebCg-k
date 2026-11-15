import { type GraphicPublication, isCuesheetHtml } from "@webcg/contracts";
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
  return (
    <div className="cue-graphic-preview">
      <div className="cue-graphic-preview-screen">{preview()}</div>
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
