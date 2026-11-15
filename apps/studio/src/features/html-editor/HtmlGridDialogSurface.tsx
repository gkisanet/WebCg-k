import { Grid2X2 } from "lucide-react";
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
import type { Item } from "../../model";
import type { GridDocument } from "../grid/grid-model";
import { createGrid, gridLayout, gridPixels } from "../grid/grid-model";
import {
  type HtmlLayout,
  htmlLayout,
  layoutIssue,
  layoutLabel,
} from "./html-graphic-document";

export function HtmlGridDialogSurface({
  current,
  close,
  apply,
  grids,
}: {
  current: HtmlLayout;
  close: () => void;
  apply: (layout: HtmlLayout) => void;
  grids: (Pick<Item, "id" | "title"> & { grid: GridDocument })[];
}) {
  useLocale();
  const [source, setSource] = useState("snapshot");
  const [ids, setIds] = useState(current.selectedIds);
  const [mode, setMode] = useState(current.mode);
  const [size, setSize] = useState(
    `${current.grid.width}x${current.grid.height}`,
  );
  const item = grids.find((g) => g.id === source);
  const [width = 1920, height = 1080] = size.split("x").map(Number);
  const grid =
    source === "snapshot"
      ? current.grid
      : (item?.grid ?? createGrid("empty", width, height));
  const areas = gridLayout(grid.root).areas;
  const next =
    source === "snapshot"
      ? { ...structuredClone(current), selectedIds: ids, mode }
      : htmlLayout(
          grid,
          ids,
          item ? { id: item.id, title: item.title, saved: item.grid } : null,
          mode,
        );
  const issue = layoutIssue(next);
  const changeSource = (id: string) => {
    setSource(id);
    const selected = grids.find((g) => g.id === id);
    setIds(
      id === "snapshot"
        ? current.selectedIds
        : selected
          ? [gridLayout(selected.grid.root).areas[0]?.node.id ?? ""]
          : ["root"],
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="hg-grid-dialog">
        <DialogHeader>
          <DialogTitle>
            <Grid2X2 size={18} />
            {tr(" 제작 영역")}
          </DialogTitle>
          <DialogDescription>
            {tr("그리드와 제작 공간을 선택합니다.")}
          </DialogDescription>
        </DialogHeader>
        <label htmlFor="hg-grid-source">{tr("그리드")}</label>
        <select
          id="hg-grid-source"
          value={source}
          onChange={(e) => changeSource(e.target.value)}
        >
          <option value="snapshot">
            {tr("현재 제작 영역 · {{value0}}{{value1}}", {
              value0: current.sourceTitle,
              value1: current.sourceDraft ? tr(" (그리드 초안)") : "",
            })}
          </option>
          <option value="full">{tr("전체 화면")}</option>
          {grids.map((g) => (
            <option key={g.id} value={g.id}>
              {g.title}
            </option>
          ))}
        </select>
        {source === "full" && (
          <label>
            {tr("출력 크기")}
            <select value={size} onChange={(e) => setSize(e.target.value)}>
              {[...new Set([size, "1920x1080", "3840x2160", "1080x1920"])].map(
                (s) => (
                  <option key={s} value={s}>
                    {s.replace("x", " × ")}
                  </option>
                ),
              )}
            </select>
          </label>
        )}
        <div
          className="hg-grid-picker"
          style={{
            aspectRatio: `${grid.width}/${grid.height}`,
            maxWidth: `calc(44dvh * ${grid.width / grid.height})`,
          }}
        >
          {areas.map((a) => {
            const pixels = gridPixels(a, grid);
            return (
              <button
                key={a.node.id}
                type="button"
                className="hg-grid-cell"
                aria-label={tr("제작 영역 선택: {{value0}}", {
                  value0: a.node.name,
                })}
                aria-pressed={ids.includes(a.node.id)}
                style={{
                  left: `${a.x * 100}%`,
                  top: `${a.y * 100}%`,
                  width: `${a.width * 100}%`,
                  height: `${a.height * 100}%`,
                }}
                onClick={() =>
                  setIds((before) =>
                    before.includes(a.node.id)
                      ? before.filter((id) => id !== a.node.id)
                      : [...before, a.node.id],
                  )
                }
              >
                <strong>{a.node.name}</strong>
                <span>
                  {pixels.width} × {pixels.height}
                </span>
              </button>
            );
          })}
        </div>
        <div className="hg-grid-options">
          <span>{tr("{{value0}}개 영역 선택", { value0: ids.length })}</span>
          <label>
            {tr("사용 방식")}
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as HtmlLayout["mode"])}
            >
              <option value="combined">{tr("하나로 사용")}</option>
              <option value="separate">{tr("영역별 사용")}</option>
            </select>
          </label>
        </div>
        <p className={issue ? "hg-error" : "hg-muted"} role="status">
          {issue ?? layoutLabel(next)}
        </p>
        {!grids.length && (
          <p className="hg-muted">
            {tr("저장된 그리드 없음 · 전체 화면 사용 가능")}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {tr("취소")}
          </Button>
          <Button disabled={!!issue} onClick={() => apply(next)}>
            {tr("제작 영역 적용")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
