import {
  Eraser,
  Highlighter,
  PenLine,
  Redo2,
  Trash2,
  Undo2,
} from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/button";
import { tr, useLocale } from "../../../i18n";

export type InkPoint = { x: number; y: number; pressure: number };
export type InkStroke = {
  id: string;
  tool: "pen" | "highlighter" | "eraser";
  color: string;
  width: number;
  points: InkPoint[];
};
export type PreviewBoard = {
  id: string;
  name: string;
  strokes: InkStroke[];
  redo: InkStroke[];
};
export function inkPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  pressure = 0.5,
): InkPoint {
  return {
    x: Math.max(
      0,
      Math.min(1920, ((clientX - rect.left) / Math.max(1, rect.width)) * 1920),
    ),
    y: Math.max(
      0,
      Math.min(1080, ((clientY - rect.top) / Math.max(1, rect.height)) * 1080),
    ),
    pressure: pressure > 0 ? pressure : 0.5,
  };
}
function paintInk(canvas: HTMLCanvasElement, strokes: InkStroke[]) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, 1920, 1080);
  for (const stroke of strokes) {
    ctx.save();
    ctx.globalCompositeOperation =
      stroke.tool === "eraser" ? "destination-out" : "source-over";
    ctx.globalAlpha = stroke.tool === "highlighter" ? 0.32 : 1;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = stroke.width;
    ctx.beginPath();
    stroke.points.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    });
    ctx.stroke();
    if (stroke.points.length === 1 && stroke.points[0]) {
      ctx.beginPath();
      ctx.arc(
        stroke.points[0].x,
        stroke.points[0].y,
        stroke.width / 2,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
    ctx.restore();
  }
}
export function BoardInk({
  strokes,
  className = "",
}: {
  strokes: InkStroke[];
  className?: string;
}) {
  useLocale();
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) paintInk(ref.current, strokes);
  }, [strokes]);
  return (
    <canvas
      ref={ref}
      width={1920}
      height={1080}
      className={className}
      role="img"
      aria-label={tr("판서 레이어")}
    />
  );
}

export function PreviewWhiteboard({
  board,
  boards,
  select,
  create,
  change,
  draftChange,
  onAir,
  toggleOutput,
}: {
  board: PreviewBoard;
  boards: PreviewBoard[];
  select: (id: string) => void;
  create: () => void;
  change: (board: PreviewBoard) => void;
  draftChange: (draft: InkStroke | null) => void;
  onAir: boolean;
  toggleOutput: () => void;
}) {
  useLocale();
  const canvas = useRef<HTMLCanvasElement>(null);
  const stroke = useRef<InkStroke | null>(null);
  const frame = useRef<number | null>(null);
  const [tool, setTool] = useState<InkStroke["tool"]>("pen");
  const [color, setColor] = useState("#facc15");
  const [width, setWidth] = useState(9);
  const [confirmClear, setConfirmClear] = useState(false);
  const latest = useRef({ board, change, draftChange });
  latest.current = { board, change, draftChange };
  const paint = () => {
    if (canvas.current)
      paintInk(canvas.current, [
        ...latest.current.board.strokes,
        ...(stroke.current ? [stroke.current] : []),
      ]);
  };
  useEffect(() => {
    if (canvas.current) paintInk(canvas.current, board.strokes);
  }, [board.strokes]);
  useEffect(() => {
    void board.id;
    stroke.current = null;
    setConfirmClear(false);
    latest.current.draftChange(null);
  }, [board.id]);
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
      const next = inkPoint(
        point.clientX,
        point.clientY,
        bounds,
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
        latest.current.draftChange(
          stroke.current ? structuredClone(stroke.current) : null,
        );
      });
  };
  const cancel = () => {
    stroke.current = null;
    latest.current.draftChange(null);
    paint();
  };
  return (
    <fieldset
      className="wp-whiteboard"
      onKeyDown={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "z" &&
          !(event.target instanceof HTMLInputElement)
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (event.shiftKey) redo();
          else undo();
        }
        if (event.key === "Escape") cancel();
      }}
    >
      <div className="wp-board-tools">
        <select
          aria-label={tr("판서 보드")}
          value={board.id}
          onChange={(event) => select(event.target.value)}
        >
          {boards.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <Button size="sm" variant="outline" onClick={create}>
          {tr("새 보드")}
        </Button>
        <fieldset className="wp-tool-group" aria-label={tr("판서 도구")}>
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
        <label className="wp-color-label">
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
          disabled={!board.strokes.length}
          onClick={undo}
        >
          <Undo2 aria-hidden="true" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={tr("판서 다시 실행")}
          title={tr("다시 실행")}
          disabled={!board.redo.length}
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
        <Button
          size="sm"
          variant={onAir ? "secondary" : "outline"}
          aria-pressed={onAir}
          onClick={toggleOutput}
        >
          {onAir ? tr("PGM 예시에서 끄기") : tr("PGM 예시에 표시")}
        </Button>
      </div>
      {confirmClear && (
        <div className="wp-inline-confirm" role="alert">
          {onAir ? tr("PGM 예시에 표시 중인") : tr("선택한")}
          {tr(" 보드의 판서를 모두 지울까요?")}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              cancel();
              change({ ...board, strokes: [], redo: [] });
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
      <div className="wp-drawing-viewport">
        <div className="wp-drawing-stage">
          <div className="wp-tactics-guide" aria-hidden="true">
            <div />
            <span>{tr("판서 연습 · 1920 × 1080")}</span>
          </div>
          <canvas
            ref={canvas}
            width={1920}
            height={1080}
            aria-label={tr("판서 입력 캔버스")}
            tabIndex={0}
            data-strokes={board.strokes.length}
            onPointerDown={(event) => {
              if (
                event.button !== 0 ||
                !event.isPrimary ||
                board.strokes.length >= 500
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
                  tool === "eraser"
                    ? width * 3
                    : tool === "highlighter"
                      ? width * 2
                      : width,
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
              change({
                ...latest.current.board,
                strokes: [...latest.current.board.strokes, complete],
                redo: [],
              });
              draftChange(null);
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
      <div className="wp-panel-status">
        {tr("{{value0}}개 획 · 이 브라우저에 보관{{value1}}{{value2}}", {
          value0: board.strokes.length,
          value1: onAir ? tr(" · PGM 예시 연결") : tr(" · 개인 연습"),
          value2:
            board.strokes.length >= 500
              ? tr(" · 연습 보드의 최대 획 수에 도달했습니다")
              : "",
        })}
      </div>
    </fieldset>
  );
  function undo() {
    cancel();
    const last = board.strokes.at(-1);
    if (last)
      change({
        ...board,
        strokes: board.strokes.slice(0, -1),
        redo: [...board.redo, last],
      });
  }
  function redo() {
    cancel();
    const last = board.redo.at(-1);
    if (last)
      change({
        ...board,
        strokes: [...board.strokes, last],
        redo: board.redo.slice(0, -1),
      });
  }
}
