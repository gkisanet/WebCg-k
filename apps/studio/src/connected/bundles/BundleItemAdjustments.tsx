import {
  canonicalJson,
  type GraphicPublication,
  type GraphicUsage,
  staticEditorProperties,
} from "@webcg/contracts";
import { useEffect, useState } from "react";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import { GraphicProperties } from "../../features/graphic-editor/GraphicProperties";
import type {
  GraphicDocument,
  GraphicElement,
  GraphicProperty,
} from "../../features/graphic-editor/graphic-document";
import { GraphicFontProvider } from "../../features/graphic-editor/graphic-font-context";
import { useGraphicEffects } from "../../features/graphic-editor/useGraphicEffects";
import { useGraphicPaint } from "../../features/graphic-editor/useGraphicPaint";
import { tr, useLocale } from "../../i18n";
import type { GraphicApi } from "../../services/api";
import { useItemPreview } from "../../services/useItemPreview";
import { CuesheetNativeAdjustments } from "../cuesheet/CuesheetNativeAdjustments";
import {
  editorAdjustmentAllowed,
  editorAdjustmentFontOptions,
  editorAdjustmentModel,
  editorAdjustmentPatch,
  editorAdjustmentReset,
} from "../cuesheet/cuesheet-editor-adjustments";
import type { CuesheetAdjustmentChanges } from "../cuesheet/cuesheet-text";
import { useGraphicFonts } from "../graphic-editor/useGraphicFonts";
import { bundleAdjustedUsage } from "./bundle-adjustments";

/** Reuses the cue's inspector, published IDs and authoring units inside the recipe. */
export function BundleItemAdjustments({
  api,
  publication,
  item,
  disabled,
  change,
  invalidChange,
  view,
  viewChange,
}: {
  api: GraphicApi;
  publication: GraphicPublication;
  item: GraphicUsage;
  disabled: boolean;
  change: (update: (current: GraphicUsage) => GraphicUsage) => void;
  invalidChange: (id: string, invalid: boolean) => void;
  view?: { nodeId: string; open: boolean };
  viewChange: (id: string, patch: { nodeId?: string; open?: boolean }) => void;
}) {
  useLocale();
  const selected = view?.nodeId ? [view.nodeId] : [];
  const [error, setError] = useState("");
  const [nativeErrors, setNativeErrors] = useState<Record<string, string>>({});
  const [epoch, setEpoch] = useState(0);
  const preview = useItemPreview(api, publication, item);
  const model = editorAdjustmentModel(publication, item, preview.dataAssets);
  const doc = model.document;
  const editable =
    !disabled && api.allowed("draft.edit") && api.allowed("graphic.publish");
  const allowed = (key: GraphicProperty) =>
    selected.every(
      (id) => !publication.elementMetadata.find((m) => m.nodeId === id)?.locked,
    ) && editorAdjustmentAllowed(model, selected, key);
  const paint = useGraphicPaint(
    doc ?? undefined,
    selected,
    item.id,
    editable && allowed("fill"),
  );
  const effects = useGraphicEffects(
    paint.document,
    selected,
    item.id,
    editable,
    allowed,
  );
  const fonts = useGraphicFonts(api, "workspace");
  const pendingAppearance = !!paint.draft || !!effects.draft;
  useEffect(() => {
    invalidChange(
      item.id,
      !!error || Object.keys(nativeErrors).length > 0 || pendingAppearance,
    );
  }, [item.id, error, nativeErrors, pendingAppearance, invalidChange]);
  useEffect(
    () => () => invalidChange(item.id, false),
    [item.id, invalidChange],
  );
  const guarded = (work: () => void) => {
    if (!editable) return;
    try {
      work();
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "보정값을 확인하세요.");
    }
  };
  const apply = (delta: CuesheetAdjustmentChanges) => {
    bundleAdjustedUsage(publication, item, delta);
    change((current) => bundleAdjustedUsage(publication, current, delta));
  };
  const fromDocument = (next: GraphicDocument) => {
    let result = item;
    if (!doc) return result;
    for (const node of next.elements) {
      const before = doc.elements.find((old) => old.id === node.id);
      if (!before) throw Error("게시본의 레이어 구조는 변경할 수 없습니다.");
      const patch = Object.fromEntries(
        staticEditorProperties
          .filter(
            (key) => canonicalJson(node[key]) !== canonicalJson(before[key]),
          )
          .map((key) => [key, node[key]]),
      );
      if (Object.keys(patch).length)
        result = bundleAdjustedUsage(
          publication,
          result,
          editorAdjustmentPatch(publication, result, [node.id], patch),
        );
    }
    return result;
  };
  let shown = item;
  try {
    if (effects.document) shown = fromDocument(effects.document);
  } catch {
    /* Invalid temporary effect never enters the recipe. */
  }
  const ids = [
    ...new Set([
      ...publication.definition.exposedProperties.map((p) => p.nodeId),
      ...(publication.definition.editorExposedProperties ?? []).map(
        (p) => p.nodeId,
      ),
    ]),
  ];
  const nodeId = selected[0] ?? "";
  const metadata = publication.elementMetadata.find((m) => m.nodeId === nodeId);
  const layerLocked =
    metadata?.locked ||
    model.targets.some((p) => p.nodeId === nodeId && p.locked);
  const clearInputs = () => {
    setError("");
    setNativeErrors({});
    setEpoch((n) => n + 1);
    paint.cancel();
    effects.cancel();
  };
  return (
    <details
      className="bundle-item-adjustments"
      open={view?.open ?? false}
      onToggle={(event) => {
        if (event.currentTarget.open !== (view?.open ?? false))
          viewChange(item.id, { open: event.currentTarget.open });
      }}
    >
      <summary>{tr("공개 디자인 보정")}</summary>
      {!ids.length ? (
        <p>{tr("이 게시본에는 공개한 보정 속성이 없습니다.")}</p>
      ) : (
        <>
          <label>
            {tr("보정할 레이어")}
            <select
              aria-label={tr("묶음 보정 레이어")}
              disabled={!editable}
              value={nodeId}
              onChange={(event) => {
                clearInputs();
                viewChange(item.id, { nodeId: event.target.value });
              }}
            >
              <option value="">{tr("레이어 선택")}</option>
              {ids.map((id) => (
                <option key={id} value={id}>
                  {publication.elementMetadata.find((m) => m.nodeId === id)
                    ?.label ?? id}
                </option>
              ))}
            </select>
          </label>
          {selected.length > 0 && (
            <>
              <div className="graphic-preview bundle-item-preview">
                <UsagePreview
                  api={api}
                  blocks={[{ id: item.id, usage: shown }]}
                  publications={
                    new Map([
                      [
                        `${publication.definition.id}@${publication.definition.revision}`,
                        publication,
                      ],
                    ])
                  }
                  label={tr("묶음 보정 미리보기")}
                />
              </div>
              {model.error && <p role="alert">{model.error}</p>}
              {preview.retryable && (
                <Button variant="outline" onClick={preview.retry}>
                  {tr("보정 사진 다시 확인")}
                </Button>
              )}
              {fonts.error && <p role="alert">{fonts.error}</p>}
              {doc && (
                <GraphicFontProvider families={fonts.families}>
                  <GraphicProperties
                    itemMode
                    modalTools
                    doc={doc}
                    selected={doc.elements.filter((n) =>
                      selected.includes(n.id),
                    )}
                    title={item.title}
                    editable={editable}
                    allowedProperty={allowed}
                    previewDocument={effects.document ?? doc}
                    paint={paint}
                    effects={effects}
                    fontOptions={editorAdjustmentFontOptions(
                      publication,
                      item,
                      nodeId,
                    )}
                    onPatch={(patch: Partial<GraphicElement>) =>
                      guarded(() =>
                        apply(
                          editorAdjustmentPatch(
                            publication,
                            item,
                            selected,
                            patch,
                          ),
                        ),
                      )
                    }
                    onDocument={() => undefined}
                    onTitle={() => undefined}
                    onImage={() => undefined}
                    endBatch={() => undefined}
                  />
                </GraphicFontProvider>
              )}
              <CuesheetNativeAdjustments
                key={`${nodeId}:${epoch}`}
                publication={publication}
                item={item}
                nodeId={nodeId}
                disabled={!editable || !!layerLocked}
                apply={(overrides) => guarded(() => apply({ overrides }))}
                invalid={(id, message) =>
                  setNativeErrors((old) => {
                    const next = { ...old };
                    if (message) next[id] = message;
                    else delete next[id];
                    return next;
                  })
                }
              />
              <Button
                variant="outline"
                disabled={!editable || !!layerLocked}
                onClick={() =>
                  guarded(() => {
                    apply(editorAdjustmentReset(publication, item, selected));
                    clearInputs();
                  })
                }
              >
                {tr("선택 레이어 보정 초기화")}
              </Button>
            </>
          )}
        </>
      )}
      {error && <p role="alert">{tr(error)}</p>}
      {pendingAppearance && (
        <p role="status">
          {tr("색·효과 보정을 적용하거나 취소한 뒤 저장하세요.")}
        </p>
      )}
      <small>
        {tr("공개한 속성만 보정합니다. 문구·사진과 원본 게시본은 유지합니다.")}
      </small>
    </details>
  );
}
