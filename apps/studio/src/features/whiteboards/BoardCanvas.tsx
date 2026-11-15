import type { InkStroke, WhiteboardContent } from "@webcg/contracts";
import {
  Eraser,
  Highlighter,
  PenLine,
  Redo2,
  Trash2,
  Undo2,
} from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { useWorkPreference } from "../../connected/shell/use-work-preference";
import { tr, useLocale } from "../../i18n";
import { boardPoint, paintBoard } from "./ink";
export function BoardCanvas({
  board,
  change,
  disabled = false,
  previewStroke,
}: {
  board: WhiteboardContent;
  change: (value: WhiteboardContent) => void;
  disabled?: boolean;
  previewStroke?: (stroke: InkStroke | null) => void;
}) {
  useLocale();
  const canvas = useRef<HTMLCanvasElement>(null);
  const stroke = useRef<InkStroke | null>(null);
  const frame = useRef<number | null>(null);
  const [tool, setTool] = useState<InkStroke["tool"]>("pen");
  const preferences = useWorkPreference("whiteboard");
  const { color, width } = preferences.value;
  const setColor = (color: string) => preferences.patch({ color });
  const setWidth = (width: number) => preferences.patch({ width });
  const [confirmClear, setConfirmClear] = useState(false);
  const [past, setPast] = useState<InkStroke[][]>([]);
  const [future, setFuture] = useState<InkStroke[][]>([]);
  const commit = (next: WhiteboardContent) => {
    setPast((p) => [...p.slice(-49), board.strokes]);
    setFuture([]);
    change(next);
  };
  const latest = useRef({ board, change: commit, previewStroke });
  latest.current = { board, change: commit, previewStroke };
  const paint = () => {
    if (canvas.current)
      paintBoard(canvas.current, [
        ...latest.current.board.strokes,
        ...(stroke.current ? [stroke.current] : []),
      ]);
  };
  useEffect(() => {
    if (canvas.current) paintBoard(canvas.current, board.strokes);
  }, [board.strokes]);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );
  const append = (event: PointerEvent<HTMLCanvasElement>) => {
    const current = stroke.current;
    if (!current) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const coalesced = event.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const point of coalesced.length ? coalesced : [event.nativeEvent]) {
      const next = boardPoint(
        point.clientX,
        point.clientY,
        bounds,
        board.width,
        board.height,
        point.pressure,
      );
      const previous = current.points.at(-1);
      if (
        (!previous ||
          Math.hypot(next.x - previous.x, next.y - previous.y) >= 0.8) &&
        current.points.length < 4000
      )
        current.points.push(next);
    }
    if (frame.current === null)
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        paint();
        latest.current.previewStroke?.(
          stroke.current ? structuredClone(stroke.current) : null,
        );
      });
  };
  const cancel = () => {
    stroke.current = null;
    latest.current.previewStroke?.(null);
    paint();
  };
  return (
    <fieldset
      disabled={disabled}
      className="wb-canvas-editor"
      onKeyDown={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "z" &&
          !(event.target instanceof HTMLInputElement)
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (disabled) return;
          if (event.shiftKey) redo();
          else undo();
        }
        if (event.key === "Escape") cancel();
      }}
    >
      <div className="wb-board-tools">
        <fieldset className="wb-tool-group" aria-label={tr("판서 도구")}>
          {(
            [
              ["pen", "펜", PenLine],
              ["highlighter", "하이라이터", Highlighter],
              ["eraser", "지우개", Eraser],
            ] as const
          ).map(([value, label, Icon]) => (
            <Button
              key={value}
              size="icon-sm"
              variant={tool === value ? "secondary" : "ghost"}
              aria-label={label}
              title={label}
              aria-pressed={tool === value}
              onClick={() => setTool(value)}
            >
              <Icon aria-hidden="true" />
            </Button>
          ))}
        </fieldset>
        <label className="wb-color-label">
          {tr("색")}
          <input
            aria-label={tr("판서 색")}
            type="color"
            value={color}
            onChange={(event) => setColor(event.target.value)}
          />
        </label>
        <label>
          {tr("두께")}
          <select
            aria-label={tr("판서 두께")}
            value={width}
            onChange={(event) => setWidth(Number(event.target.value))}
          >
            {[4, 9, 18, 32].map((n) => (
              <option key={n} value={n}>
                {n}px
              </option>
            ))}
          </select>
        </label>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={tr("판서 실행 취소")}
          title={tr("실행 취소")}
          disabled={!past.length}
          onClick={undo}
        >
          <Undo2 aria-hidden="true" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={tr("판서 다시 실행")}
          title={tr("다시 실행")}
          disabled={!future.length}
          onClick={redo}
        >
          <Redo2 aria-hidden="true" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={tr("판서 전체 지우기")}
          title={tr("전체 지우기")}
          disabled={!board.strokes.length}
          onClick={() => setConfirmClear(true)}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
      {confirmClear && (
        <div className="wb-inline-confirm" role="alert">
          {tr("선택한 보드의 판서를 모두 지울까요?")}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              cancel();
              commit({ ...board, strokes: [] });
              setConfirmClear(false);
            }}
          >
            {tr("모두 지우기")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setConfirmClear(false)}
          >
            {tr("취소")}
          </Button>
        </div>
      )}
      <div className="wb-drawing-viewport">
        <div className="wb-drawing-stage">
          <canvas
            ref={canvas}
            width={board.width}
            height={board.height}
            aria-label={tr("판서 입력 캔버스")}
            tabIndex={0}
            data-strokes={board.strokes.length}
            onPointerDown={(event) => {
              if (
                disabled ||
                event.button !== 0 ||
                !event.isPrimary ||
                board.strokes.length >= 500 ||
                board.strokes.reduce((n, s) => n + s.points.length, 0) >= 16000
              )
                return;
              event.preventDefault();
              event.currentTarget.focus();
              event.currentTarget.setPointerCapture(event.pointerId);
              stroke.current = {
                id: crypto.randomUUID(),
                tool,
                color,
                width:
                  (board.width / 1920) *
                  (tool === "eraser"
                    ? width * 3
                    : tool === "highlighter"
                      ? width * 2
                      : width),
                points: [],
              };
              append(event);
            }}
            onPointerMove={append}
            onPointerUp={(event) => {
              if (!stroke.current) return;
              append(event);
              const complete = stroke.current;
              stroke.current = null;
              latest.current.previewStroke?.(null);
              latest.current.change({
                ...latest.current.board,
                strokes: [...latest.current.board.strokes, complete],
              });

              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onPointerCancel={cancel}
            onLostPointerCapture={() => {
              if (stroke.current) cancel();
            }}
          />
        </div>
      </div>
    </fieldset>
  );
  function undo() {
    cancel();
    const previous = past.at(-1);
    if (!previous) return;
    setFuture((f) => [...f, board.strokes]);
    setPast((p) => p.slice(0, -1));
    change({ ...board, strokes: previous });
  }
  function redo() {
    cancel();
    const next = future.at(-1);
    if (!next) return;
    setPast((p) => [...p, board.strokes]);
    setFuture((f) => f.slice(0, -1));
    change({ ...board, strokes: next });
  }
}
