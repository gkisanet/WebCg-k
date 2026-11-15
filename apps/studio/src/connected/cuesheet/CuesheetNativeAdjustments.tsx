import {
  type ExposedGraphicProperty,
  type GraphicOverrideValue,
  type GraphicPublication,
  type GraphicUsage,
  validateGraphicUsage,
} from "@webcg/contracts";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import {
  adjustmentName,
  adjustmentValue,
  effectiveAdjustment,
  type RawAdjustment,
  rawAdjustment,
} from "./cuesheet-adjustments";
import { editorAdjustedUsage } from "./cuesheet-editor-adjustments";

/** Retained Scene properties keep their published IDs and original units. */
export function CuesheetNativeAdjustments({
  publication,
  item,
  nodeId,
  disabled,
  apply,
  invalid,
}: {
  publication: GraphicPublication;
  item: GraphicUsage;
  nodeId: string;
  disabled: boolean;
  apply: (changes: Record<string, GraphicOverrideValue | undefined>) => void;
  invalid: (id: string, error: string | null) => void;
}) {
  useLocale();
  const [raw, setRaw] = useState<Record<string, RawAdjustment>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (
    id: string,
    value: RawAdjustment | undefined,
    property: ExposedGraphicProperty["property"],
  ) => {
    try {
      const parsed =
        value === undefined ? undefined : adjustmentValue(property, value);
      validateGraphicUsage(
        publication,
        editorAdjustedUsage(item, { overrides: { [id]: parsed } }),
      );
      apply({ [id]: parsed });
      invalid(id, null);
      setRaw((old) =>
        Object.fromEntries(Object.entries(old).filter(([key]) => key !== id)),
      );
      setErrors((old) =>
        Object.fromEntries(Object.entries(old).filter(([key]) => key !== id)),
      );
    } catch (cause) {
      invalid(
        id,
        cause instanceof Error ? cause.message : "보정값을 확인하세요.",
      );
      if (value !== undefined) setRaw((old) => ({ ...old, [id]: value }));
      setErrors((old) => ({
        ...old,
        [id]: cause instanceof Error ? cause.message : "보정값을 확인하세요.",
      }));
    }
  };
  return (
    <div className="connected-cue-adjust-fields">
      {publication.definition.exposedProperties
        .filter((p) => p.nodeId === nodeId)
        .map((p) => {
          const label = adjustmentName(publication, p);
          let fallback: RawAdjustment;
          try {
            fallback = rawAdjustment(effectiveAdjustment(publication, item, p));
          } catch {
            return (
              <p role="alert" key={p.id}>
                {tr("{{value0}} 값을 읽을 수 없습니다.", { value0: label })}
              </p>
            );
          }
          const value = raw[p.id] ?? fallback;
          return (
            <fieldset
              key={p.id}
              disabled={disabled}
              className="connected-cue-adjust-property"
            >
              <legend>{label}</legend>
              {typeof value === "object" ? (
                <div className="connected-cue-crop-fields">
                  {(
                    [
                      ["x", "가로 시작"],
                      ["y", "세로 시작"],
                      ["width", "너비"],
                      ["height", "높이"],
                    ] as const
                  ).map(([axis, name]) => (
                    <label key={axis}>
                      {name}
                      <input
                        type="number"
                        step="any"
                        aria-label={`${label} ${name}`}
                        value={value[axis]}
                        aria-invalid={!!errors[p.id]}
                        onChange={(e) =>
                          set(
                            p.id,
                            { ...value, [axis]: e.target.value },
                            p.property,
                          )
                        }
                      />
                    </label>
                  ))}
                </div>
              ) : p.property === "fit" || p.property === "wrap" ? (
                <select
                  aria-label={label}
                  value={value}
                  onChange={(e) => set(p.id, e.target.value, p.property)}
                >
                  {(p.property === "fit"
                    ? [
                        ["contain", "전체 보이기"],
                        ["cover", "상자 채우기"],
                        ["stretch", "늘이기"],
                      ]
                    : [
                        ["grapheme", "자동 줄바꿈"],
                        ["none", "줄바꿈 없음"],
                      ]
                  ).map(([key, name]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  aria-label={label}
                  type={
                    p.property === "color" || p.property === "fill"
                      ? "text"
                      : "number"
                  }
                  step="any"
                  value={value}
                  aria-invalid={!!errors[p.id]}
                  onChange={(e) => set(p.id, e.target.value, p.property)}
                />
              )}
              {errors[p.id] && <p role="alert">{errors[p.id]}</p>}
              <small>
                {Object.hasOwn(item.instance.overrides, p.id)
                  ? tr("이번 항목 보정 사용")
                  : tr("게시본 기본값 사용")}
                {p.property === "crop" ? tr(" · 원본 기준 0~1") : ""}
              </small>
              <Button
                type="button"
                variant="ghost"
                disabled={
                  !Object.hasOwn(item.instance.overrides, p.id) &&
                  !Object.hasOwn(raw, p.id)
                }
                onClick={() => set(p.id, undefined, p.property)}
              >
                {tr("{{value0}} 초기화", { value0: label })}
              </Button>
            </fieldset>
          );
        })}
    </div>
  );
}
