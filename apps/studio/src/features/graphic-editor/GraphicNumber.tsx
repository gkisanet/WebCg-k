import type { LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { InputGroupInput } from "../../components/ui/input-group";
import { tr, useLocale } from "../../i18n";
import { GraphicPropertyField } from "./GraphicPropertyField";

const displayNumber = (value: number) => String(Number(value.toFixed(4)));

export function GraphicNumber({
  label,
  value,
  min = -7680,
  max = 7680,
  onChange,
  disabled = false,
  shortLabel,
  icon,
  unit,
  step = 1,
  commitOnChange = false,
  showLabel = false,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onChange: (value: number) => void;
  disabled?: boolean;
  shortLabel?: string;
  icon?: LucideIcon;
  unit?: string;
  step?: number;
  commitOnChange?: boolean;
  showLabel?: boolean;
}) {
  useLocale();
  const id = useId();
  const [text, setText] = useState(displayNumber(value));
  const [invalid, setInvalid] = useState(false);
  const focusValue = useRef(value);
  useEffect(() => {
    setText(displayNumber(value));
    setInvalid(false);
  }, [value]);
  return (
    <div className="ga-number">
      <GraphicPropertyField
        id={id}
        label={label}
        shortLabel={shortLabel}
        icon={icon}
        showLabel={showLabel}
        unit={unit}
      >
        {(control) => (
          <InputGroupInput
            {...control}
            type="number"
            value={text}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            aria-invalid={invalid}
            aria-describedby={invalid ? `${id}-error` : undefined}
            onFocus={() => {
              focusValue.current = value;
            }}
            onChange={(event) => {
              const text = event.target.value;
              setText(text);
              const next = Number(text);
              if (
                commitOnChange &&
                text.trim() &&
                Number.isFinite(next) &&
                next >= min &&
                next <= max
              ) {
                setInvalid(false);
                const rounded = Number(
                  (Math.round(next / step) * step).toFixed(4),
                );
                if (rounded !== value) onChange(rounded);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                const restored = commitOnChange ? focusValue.current : value;
                setText(displayNumber(restored));
                setInvalid(false);
                if (commitOnChange && restored !== value) onChange(restored);
              }
            }}
            onBlur={() => {
              const next = Number(text);
              if (
                !text.trim() ||
                !Number.isFinite(next) ||
                next < min ||
                next > max
              ) {
                setInvalid(true);
                setText(displayNumber(value));
                return;
              }
              setInvalid(false);
              // Computed geometry may be fractional: focusing and leaving it must not round the document.
              if (next === Number(displayNumber(value))) return;
              const rounded = Number(
                (Math.round(next / step) * step).toFixed(4),
              );
              setText(String(rounded));
              onChange(rounded);
            }}
          />
        )}
      </GraphicPropertyField>
      {invalid && (
        <small role="alert" id={`${id}-error`}>
          {tr("{{value0}}~{{value1}} 범위로 입력하세요.", {
            value0: min,
            value1: max,
          })}
        </small>
      )}
    </div>
  );
}
