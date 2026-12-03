import { useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import { GraphicArtwork } from "./GraphicArtwork";
import { GraphicNumber } from "./GraphicNumber";
import { GraphicPropertyField } from "./GraphicPropertyField";
import {
  type BooleanOperation,
  booleanOperations,
  compoundGeometry,
  editCompoundSource,
  releaseGraphicCompound,
} from "./graphic-boolean";
import type { GraphicDocument, GraphicElement } from "./graphic-document";
import "./graphic-boolean.css";

export function GraphicBooleanDialog({
  doc,
  id,
  onClose,
  onApply,
}: {
  doc: GraphicDocument;
  id: string;
  onClose: () => void;
  onApply: (doc: GraphicDocument) => void;
}) {
  useLocale();
  const [candidate, setCandidate] = useState(doc);
  const [compare, setCompare] = useState(false);
  const node = candidate.elements.find((entry) => entry.id === id);
  const [sourceId, setSourceId] = useState(node?.compound?.baseId ?? "");
  if (!node?.compound) return null;
  const compound = node.compound;
  const source = compound.sources.find(
    (entry) => entry.node.id === sourceId,
  )?.node;
  const update = (next: GraphicElement) => {
    setCandidate((current) => ({
      ...current,
      elements: current.elements.map((entry) =>
        entry.id === id ? next : entry,
      ),
    }));
    setCompare(false);
  };
  let error = "";
  try {
    compoundGeometry(compound);
  } catch (reason) {
    error =
      reason instanceof Error ? reason.message : "도형을 계산하지 못했습니다.";
  }
  // Invalid operations stay local to the dialog and never reach the document renderer.
  const preview = compare
    ? releaseGraphicCompound(candidate, id).doc
    : error
      ? {
          ...candidate,
          elements: candidate.elements.filter((entry) => entry.id !== id),
        }
      : candidate;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="ga-boolean-dialog">
        <DialogHeader>
          <DialogTitle>{tr("도형 결합")}</DialogTitle>
          <DialogDescription>
            {tr("원본을 보존해 도형을 결합합니다.")}
          </DialogDescription>
        </DialogHeader>
        <div className="ga-boolean-body">
          <div className="ga-boolean-preview">
            <GraphicArtwork document={preview} title={tr("도형 결합 결과")} />
            <Button
              variant="quiet"
              size="sm"
              aria-pressed={compare}
              onClick={() => setCompare(!compare)}
            >
              {tr("원본 비교")}
            </Button>
            {error && (
              <p className="ga-boolean-error" role="status">
                {tr(error)}
              </p>
            )}
          </div>
          <div className="ga-boolean-controls ga-inspector">
            <GraphicPropertyField label={tr("결합 방식")}>
              {(control) => (
                <select
                  {...control}
                  value={compound.operation}
                  onChange={(e) => {
                    const operation = e.target.value as BooleanOperation;
                    update({ ...node, compound: { ...compound, operation } });
                  }}
                >
                  {booleanOperations.map((operation) => (
                    <option key={operation.id} value={operation.id}>
                      {operation.name}
                      {operation.id === "union"
                        ? " (Union)"
                        : operation.id === "exclude"
                          ? " (XOR)"
                          : ""}
                    </option>
                  ))}
                </select>
              )}
            </GraphicPropertyField>
            <GraphicPropertyField label={tr("기준 도형")}>
              {(control) => (
                <select
                  {...control}
                  value={compound.baseId}
                  onChange={(e) =>
                    update({
                      ...node,
                      compound: { ...compound, baseId: e.target.value },
                    })
                  }
                >
                  {compound.sources.map(({ node: original }) => (
                    <option value={original.id} key={original.id}>
                      {original.name}
                    </option>
                  ))}
                </select>
              )}
            </GraphicPropertyField>
            <p className="ga-hint">
              {
                booleanOperations.find(
                  (operation) => operation.id === compound.operation,
                )?.detail
              }
            </p>
            <details>
              <summary>
                {tr("원본 도형 편집 · {{value0}}개", {
                  value0: compound.sources.length,
                })}
              </summary>
              <GraphicPropertyField label={tr("편집할 원본")}>
                {(control) => (
                  <select
                    {...control}
                    value={sourceId}
                    onChange={(e) => setSourceId(e.target.value)}
                  >
                    {compound.sources.map(({ node: original }) => (
                      <option value={original.id} key={original.id}>
                        {original.name}
                      </option>
                    ))}
                  </select>
                )}
              </GraphicPropertyField>
              {source && (
                <div className="ga-property-pair">
                  {(
                    [
                      ["x", "원본 X", "X", -7680, 7680],
                      ["y", "원본 Y", "Y", -7680, 7680],
                      ["width", "원본 너비", "너비", 1, 7680],
                      ["height", "원본 높이", "높이", 1, 7680],
                      ["rotation", "원본 회전", "회전", -360, 360],
                      ["radius", "원본 모서리", "모서리", 0, 500],
                    ] as const
                  ).map(([key, label, shortLabel, min, max]) => (
                    <GraphicNumber
                      key={`${sourceId}-${key}`}
                      label={label}
                      shortLabel={shortLabel}
                      min={min}
                      max={max}
                      value={source[key]}
                      onChange={(value) =>
                        update(
                          editCompoundSource(node, sourceId, { [key]: value }),
                        )
                      }
                    />
                  ))}
                </div>
              )}
              <p className="ga-hint">{tr("위치 · 결합 영역 기준")}</p>
            </details>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tr("취소")}
          </Button>
          <Button disabled={!!error} onClick={() => onApply(candidate)}>
            {tr("결합 적용")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
