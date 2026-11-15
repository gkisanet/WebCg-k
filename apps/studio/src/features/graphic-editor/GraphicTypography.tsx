import { tr, useLocale } from "../../i18n";
import { GraphicNumber } from "./GraphicNumber";
import { GraphicPropertyField } from "./GraphicPropertyField";
import type { GraphicElement, GraphicProperty } from "./graphic-document";
import { useGraphicFontFamilies } from "./graphic-font-context";
import { textFitMinimum, textFitMode } from "./graphic-text";
import {
  graphicFont,
  graphicFontWeight,
  graphicLeading,
  graphicTracking,
} from "./graphic-typography";

export function GraphicTypography({
  node,
  disabled,
  allowed,
  onPatch,
  options,
}: {
  node: GraphicElement;
  disabled: boolean;
  allowed: (property: GraphicProperty) => boolean;
  onPatch: (patch: Partial<GraphicElement>) => void;
  options?: { families: readonly string[]; weights: readonly number[] };
}) {
  useLocale();
  const fontFamilies = useGraphicFontFamilies();
  const font =
    fontFamilies.find((f) => f.id === node.fontFamily) ?? graphicFont(node);
  const weights = options?.weights ?? font.weights;
  const currentWeight = graphicFontWeight(node);
  return (
    <>
      <GraphicPropertyField label={tr("서체")} icon={Type}>
        {(control) => (
          <select
            {...control}
            value={font.id}
            disabled={disabled || !allowed("fontFamily")}
            onChange={(event) => onPatch({ fontFamily: event.target.value })}
          >
            {[...new Set(fontFamilies.map((f) => f.category))].map(
              (category) => (
                <optgroup label={category} key={category}>
                  {fontFamilies
                    .filter(
                      (font) =>
                        font.category === category &&
                        (!options ||
                          options.families.includes(font.id) ||
                          font.id === node.fontFamily),
                    )
                    .map((font) => (
                      <option
                        value={font.id}
                        key={font.id}
                        disabled={
                          !!options && !options.families.includes(font.id)
                        }
                      >
                        {font.name}
                      </option>
                    ))}
                </optgroup>
              ),
            )}
          </select>
        )}
      </GraphicPropertyField>
      <div className="ga-property-pair">
        <GraphicNumber
          label={tr("글자 크기")}
          icon={ALargeSmall}
          shortLabel={tr("크기")}
          min={textFitMode(node) === "none" ? 8 : textFitMinimum(node)}
          max={500}
          value={node.fontSize}
          commitOnChange
          disabled={disabled || !allowed("fontSize")}
          onChange={(fontSize) => onPatch({ fontSize })}
        />
        <GraphicPropertyField label={tr("굵기")} icon={Bold}>
          {(control) => (
            <select
              {...control}
              value={graphicFontWeight(node)}
              disabled={
                disabled ||
                !allowed("fontWeight") ||
                weights.length === 0 ||
                (weights.length === 1 && weights[0] === currentWeight)
              }
              onChange={(event) =>
                onPatch({ fontWeight: Number(event.target.value) })
              }
            >
              {!weights.includes(currentWeight) && (
                <option value={currentWeight} disabled>
                  {tr("{{value0}} · 현재 값", {
                    value0:
                      currentWeight === 500 ? tr("중간") : `${currentWeight}`,
                  })}
                </option>
              )}
              {weights.map((weight) => (
                <option value={weight} key={weight}>
                  {weight === 400
                    ? tr("보통")
                    : weight === 500
                      ? tr("중간")
                      : weight === 700
                        ? tr("굵게")
                        : String(weight)}
                </option>
              ))}
            </select>
          )}
        </GraphicPropertyField>
      </div>
      <div className="ga-property-pair">
        <GraphicNumber
          label={tr("자간")}
          icon={MoveHorizontal}
          unit="%"
          value={graphicTracking(node)}
          min={-10}
          max={100}
          step={0.1}
          disabled={disabled || !allowed("letterSpacing")}
          onChange={(letterSpacing) => onPatch({ letterSpacing })}
        />
        <GraphicNumber
          label={tr("행간")}
          icon={MoveVertical}
          unit="%"
          value={graphicLeading(node)}
          min={50}
          max={300}
          disabled={disabled || !allowed("lineHeight")}
          onChange={(lineHeight) => onPatch({ lineHeight })}
        />
      </div>
      <GraphicPropertyField
        label={tr("문자 정렬")}
        shortLabel={tr("정렬")}
        icon={AlignLeft}
      >
        {(control) => (
          <select
            {...control}
            value={node.align}
            disabled={disabled || !allowed("align")}
            onChange={(event) =>
              onPatch({ align: event.target.value as GraphicElement["align"] })
            }
          >
            <option value="left">{tr("왼쪽")}</option>
            <option value="center">{tr("가운데")}</option>
            <option value="right">{tr("오른쪽")}</option>
          </select>
        )}
      </GraphicPropertyField>
    </>
  );
}

import {
  ALargeSmall,
  AlignLeft,
  Bold,
  MoveHorizontal,
  MoveVertical,
  Type,
} from "lucide-react";
