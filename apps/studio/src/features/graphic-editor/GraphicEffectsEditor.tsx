import { Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { Popover } from "radix-ui";
import { useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { GraphicNumber } from "./GraphicNumber";
import { PaintColor } from "./GraphicPaintEditor";
import type { GraphicElement } from "./graphic-document";
import type { GraphicEffectKey } from "./graphic-effects";
import type { GraphicEffectsController } from "./useGraphicEffects";
import "./graphic-effects.css";

type Props = {
  nodes: GraphicElement[];
  controller: GraphicEffectsController;
  disabled: boolean;
  allowed: (key: GraphicEffectKey) => boolean;
  onPatch: (patch: Partial<GraphicElement>) => void;
  beforeOpen: () => void;
  modal?: boolean;
};
export function GraphicEffectsEditor(props: Props) {
  useLocale();
  if (!props.nodes.length) return null;
  return (
    <section className="ga-effects" aria-label={tr("선·그림자")}>
      <h3>{tr("선·그림자")}</h3>
      {props.nodes.every((node) => node.type !== "image") && (
        <EffectRow {...props} kind="stroke" />
      )}
      <EffectRow {...props} kind="shadow" />
    </section>
  );
}
function EffectRow({
  nodes,
  controller,
  disabled,
  allowed,
  onPatch,
  beforeOpen,
  kind,
  modal = false,
}: Props & { kind: GraphicEffectKey }) {
  useLocale();
  const heading = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [side, setSide] = useState<"top" | "bottom">("bottom");
  const label = kind === "stroke" ? "선" : "그림자";
  const first = nodes[0]?.[kind];
  const exists = nodes.some((node) => !!node[kind]);
  const mixed = nodes.some(
    (node) =>
      JSON.stringify(node[kind] ?? null) !== JSON.stringify(first ?? null),
  );
  const draft = controller.draft?.kind === kind ? controller.draft.patch : null;
  const effect = draft?.[kind];
  const locked = disabled || !allowed(kind);
  const patch = (values: Record<string, string | number | boolean>) => {
    if (effect) controller.update({ [kind]: { ...effect, ...values } });
  };
  return (
    <Popover.Root
      modal={modal}
      open={!!draft}
      onOpenChange={(open) => {
        if (!open) {
          controller.cancel();
          return;
        }
        const box = trigger.current?.getBoundingClientRect();
        setSide(box && box.top > innerHeight - box.bottom ? "top" : "bottom");
        beforeOpen();
        controller.open(kind);
      }}
    >
      <div className="ga-effect-row">
        <Popover.Trigger asChild>
          <Button
            ref={trigger}
            variant="quiet"
            size="sm"
            className="ga-effect-trigger ga-inspector-action"
            disabled={locked}
            aria-label={`${label} ${exists ? "편집" : "추가"}`}
          >
            {exists ? <SlidersHorizontal size={14} /> : <Plus size={14} />}
            <span>{label}</span>
            <small>
              {mixed
                ? tr("혼합")
                : !first
                  ? tr("추가")
                  : !first.enabled
                    ? tr("꺼짐")
                    : kind === "stroke"
                      ? `${nodes[0]?.stroke?.width}px`
                      : tr("흐림 {{value0}}px", {
                          value0: nodes[0]?.shadow?.blur,
                        })}
            </small>
            {first && !mixed && (
              <i
                aria-hidden="true"
                style={{
                  background: first.color,
                  opacity: first.opacity / 100,
                }}
              />
            )}
          </Button>
        </Popover.Trigger>
        {exists && (
          <Button
            variant="quiet"
            size="icon-sm"
            disabled={locked}
            aria-label={tr("{{value0}} 삭제", { value0: label })}
            onClick={() => {
              beforeOpen();
              controller.cancel();
              onPatch({ [kind]: null });
            }}
          >
            <Trash2 size={14} />
          </Button>
        )}
      </div>
      <Popover.Portal>
        <Popover.Content
          className="ga-paint-popover ga-effects-popover ga-inspector"
          side={side}
          align="end"
          sideOffset={10}
          collisionPadding={12}
          aria-labelledby={heading}
          onKeyDown={(event) => event.stopPropagation()}
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            if (!event.isComposing) controller.cancel();
          }}
        >
          {effect && draft && (
            <>
              <div className="ga-paint-body">
                <div className="ga-paint-heading">
                  <strong id={heading}>
                    {tr("{{value0}} 편집", { value0: label })}
                  </strong>
                  <span>{tr("적용 전 미리보기")}</span>
                </div>
                <label className="ga-effect-enabled">
                  <input
                    type="checkbox"
                    checked={effect.enabled}
                    onChange={(event) =>
                      patch({ enabled: event.target.checked })
                    }
                  />
                  {label}
                  {tr(" 사용")}
                </label>
                {mixed && (
                  <p className="ga-hint">
                    {tr(
                      "적용하면 선택한 {{value0}}개 요소의 {{value1}} 설정이 같아집니다.",
                      { value0: nodes.length, value1: label },
                    )}
                  </p>
                )}
                <PaintColor
                  label={tr("{{value0}} 색상", { value0: label })}
                  value={effect.color}
                  onChange={(color) => patch({ color })}
                />
                <div className="ga-property-pair">
                  <GraphicNumber
                    label={tr("{{value0}} 불투명도", { value0: label })}
                    shortLabel={tr("알파")}
                    unit="%"
                    min={0}
                    max={100}
                    value={effect.opacity}
                    onChange={(opacity) => patch({ opacity })}
                  />
                  {draft.stroke && (
                    <GraphicNumber
                      label={tr("선 두께")}
                      shortLabel={tr("두께")}
                      unit="px"
                      min={1}
                      max={100}
                      value={draft.stroke.width}
                      onChange={(width) => patch({ width })}
                    />
                  )}
                  {draft.shadow && (
                    <GraphicNumber
                      label={tr("그림자 흐림")}
                      shortLabel={tr("흐림")}
                      unit="px"
                      min={0}
                      max={100}
                      value={draft.shadow.blur}
                      onChange={(blur) => patch({ blur })}
                    />
                  )}
                </div>
                {draft.shadow && (
                  <div className="ga-property-pair">
                    <GraphicNumber
                      label={tr("그림자 X")}
                      shortLabel="X"
                      unit="px"
                      min={-500}
                      max={500}
                      value={draft.shadow.x}
                      onChange={(x) => patch({ x })}
                    />
                    <GraphicNumber
                      label={tr("그림자 Y")}
                      shortLabel="Y"
                      unit="px"
                      min={-500}
                      max={500}
                      value={draft.shadow.y}
                      onChange={(y) => patch({ y })}
                    />
                  </div>
                )}
                {kind === "stroke" && (
                  <p className="ga-hint">
                    {tr(
                      "윤곽선을 중심으로 적용합니다. 단위는 원본 화면의 픽셀입니다.",
                    )}
                  </p>
                )}
              </div>
              <div className="ga-paint-footer">
                <Button variant="outline" size="sm" onClick={controller.cancel}>
                  {tr("취소")}
                </Button>
                <Button size="sm" onClick={() => controller.apply(onPatch)}>
                  {tr("{{value0}} 적용", { value0: label })}
                </Button>
              </div>
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
