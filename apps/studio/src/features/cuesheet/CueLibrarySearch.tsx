import { Search, X } from "lucide-react";
import { type RefObject, useId, useRef } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import "./cue-library-catalog.css";

export function CueLibrarySearch({
  label,
  name,
  value,
  change,
  clear,
  submit,
  inputRef,
  canClear = !!value,
}: {
  label: string;
  name: string;
  value: string;
  change: (value: string) => void;
  clear: () => void;
  submit?: () => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  canClear?: boolean;
}) {
  useLocale();
  const id = useId();
  const ownInput = useRef<HTMLInputElement>(null);
  const input = inputRef ?? ownInput;
  return (
    <form
      className="cue-library-search-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit?.();
      }}
    >
      <label htmlFor={id}>{label}</label>
      <div className="cue-library-search-row">
        <div className="search-field">
          <Search size={15} aria-hidden="true" />
          <Input
            id={id}
            ref={input}
            aria-label={name}
            value={value}
            maxLength={160}
            placeholder={tr("{{value0}} 이름 검색", {
              value0: label.replace(" 검색", ""),
            })}
            onChange={(event) => change(event.target.value)}
          />
          {canClear && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={tr("검색어 지우기")}
              title={tr("검색어 지우기")}
              onClick={() => {
                clear();
                input.current?.focus();
              }}
            >
              <X size={14} aria-hidden="true" />
            </Button>
          )}
        </div>
        {submit && (
          <Button type="submit" variant="outline" size="sm" aria-label={label}>
            {tr("검색")}
          </Button>
        )}
      </div>
    </form>
  );
}
