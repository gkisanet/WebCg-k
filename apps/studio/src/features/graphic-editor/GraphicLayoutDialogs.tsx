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
import { GridPreview } from "../grid/GridPreview";
import type { GridDocument } from "../grid/grid-model";
import { GraphicArtwork } from "./GraphicArtwork";
import { createGraphicDocument } from "./graphic-document";

export function GraphicGridDialog({
  open,
  onOpenChange,
  grids,
  onApply,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  grids: { id: string; title: string; grid: GridDocument }[];
  onApply: (id: string) => void;
}) {
  useLocale();
  const [candidate, setCandidate] = useState("");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="ga-dialog">
        <DialogHeader>
          <DialogTitle>{tr("그리드 선택")}</DialogTitle>
          <DialogDescription>
            {tr("편집용 가이드 · 출력 제외")}
          </DialogDescription>
        </DialogHeader>
        <div className="ga-template-options">
          <button
            type="button"
            aria-pressed={!candidate}
            onClick={() => setCandidate("")}
          >
            <span className="ga-empty-grid">{tr("가이드 없이 작업")}</span>
            <strong>{tr("그리드 없음")}</strong>
          </button>
          {grids.map((grid) => (
            <button
              type="button"
              key={grid.id}
              aria-pressed={candidate === grid.id}
              onClick={() => setCandidate(grid.id)}
            >
              <GridPreview title={grid.title} grid={grid.grid} />
              <strong>{grid.title}</strong>
            </button>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tr("취소")}
          </Button>
          <Button
            onClick={() => {
              onApply(candidate);
              onOpenChange(false);
            }}
          >
            {tr("그리드 적용")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
export function GraphicTemplateDialog({
  open,
  onOpenChange,
  onApply,
  createDocument = createGraphicDocument,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  onApply: (preset: "person" | "lower" | "empty") => void;
  createDocument?: typeof createGraphicDocument;
}) {
  useLocale();
  const [candidate, setCandidate] = useState<"person" | "lower" | "empty">(
    "person",
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="ga-dialog">
        <DialogHeader>
          <DialogTitle>{tr("시작 구성 선택")}</DialogTitle>
          <DialogDescription>
            {tr("현재 요소를 선택한 구성으로 교체합니다.")}
          </DialogDescription>
        </DialogHeader>
        <div className="ga-template-options">
          {(
            [
              { id: "person", name: "인물 소개" },
              { id: "lower", name: "하단 자막" },
              { id: "empty", name: "빈 화면" },
            ] as const
          ).map((preset) => (
            <button
              type="button"
              key={preset.id}
              aria-pressed={candidate === preset.id}
              onClick={() => setCandidate(preset.id)}
            >
              <GraphicArtwork
                document={createDocument(preset.id)}
                title={tr(preset.name)}
              />
              <strong>{tr(preset.name)}</strong>
            </button>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tr("취소")}
          </Button>
          <Button
            onClick={() => {
              onApply(candidate);
              onOpenChange(false);
            }}
          >
            {tr("구성 적용")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
