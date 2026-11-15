import { Tv, UserRound } from "lucide-react";
import { InputGroupInput } from "../../components/ui/input-group";
import { tr, useLocale } from "../../i18n";
import { GraphicPropertyField } from "../graphic-editor/GraphicPropertyField";

export function ProgramInfoFields({
  titleId,
  titleLabel,
  title,
  onTitleChange,
  disabled = false,
  invalid = false,
  describedBy,
  assignee,
}: {
  titleId: string;
  titleLabel: string;
  title: string;
  onTitleChange: (value: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  assignee?: {
    id: string;
    value: string;
    onChange: (value: string) => void;
    options: { value: string; label: string }[];
  };
}) {
  useLocale();
  return (
    <div className={`program-info-fields${assignee ? " has-assignee" : ""}`}>
      <GraphicPropertyField
        id={titleId}
        label={titleLabel}
        shortLabel={tr("프로그램명")}
        icon={Tv}
        showLabel
      >
        {(control) => (
          <InputGroupInput
            {...control}
            value={title}
            disabled={disabled}
            maxLength={160}
            required
            placeholder={tr("예: 뉴스투데이")}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            onChange={(event) => onTitleChange(event.target.value)}
          />
        )}
      </GraphicPropertyField>
      {assignee && (
        <GraphicPropertyField
          id={assignee.id}
          label={tr("담당자")}
          icon={UserRound}
          showLabel
        >
          {(control) => (
            <select
              {...control}
              value={assignee.value}
              disabled={disabled}
              onChange={(event) => assignee.onChange(event.target.value)}
            >
              {assignee.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
        </GraphicPropertyField>
      )}
    </div>
  );
}
