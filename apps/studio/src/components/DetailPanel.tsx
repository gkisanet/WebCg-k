import { Info, Pencil, X } from "lucide-react";
import { type ReactElement, type ReactNode, useId, useState } from "react";
import { tr, useLocale } from "../i18n";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

export function DetailTooltip({
  content,
  children,
}: {
  content: ReactNode;
  children: ReactElement;
}) {
  useLocale();
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className="detail-tooltip">
        {content}
      </TooltipContent>
    </Tooltip>
  );
}

export function DetailHint({
  children,
  label = tr("도움말"),
}: {
  children: ReactNode;
  label?: string;
}) {
  useLocale();
  return (
    <DetailTooltip content={children}>
      <button type="button" className="detail-hint" aria-label={label}>
        <Info size={14} />
      </button>
    </DetailTooltip>
  );
}

/** Keep the editor mounted so collapsing never discards a buffered draft. */
export function DetailDescription({
  value,
  editable = true,
  children,
  error,
}: {
  value: string;
  editable?: boolean;
  children?: ReactNode;
  error?: ReactNode;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className="resource-detail-section detail-description">
      <div className="detail-row">
        <span className="detail-label">
          {tr("설명")}
          <DetailHint label={tr("자산 설명")}>
            {value || tr("등록된 설명이 없습니다.")}
          </DetailHint>
        </span>
        {editable && children ? (
          <DetailTooltip content={open ? tr("설명 접기") : tr("설명 편집")}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={open ? tr("설명 접기") : tr("설명 편집")}
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setOpen(!open)}
            >
              {open ? <X size={14} /> : <Pencil size={14} />}
            </Button>
          </DetailTooltip>
        ) : null}
      </div>
      <div id={id} hidden={!open} className="detail-description-editor">
        {children}
      </div>
      {error && (
        <div role="alert">{typeof error === "string" ? tr(error) : error}</div>
      )}
    </section>
  );
}

/** A sibling of the selection button, never a link nested in a button. */
export function ResourceEditAction({
  children,
  label,
  card = false,
}: {
  children: ReactElement;
  label: string;
  card?: boolean;
}) {
  useLocale();
  return (
    <DetailTooltip content={label}>
      <Button
        asChild
        variant="ghost"
        size="icon-sm"
        className={card ? "resource-edit-action" : undefined}
        aria-label={label}
      >
        {children}
      </Button>
    </DetailTooltip>
  );
}
