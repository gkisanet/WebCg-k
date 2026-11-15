import { type LucideIcon, Minus, Plus } from "lucide-react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { GraphicNumber } from "./GraphicNumber";

export function AutoBoxSegments<T extends string | number>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly {
    value: T;
    label: string;
    icon: LucideIcon;
    text?: string;
  }[];
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  useLocale();
  return (
    <fieldset className="ga-auto-control" disabled={disabled}>
      <legend>{label}</legend>
      <div className="ga-auto-segments">
        {options.map(({ value: option, label: name, icon: Icon, text }) => (
          <Button
            key={option}
            type="button"
            variant="ghost"
            size="xs"
            aria-label={`${label}: ${name}`}
            aria-pressed={value === option}
            title={`${label}: ${name}`}
            disabled={disabled}
            onClick={() => {
              if (value !== option) onChange(option);
            }}
          >
            <Icon size={14} aria-hidden="true" />
            {text}
          </Button>
        ))}
      </div>
    </fieldset>
  );
}

export function AutoBoxStepper({
  label,
  shortLabel,
  value,
  min,
  max,
  disabled,
  onChange,
  commitOnChange = false,
}: {
  label: string;
  shortLabel: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
  commitOnChange?: boolean;
}) {
  useLocale();
  return (
    <fieldset className="ga-auto-control ga-auto-stepper" disabled={disabled}>
      <legend>{shortLabel}</legend>
      <div className="ga-auto-stepper-input">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={tr("{{value0}} 줄이기", { value0: label })}
          title={tr("{{value0}} 줄이기", { value0: shortLabel })}
          disabled={disabled || value <= min}
          onClick={() => onChange(Math.max(min, value - 1))}
        >
          <Minus size={12} aria-hidden="true" />
        </Button>
        <GraphicNumber
          label={label}
          value={value}
          min={min}
          max={max}
          disabled={disabled}
          onChange={onChange}
          commitOnChange={commitOnChange}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={tr("{{value0}} 늘리기", { value0: label })}
          title={tr("{{value0}} 늘리기", { value0: shortLabel })}
          disabled={disabled || value >= max}
          onClick={() => onChange(Math.min(max, value + 1))}
        >
          <Plus size={12} aria-hidden="true" />
        </Button>
      </div>
    </fieldset>
  );
}
