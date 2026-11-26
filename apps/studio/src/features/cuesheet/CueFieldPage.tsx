import { Image, Type } from "lucide-react";
import type { ReactNode } from "react";
import { tr, useLocale } from "../../i18n";
import "./cue-compact.css";

/** Render all broadcast fields in a single scrollable view with hover/focus linkage. */
export function CueFieldPage<
  T extends { id: string; label: string; type: string },
>({
  fields,
  children,
  label = tr("방송 입력"),
  extraControls: _extraControls = false,
  activeFieldId = null,
  onFieldHover,
  onFieldFocus,
}: {
  fields: T[];
  children: (field: T) => ReactNode;
  label?: string;
  extraControls?: boolean;
  activeFieldId?: string | null;
  onFieldHover?: (fieldId: string | null) => void;
  onFieldFocus?: (fieldId: string | null) => void;
}) {
  useLocale();
  return (
    <div className="cue-field-page">
      <div className="cue-field-page-heading">
        <strong>{label}</strong>
        {fields.length > 0 && (
          <span className="cue-field-count">
            {tr("{{value0}}개", { value0: fields.length })}
          </span>
        )}
      </div>
      <div className="cue-field-grid">
        {fields.map((field) => (
          <fieldset
            className="cue-field-cell"
            key={field.id}
            data-kind={field.type}
            data-field-id={field.id}
            data-active={activeFieldId === field.id ? "true" : undefined}
            onMouseEnter={() => onFieldHover?.(field.id)}
            onMouseLeave={() => onFieldHover?.(null)}
            onFocusCapture={() => onFieldFocus?.(field.id)}
            onBlurCapture={() => onFieldFocus?.(null)}
          >
            <span className="cue-field-kind" aria-hidden="true">
              {field.type === "image" ? (
                <Image size={13} />
              ) : (
                <Type size={13} />
              )}
            </span>
            {children(field)}
          </fieldset>
        ))}
      </div>
    </div>
  );
}
