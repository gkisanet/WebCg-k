import type { LucideIcon } from "lucide-react";
import { type ReactNode, useId } from "react";
import { InputGroup, InputGroupAddon } from "../../components/ui/input-group";
import "../../components/creative-form.css";

/** Compact field labels keep their native focus target and full accessible name. */
export function GraphicPropertyField({
  id,
  label,
  shortLabel = label,
  icon: Icon,
  showLabel = false,
  unit,
  multiline = false,
  children,
}: {
  id?: string;
  label: string;
  shortLabel?: string;
  icon?: LucideIcon;
  showLabel?: boolean;
  unit?: string;
  multiline?: boolean;
  children: (control: {
    id: string;
    "aria-label": string;
    "data-slot": "input-group-control";
  }) => ReactNode;
}) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  return (
    <InputGroup className="ga-field-group">
      {children({
        id: controlId,
        "aria-label": label,
        "data-slot": "input-group-control",
      })}
      <InputGroupAddon align={multiline ? "block-start" : "inline-start"}>
        <label
          className="ga-field-label"
          htmlFor={controlId}
          title={Icon || shortLabel !== label ? label : undefined}
        >
          {Icon && <Icon size={15} aria-hidden="true" />}
          <span
            className={Icon && !multiline && !showLabel ? "sr-only" : undefined}
          >
            {shortLabel}
          </span>
        </label>
      </InputGroupAddon>
      {unit && (
        <InputGroupAddon align="inline-end" aria-hidden="true">
          {unit}
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}
