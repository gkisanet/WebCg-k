import { ArrowLeftRight, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { Popover } from "radix-ui";
import { useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { InputGroupInput } from "../../components/ui/input-group";
import { tr, useLocale } from "../../i18n";
import { GraphicNumber } from "./GraphicNumber";
import { GraphicPropertyField } from "./GraphicPropertyField";
import type { GraphicElement } from "./graphic-document";
import {
  addStop,
  angleGradient,
  clamp,
  colorOpacity,
  colorRgb,
  createGradient,
  type GraphicGradient,
  gradientAngle,
  maxGradientStops,
  moveGradientPoint,
  paintSwatch,
  removeStop,
  reverseGradient,
  sortedStops,
  updateStop,
  validColor,
  withColorOpacity,
  withColorRgb,
} from "./graphic-paint";
import type { GraphicPaintController } from "./useGraphicPaint";
import "./graphic-paint.css";

export function GraphicPaintEditor({
  nodes,
  controller,
  disabled,
  colorAllowed,
  fillAllowed,
  onPatch,
  endBatch,
  modal = false,
  label: customLabel,
}: {
  nodes: GraphicElement[];
  controller: GraphicPaintController;
  disabled: boolean;
  colorAllowed: boolean;
  fillAllowed: boolean;
  onPatch: (patch: Partial<GraphicElement>, batch?: string) => void;
  endBatch: () => void;
  modal?: boolean;
  label?: string;
}) {
  useLocale();
  const heading = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [side, setSide] = useState<"top" | "bottom">("bottom");
  const [stopId, setStopId] = useState("");
  const ramp = useRef<HTMLFieldSetElement>(null);
  const gesture = useRef<GraphicGradient | null>(null);
  const node = nodes[0];
  if (!node || nodes.some((n) => n.type === "image")) return null;
  const draft = controller.draft;
  const gradient = draft?.fill;
  const stop =
    gradient?.stops.find((s) => s.id === stopId) ?? gradient?.stops[0];
  const mixed = nodes.some(
    (n) =>
      n.color !== node.color ||
      JSON.stringify(n.fill ?? null) !== JSON.stringify(node.fill ?? null),
  );
  const label =
    customLabel ??
    tr(node.type === "text" && nodes.length === 1 ? "글자 색" : "채우기 색");
  const preview = draft ?? { color: node.color, fill: node.fill ?? null };
  const changeGradient = (fill: GraphicGradient) => {
    const { edgeFade: _edgeFade, ...manual } = fill;
    if (draft) controller.update({ ...draft, fill: manual });
  };
  const add = (offset: number) => {
    if (!gradient) return;
    const next = addStop(gradient, offset);
    if (next !== gradient) {
      changeGradient(next);
      setStopId(next.stops.at(-1)?.id ?? "");
    }
  };
  const offsetAt = (clientX: number) => {
    const rect = ramp.current?.getBoundingClientRect();
    return rect
      ? Math.round(clamp(((clientX - rect.left) / rect.width) * 100))
      : 50;
  };
  const throughHandle = (target: EventTarget | null) =>
    target instanceof Element && !!target.closest("[data-gradient-handle]");
  return (
    <Popover.Root
      modal={modal}
      open={!!draft}
      onOpenChange={(open) => {
        if (open) {
          const box = trigger.current?.getBoundingClientRect();
          setSide(box && box.top > innerHeight - box.bottom ? "top" : "bottom");
          endBatch();
          controller.open();
          setStopId("");
        } else controller.cancel();
      }}
    >
      <div className="ga-paint-summary">
        {!preview.fill && !mixed ? (
          <GraphicPropertyField label={label}>
            {(control) => (
              <>
                <button
                  type="button"
                  id={control.id}
                  data-slot="input-group-control"
                  className="ga-color-swatch-button"
                  disabled={disabled || (!colorAllowed && !fillAllowed)}
                  onClick={() => trigger.current?.click()}
                  title={tr("{{value0}} 채우기 편집", { value0: label })}
                  aria-label={tr("{{value0}} 채우기 편집", { value0: label })}
                >
                  <span
                    className="ga-color-swatch-inner"
                    style={{
                      background: preview.color,
                    }}
                  />
                </button>
                <button
                  type="button"
                  className="ga-color-value"
                  disabled={disabled || (!colorAllowed && !fillAllowed)}
                  onClick={() => trigger.current?.click()}
                  title={tr("{{value0}} 채우기 편집", { value0: label })}
                >
                  {preview.color.toUpperCase()}
                </button>
                <input
                  aria-label={label}
                  className="ga-color-input-bridge"
                  type="color"
                  value={colorRgb(preview.color)}
                  disabled={disabled || !colorAllowed}
                  tabIndex={-1}
                  onChange={(e) =>
                    onPatch(
                      { color: withColorRgb(preview.color, e.target.value) },
                      "color",
                    )
                  }
                  onBlur={endBatch}
                />
              </>
            )}
          </GraphicPropertyField>
        ) : (
          <button
            type="button"
            className="ga-paint-value"
            disabled={disabled || !fillAllowed}
            aria-label={tr("{{value0}} 채우기 편집", { value0: label })}
            onClick={() => trigger.current?.click()}
          >
            <span
              className="ga-paint-swatch"
              style={{
                background: mixed && !draft ? undefined : paintSwatch(preview),
              }}
            />
            <span>
              {mixed && !draft
                ? tr("혼합 채우기")
                : preview.fill?.type === "linear"
                  ? tr("선형 그라데이션")
                  : tr("방사형 그라데이션")}
            </span>
            {preview.fill && (
              <small>
                {tr("{{value0}}색", { value0: preview.fill.stops.length })}
              </small>
            )}
          </button>
        )}
        <Popover.Trigger asChild>
          <Button
            ref={trigger}
            variant="outline"
            size="icon-sm"
            disabled={disabled || !fillAllowed}
            aria-label={tr("채우기 편집")}
            title={tr("채우기 편집 · 단색/그라데이션")}
          >
            <SlidersHorizontal size={15} />
          </Button>
        </Popover.Trigger>
      </div>
      <Popover.Portal>
        <Popover.Content
          className="ga-paint-popover ga-inspector"
          side={side}
          align="end"
          sideOffset={10}
          collisionPadding={12}
          aria-labelledby={heading}
          onInteractOutside={(e) => {
            if (throughHandle(e.target)) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            e.preventDefault();
            if (!e.isComposing) controller.cancel();
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {draft && (
            <>
              <div className="ga-paint-body">
                <div className="ga-paint-heading">
                  <strong id={heading}>{tr("채우기 편집")}</strong>
                  <span>{tr("적용 전 미리보기")}</span>
                </div>
                <GraphicPropertyField
                  label={tr("채우기 방식")}
                  shortLabel={tr("방식")}
                >
                  {(control) => (
                    <select
                      {...control}
                      value={gradient?.type ?? "solid"}
                      onChange={(e) => {
                        const type = e.target.value as
                          | "solid"
                          | "linear"
                          | "radial";
                        if (type === (gradient?.type ?? "solid")) return;
                        controller.update({
                          ...draft,
                          fill:
                            type === "solid"
                              ? null
                              : gradient
                                ? {
                                    ...createGradient(draft.color, type),
                                    stops: gradient.stops,
                                  }
                                : createGradient(draft.color, type),
                        });
                      }}
                    >
                      <option value="solid">{tr("단색")}</option>
                      <option value="linear">{tr("선형 그라데이션")}</option>
                      <option value="radial">{tr("방사형 그라데이션")}</option>
                    </select>
                  )}
                </GraphicPropertyField>
                {gradient && stop && (
                  <>
                    <div className="ga-paint-ramp-zone">
                      <fieldset
                        ref={ramp}
                        className="ga-paint-ramp"
                        aria-label={tr("그라데이션 색상 막대")}
                        onPointerDown={(e) => {
                          if (e.button === 0 && e.target === e.currentTarget)
                            add(offsetAt(e.clientX));
                        }}
                        style={{
                          backgroundImage: `${paintSwatch(draft, true)}, var(--ga-checker)`,
                        }}
                      >
                        {sortedStops(gradient).map((s) => (
                          <button
                            type="button"
                            key={s.id}
                            data-stop-id={s.id}
                            className="ga-paint-stop"
                            style={
                              {
                                left: `${s.offset}%`,
                                "--stop-color": s.color,
                              } as React.CSSProperties
                            }
                            aria-label={tr("색상 마커 {{value0}}", {
                              value0: gradient.stops.indexOf(s) + 1,
                            })}
                            aria-pressed={stop.id === s.id}
                            title={`${s.offset}% · ${s.color.toUpperCase()}`}
                            onPointerDown={(e) => {
                              if (e.button !== 0) return;
                              e.preventDefault();
                              e.stopPropagation();
                              e.currentTarget.focus();
                              e.currentTarget.setPointerCapture(e.pointerId);
                              gesture.current = gradient;
                              setStopId(s.id);
                            }}
                            onPointerMove={(e) => {
                              if (
                                e.currentTarget.hasPointerCapture(e.pointerId)
                              )
                                changeGradient(
                                  updateStop(gradient, s.id, {
                                    offset: offsetAt(e.clientX),
                                  }),
                                );
                            }}
                            onPointerUp={(e) => {
                              gesture.current = null;
                              e.currentTarget.releasePointerCapture(
                                e.pointerId,
                              );
                            }}
                            onPointerCancel={() => {
                              if (gesture.current)
                                changeGradient(gesture.current);
                              gesture.current = null;
                            }}
                            onClick={() => setStopId(s.id)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing) return;
                              if (
                                [
                                  "ArrowLeft",
                                  "ArrowRight",
                                  "Home",
                                  "End",
                                ].includes(e.key)
                              ) {
                                e.preventDefault();
                                const offset =
                                  e.key === "Home"
                                    ? 0
                                    : e.key === "End"
                                      ? 100
                                      : clamp(
                                          s.offset +
                                            (e.key === "ArrowLeft" ? -1 : 1) *
                                              (e.shiftKey ? 10 : 1),
                                        );
                                changeGradient(
                                  updateStop(gradient, s.id, { offset }),
                                );
                              } else if (
                                ["Delete", "Backspace"].includes(e.key)
                              ) {
                                e.preventDefault();
                                if (gradient.stops.length <= 2) return;
                                const nextId =
                                  gradient.stops.find(
                                    (entry) => entry.id !== s.id,
                                  )?.id ?? "";
                                changeGradient(removeStop(gradient, s.id));
                                setStopId(nextId);
                                requestAnimationFrame(() =>
                                  ramp.current
                                    ?.querySelector<HTMLButtonElement>(
                                      `[data-stop-id="${nextId}"]`,
                                    )
                                    ?.focus(),
                                );
                              }
                            }}
                          />
                        ))}
                      </fieldset>
                    </div>
                    <div className="ga-paint-stop-actions">
                      <span>
                        {tr("{{value0}}개 마커", {
                          value0: gradient.stops.length,
                        })}
                      </span>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={tr("색상 마커 추가")}
                        title={tr("색상 마커 추가")}
                        disabled={gradient.stops.length >= maxGradientStops}
                        onClick={() => add(50)}
                      >
                        <Plus size={15} />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={tr("선택 마커 삭제")}
                        title={tr("선택 마커 삭제 · 최소 2개")}
                        disabled={gradient.stops.length <= 2}
                        onClick={() => {
                          changeGradient(removeStop(gradient, stop.id));
                          setStopId(
                            gradient.stops.find((s) => s.id !== stop.id)?.id ??
                              "",
                          );
                        }}
                      >
                        <Trash2 size={15} />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={tr("그라데이션 뒤집기")}
                        title={tr("색상 순서 뒤집기")}
                        onClick={() =>
                          changeGradient(reverseGradient(gradient))
                        }
                      >
                        <ArrowLeftRight size={15} />
                      </Button>
                    </div>
                  </>
                )}
                <PaintColor
                  allowAlpha={!gradient}
                  key={gradient ? stop?.id : "solid"}
                  label={gradient ? tr("마커 색상") : tr("색상 값")}
                  value={stop && gradient ? stop.color : draft.color}
                  onChange={(color) => {
                    if (gradient && stop)
                      changeGradient(updateStop(gradient, stop.id, { color }));
                    else controller.update({ ...draft, color });
                  }}
                />
                {gradient && stop && (
                  <>
                    <div className="ga-property-pair">
                      <GraphicNumber
                        label={tr("마커 위치")}
                        shortLabel={tr("위치")}
                        value={stop.offset}
                        min={0}
                        max={100}
                        unit="%"
                        onChange={(offset) =>
                          changeGradient(
                            updateStop(gradient, stop.id, { offset }),
                          )
                        }
                      />
                      <GraphicNumber
                        label={tr("마커 불투명도")}
                        shortLabel={tr("알파")}
                        value={stop.opacity}
                        min={0}
                        max={100}
                        unit="%"
                        onChange={(opacity) =>
                          changeGradient(
                            updateStop(gradient, stop.id, { opacity }),
                          )
                        }
                      />
                    </div>
                    <div className="ga-alpha-slider-wrap">
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={stop.opacity}
                        aria-label={tr("마커 불투명도 슬라이더")}
                        className="ga-alpha-slider"
                        style={
                          {
                            "--ga-alpha-color": colorRgb(stop.color),
                          } as React.CSSProperties
                        }
                        onChange={(e) =>
                          changeGradient(
                            updateStop(gradient, stop.id, {
                              opacity: Number(e.target.value),
                            }),
                          )
                        }
                      />
                    </div>
                    {gradient.type === "linear" ? (
                      <GraphicNumber
                        label={tr("그라데이션 각도")}
                        shortLabel={tr("각도")}
                        unit="°"
                        min={-180}
                        max={180}
                        value={gradientAngle(gradient, node.width, node.height)}
                        onChange={(angle) =>
                          changeGradient(
                            angleGradient(
                              gradient,
                              angle,
                              node.width,
                              node.height,
                            ),
                          )
                        }
                      />
                    ) : (
                      <div className="ga-property-pair">
                        <GraphicNumber
                          label={tr("그라데이션 중심 X")}
                          shortLabel={tr("중심 X")}
                          unit="%"
                          min={0}
                          max={100}
                          value={Math.round(gradient.start.x * 100)}
                          onChange={(x) =>
                            changeGradient(
                              moveGradientPoint(gradient, "start", {
                                ...gradient.start,
                                x: x / 100,
                              }),
                            )
                          }
                        />
                        <GraphicNumber
                          label={tr("그라데이션 중심 Y")}
                          shortLabel={tr("중심 Y")}
                          unit="%"
                          min={0}
                          max={100}
                          value={Math.round(gradient.start.y * 100)}
                          onChange={(y) =>
                            changeGradient(
                              moveGradientPoint(gradient, "start", {
                                ...gradient.start,
                                y: y / 100,
                              }),
                            )
                          }
                        />
                      </div>
                    )}
                    <details className="ga-paint-geometry">
                      <summary>
                        {gradient.type === "radial"
                          ? tr("범위 위치")
                          : tr("시작·끝 위치")}
                      </summary>
                      <div className="ga-property-pair">
                        {(gradient.type === "radial"
                          ? (["end"] as const)
                          : (["start", "end"] as const)
                        ).flatMap((key) =>
                          (["x", "y"] as const).map((axis) => (
                            <GraphicNumber
                              key={`${key}-${axis}`}
                              label={`${key === "start" ? "시작" : "끝"} ${axis.toUpperCase()}`}
                              unit="%"
                              min={0}
                              max={100}
                              value={Math.round(gradient[key][axis] * 100)}
                              onChange={(value) =>
                                changeGradient(
                                  moveGradientPoint(gradient, key, {
                                    ...gradient[key],
                                    [axis]: value / 100,
                                  }),
                                )
                              }
                            />
                          )),
                        )}
                      </div>
                    </details>
                  </>
                )}
              </div>
              <div className="ga-paint-footer">
                <Button variant="outline" size="sm" onClick={controller.cancel}>
                  {tr("취소")}
                </Button>
                <Button size="sm" onClick={() => controller.apply(onPatch)}>
                  {tr("채우기 적용")}
                </Button>
              </div>
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function PaintColor({
  value,
  onChange,
  label,
  allowAlpha = false,
  disabled = false,
}: {
  value: string;
  onChange: (color: string) => void;
  label: string;
  allowAlpha?: boolean;
  disabled?: boolean;
}) {
  useLocale();
  const [error, setError] = useState(false);
  return (
    <div className="ga-color-editor">
      <GraphicPropertyField label={label} shortLabel={tr("색상")}>
        {(control) => (
          <>
            <input
              aria-label={tr("색상 선택")}
              type="color"
              className="ga-paint-native-color"
              value={colorRgb(value)}
              disabled={disabled}
              onChange={(e) => {
                setError(false);
                onChange(withColorRgb(value, e.target.value));
              }}
            />
            <InputGroupInput
              {...control}
              key={value}
              defaultValue={value.toUpperCase()}
              maxLength={allowAlpha ? 9 : 7}
              disabled={disabled}
              aria-invalid={error}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              onBlur={(e) => {
                const color = e.target.value.trim();
                if (validColor(color, allowAlpha)) {
                  setError(false);
                  const next = color.toLowerCase();
                  const updated =
                    allowAlpha && next.length === 7
                      ? withColorRgb(value, next)
                      : next;
                  if (updated !== value) onChange(updated);
                } else {
                  setError(true);
                  e.target.value = value.toUpperCase();
                }
              }}
            />
          </>
        )}
      </GraphicPropertyField>
      {error && (
        <small className="ga-paint-error" role="alert">
          {allowAlpha
            ? tr("#RRGGBB 또는 #RRGGBBAA 형식으로 입력하세요.")
            : tr("#RRGGBB 형식으로 입력하세요.")}
        </small>
      )}
      {allowAlpha && (
        <div className="ga-alpha-control">
          <GraphicNumber
            label={tr("{{value0}} 알파 (%)", { value0: label })}
            shortLabel={tr("알파")}
            unit="%"
            min={0}
            max={100}
            value={colorOpacity(value)}
            disabled={disabled}
            onChange={(opacity) => onChange(withColorOpacity(value, opacity))}
          />
          <div className="ga-alpha-slider-wrap">
            <input
              type="range"
              min={0}
              max={100}
              value={colorOpacity(value)}
              disabled={disabled}
              aria-label={tr("{{value0}} 투명도 슬라이더", { value0: label })}
              className="ga-alpha-slider"
              style={
                {
                  "--ga-alpha-color": colorRgb(value),
                } as React.CSSProperties
              }
              onChange={(e) =>
                onChange(withColorOpacity(value, Number(e.target.value)))
              }
            />
          </div>
        </div>
      )}
    </div>
  );
}
