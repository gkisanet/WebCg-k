import { type AutoBox, autoBoxSchema } from "@webcg/contracts";
import {
  AlignCenter,
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignLeft,
  AlignRight,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  LockKeyhole,
  MoveHorizontal,
  MoveVertical,
  Type,
  WrapText,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "../../components/ui/button";
import { InputGroupTextarea } from "../../components/ui/input-group";
import { tr, useLocale } from "../../i18n";
import { AutoBoxSegments, AutoBoxStepper } from "./GraphicAutoBoxControls";
import { GraphicNumber } from "./GraphicNumber";
import { GraphicPaintEditor } from "./GraphicPaintEditor";
import { GraphicPropertyField } from "./GraphicPropertyField";
import {
  freezeGraphicAutoBox,
  setGraphicAutoBoxSize,
} from "./graphic-auto-box";
import {
  type GraphicDocument,
  type GraphicGroup,
  patchElements,
} from "./graphic-document";
import { patchGraphicGroup } from "./graphic-groups";
import { measuredLayout, useGraphicAutoBoxes } from "./graphic-text-browser";
import type { GraphicPaintController } from "./useGraphicPaint";
import "./graphic-auto-box.css";

const horizontal = [
  {
    value: 0,
    get label() {
      return tr("왼쪽");
    },
    icon: AlignStartVertical,
  },
  {
    value: 0.5,
    get label() {
      return tr("가운데");
    },
    icon: AlignCenterVertical,
  },
  {
    value: 1,
    get label() {
      return tr("오른쪽");
    },
    icon: AlignEndVertical,
  },
] as const;
const vertical = [
  {
    value: 0,
    get label() {
      return tr("위");
    },
    icon: AlignStartHorizontal,
  },
  {
    value: 0.5,
    get label() {
      return tr("가운데");
    },
    icon: AlignCenterHorizontal,
  },
  {
    value: 1,
    get label() {
      return tr("아래");
    },
    icon: AlignEndHorizontal,
  },
] as const;

export function GraphicAutoBoxProperties({
  doc,
  group,
  disabled,
  onChange,
  endBatch,
  paint,
  children,
}: {
  doc: GraphicDocument;
  group: GraphicGroup;
  disabled: boolean;
  onChange: (doc: GraphicDocument, batch?: string) => void;
  endBatch: () => void;
  paint: GraphicPaintController;
  children: ReactNode;
}) {
  useLocale();
  const [error, setError] = useState("");
  const resolved = useGraphicAutoBoxes(doc);
  const rule = group.autoBox,
    frame = group.frame;
  if (!rule || !frame) return null;
  const text = doc.elements.find((node) => node.id === rule.textId);
  const background = doc.elements.find((node) => node.id === rule.backgroundId);
  const patch = (delta: Partial<AutoBox>) => {
    const next = autoBoxSchema.safeParse({ ...rule, ...delta });
    if (!next.success) {
      setError(next.error.issues[0]?.message ?? "설정을 확인하세요.");
      return;
    }
    setError("");
    onChange(patchGraphicGroup(doc, group.id, { autoBox: next.data }));
  };
  const axisMode = (axis: "width" | "height", mode: "hug" | "fixed") => {
    setError("");
    const shown =
      resolved.groups.find((g) => g.id === group.id)?.frame ?? frame;
    onChange(
      patchGraphicGroup(doc, group.id, {
        autoBox: { ...rule, [axis]: mode },
        ...(mode === "fixed" ? { frame: shown } : {}),
      }),
    );
  };
  return (
    <section
      className="ga-auto-box-properties"
      aria-label={tr("자동 상자 설정")}
    >
      {text && (
        <GraphicPropertyField label={tr("문구")} icon={Type}>
          {(control) => (
            <InputGroupTextarea
              {...control}
              rows={1}
              value={text.text}
              maxLength={4000}
              disabled={disabled}
              onChange={(event) =>
                onChange(
                  patchElements(doc, [text.id], { text: event.target.value }),
                  `${group.id}:auto-box-text`,
                )
              }
              onBlur={endBatch}
            />
          )}
        </GraphicPropertyField>
      )}
      {background && (
        <GraphicPaintEditor
          label={tr("배경색")}
          nodes={[background]}
          controller={paint}
          disabled={disabled}
          colorAllowed
          fillAllowed
          onPatch={(delta, batch) =>
            onChange(
              patchElements(doc, [background.id], delta),
              batch ? `${group.id}:background:${batch}` : undefined,
            )
          }
          endBatch={endBatch}
        />
      )}
      {text && (
        <div className="ga-auto-font-size">
          <span aria-hidden="true">{tr("글자 크기 (px)")}</span>
          <AutoBoxStepper
            label={tr("글자 크기")}
            shortLabel={tr("글자 크기")}
            value={text.fontSize}
            min={8}
            max={500}
            disabled={disabled}
            commitOnChange
            onChange={(fontSize) =>
              onChange(
                patchGraphicGroup(
                  patchElements(doc, [text.id], { fontSize }),
                  group.id,
                  {
                    autoBox: {
                      ...rule,
                      minFontSize: Math.min(rule.minFontSize, fontSize),
                    },
                  },
                ),
              )
            }
          />
        </div>
      )}
      <div className="ga-auto-pair ga-auto-sizing">
        {(["width", "height"] as const).map((axis) => (
          <div className="ga-auto-axis" key={axis}>
            <AutoBoxSegments
              label={axis === "width" ? tr("너비 맞춤") : tr("높이 맞춤")}
              value={rule[axis]}
              options={[
                {
                  value: "hug",
                  get label() {
                    return tr("텍스트 맞춤");
                  },
                  text: "맞춤",
                  icon: axis === "width" ? MoveHorizontal : MoveVertical,
                },
                {
                  value: "fixed",
                  get label() {
                    return tr("고정");
                  },
                  text: "고정",
                  icon: LockKeyhole,
                },
              ]}
              disabled={disabled}
              onChange={(mode) => axisMode(axis, mode)}
            />
            {rule[axis] === "fixed" && (
              <GraphicNumber
                label={axis === "width" ? tr("고정 너비") : tr("고정 높이")}
                shortLabel={axis === "width" ? tr("너비") : tr("높이")}
                value={frame[axis === "width" ? "baseWidth" : "baseHeight"]}
                min={1}
                disabled={disabled}
                onChange={(value) =>
                  onChange(setGraphicAutoBoxSize(doc, group.id, axis, value))
                }
              />
            )}
          </div>
        ))}
      </div>
      <h3>{tr("안쪽 여백")}</h3>
      <div className="ga-auto-padding">
        {(
          [
            ["left", "왼쪽", ArrowLeft],
            ["top", "위", ArrowUp],
            ["bottom", "아래", ArrowDown],
            ["right", "오른쪽", ArrowRight],
          ] as const
        ).map(([key, label, icon]) => (
          <div className={`ga-auto-padding-${key}`} key={key}>
            <GraphicNumber
              label={tr("{{value0}} 여백", { value0: label })}
              icon={icon}
              value={rule.padding[key]}
              min={0}
              max={1000}
              disabled={disabled}
              onChange={(value) =>
                patch({ padding: { ...rule.padding, [key]: value } })
              }
            />
          </div>
        ))}
      </div>
      <h3>{tr("크기 제한 (px)")}</h3>
      <div className="ga-auto-pair ga-auto-limits">
        {(
          [
            ["minWidth", "최소 너비"],
            ["maxWidth", "최대 너비"],
            ["minHeight", "최소 높이"],
            ["maxHeight", "최대 높이"],
          ] as const
        ).map(([key, label]) => (
          <GraphicNumber
            key={key}
            label={label}
            value={rule[key]}
            min={1}
            disabled={disabled}
            onChange={(value) => patch({ [key]: value })}
          />
        ))}
      </div>
      <div className="ga-auto-pair ga-auto-anchors">
        <AutoBoxSegments
          label={tr("가로 고정점")}
          value={rule.anchor.x}
          options={horizontal}
          disabled={disabled}
          onChange={(x) => patch({ anchor: { ...rule.anchor, x } })}
        />
        <AutoBoxSegments
          label={tr("세로 고정점")}
          value={rule.anchor.y}
          options={vertical}
          disabled={disabled}
          onChange={(y) => patch({ anchor: { ...rule.anchor, y } })}
        />
      </div>
      <div className="ga-auto-pair ga-auto-rule-row">
        {text && (
          <AutoBoxSegments
            label={tr("가로 정렬")}
            value={text.align}
            options={[
              {
                value: "left",
                get label() {
                  return tr("왼쪽");
                },
                icon: AlignLeft,
              },
              {
                value: "center",
                get label() {
                  return tr("가운데");
                },
                icon: AlignCenter,
              },
              {
                value: "right",
                get label() {
                  return tr("오른쪽");
                },
                icon: AlignRight,
              },
            ]}
            disabled={disabled}
            onChange={(align) =>
              onChange(patchElements(doc, [text.id], { align }))
            }
          />
        )}
        <AutoBoxSegments
          label={tr("세로 정렬")}
          value={rule.verticalAlign}
          options={[
            {
              value: "top",
              get label() {
                return tr("위");
              },
              icon: AlignStartHorizontal,
            },
            {
              value: "middle",
              get label() {
                return tr("가운데");
              },
              icon: AlignCenterHorizontal,
            },
            {
              value: "bottom",
              get label() {
                return tr("아래");
              },
              icon: AlignEndHorizontal,
            },
          ]}
          disabled={disabled}
          onChange={(verticalAlign) => patch({ verticalAlign })}
        />
      </div>
      <div className="ga-auto-rule-row">
        <AutoBoxSegments
          label={tr("길이 초과 처리")}
          value={rule.textFit}
          options={[
            {
              value: "wrap",
              get label() {
                return tr("줄바꿈 후 축소");
              },
              text: "줄바꿈",
              icon: WrapText,
            },
            {
              value: "shrink",
              get label() {
                return tr("한 줄로 축소");
              },
              text: "한 줄",
              icon: MoveHorizontal,
            },
            {
              value: "none",
              get label() {
                return tr("원래 크기 유지");
              },
              text: "유지",
              icon: Type,
            },
          ]}
          disabled={disabled}
          onChange={(textFit) => patch({ textFit })}
        />
      </div>
      <div className="ga-auto-pair ga-auto-rule-row">
        {rule.textFit !== "none" && (
          <AutoBoxStepper
            label={tr("자동 상자 최소 글자 크기")}
            shortLabel={tr("최소 글자")}
            value={rule.minFontSize}
            min={8}
            max={500}
            disabled={disabled}
            onChange={(value) => patch({ minFontSize: value })}
          />
        )}
        {rule.textFit === "wrap" && (
          <AutoBoxStepper
            label={tr("자동 상자 최대 줄 수")}
            shortLabel={tr("최대 줄 수")}
            value={rule.maxLines}
            min={1}
            max={10}
            disabled={disabled}
            onChange={(value) => patch({ maxLines: value })}
          />
        )}
      </div>
      {error && <p role="alert">{tr(error)}</p>}
      <div className="ga-auto-base">
        <div className="ga-auto-footer">
          <p
            className="ga-hint"
            title={tr(
              "크기 핸들로 배경을 자유롭게 늘리면 해당 축이 고정됩니다. 맞춤 버튼으로 텍스트 자동 맞춤을 다시 켭니다. 하위 요소는 레이어 클릭이나 캔버스 더블클릭으로 편집합니다.",
            )}
          >
            {tr("핸들로 배경 크기 조절 · 맞춤으로 복원")}
          </p>
          <Button
            variant="outline"
            size="xs"
            title={tr(
              "현재 모양을 유지하고 일반 그룹으로 바꿉니다. 이후 문구가 바뀌어도 배경 크기는 자동으로 조절되지 않습니다.",
            )}
            disabled={disabled}
            onClick={() =>
              onChange(freezeGraphicAutoBox(doc, group.id, measuredLayout))
            }
          >
            {tr("일반 그룹으로 전환")}
          </Button>
        </div>
        {children}
      </div>
    </section>
  );
}
