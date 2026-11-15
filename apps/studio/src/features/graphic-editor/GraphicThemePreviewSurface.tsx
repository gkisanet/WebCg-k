import { Maximize2 } from "lucide-react";
import { type ReactNode, useId, useRef } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import "./graphic-theme-preview.css";

export type GraphicThemePreviewChoice = { id: string; label: string };

/** Selecting a theme is local preview state; this surface has no write actions. */
export function GraphicThemePreviewSurface({
  title,
  choices,
  selected,
  onSelect,
  children,
  loading = false,
  error = "",
  retry,
}: {
  title: string;
  choices: readonly GraphicThemePreviewChoice[];
  selected: string;
  onSelect: (id: string) => void;
  children: ReactNode;
  loading?: boolean;
  error?: string;
  retry?: () => void;
}) {
  useLocale();
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const caption =
    choices.find((choice) => choice.id === selected)?.label ?? "원본 미리보기";
  return (
    <section
      className="resource-preview-section graphic-theme-preview"
      aria-label={tr("디자인 테마 미리보기")}
    >
      <div className="graphic-theme-preview-choice" aria-busy={loading}>
        <label htmlFor={id}>{tr("미리볼 디자인 테마")}</label>
        <select
          id={id}
          value={selected}
          onChange={(event) => onSelect(event.target.value)}
          aria-describedby={`${id}-hint`}
        >
          <option value="">{tr("원본 미리보기")}</option>
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>
        <p id={`${id}-hint`}>{tr("미리보기만 변경됩니다.")}</p>
        {loading && (
          <p role="status">{tr("디자인 테마를 불러오고 있습니다.")}</p>
        )}
        {error ? (
          <div role="alert">
            {tr(error)}{" "}
            {retry && (
              <Button variant="ghost" size="sm" onClick={retry}>
                {tr("다시 확인")}
              </Button>
            )}
          </div>
        ) : (
          !loading &&
          choices.length === 0 && <p>{tr("연결된 게시 테마가 없습니다.")}</p>
        )}
      </div>
      {children}
      <div className="resource-preview-caption">
        <span>{caption}</span>
        <Dialog>
          <DialogTrigger asChild>
            <Button
              ref={opener}
              variant="ghost"
              size="icon-sm"
              aria-label={tr("크게 보기")}
              title={tr("크게 보기")}
            >
              <Maximize2 size={13} />
            </Button>
          </DialogTrigger>
          <DialogContent
            className="resource-preview-dialog graphic-theme-preview-dialog"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              opener.current?.focus();
            }}
            onEscapeKeyDown={(event) => event.stopPropagation()}
          >
            <DialogHeader>
              <DialogTitle>
                {tr("{{value0}} 미리보기", { value0: title })}
              </DialogTitle>
              <DialogDescription>
                {tr("{{value0}} · 미리보기만 변경됩니다.", { value0: caption })}
              </DialogDescription>
            </DialogHeader>
            {children}
          </DialogContent>
        </Dialog>
      </div>
    </section>
  );
}
