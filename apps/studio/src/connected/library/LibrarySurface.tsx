import { PanelRight, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "../../components/ui/sheet";
import { tr, useLocale } from "../../i18n";

/** The promoted collection's docked detail and narrow-screen sheet. */
export function LibraryDetail({
  title,
  selected,
  close,
  children,
  actions,
}: {
  title: string;
  selected?: string;
  close: () => void;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  useLocale();
  const [wide, setWide] = useState(
    () => matchMedia("(min-width: 1200px)").matches,
  );
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const media = matchMedia("(min-width: 1200px)");
    const change = () => setWide(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    if (selected && wide) heading.current?.focus();
  }, [selected, wide]);
  if (!selected)
    return (
      <aside
        className="panel resource-detail-placeholder"
        aria-label={tr("상세 패널")}
      >
        <PanelRight size={28} />
        <h2>{tr("상세 정보")}</h2>
        <p>{tr("항목을 선택하세요.")}</p>
      </aside>
    );
  const body = (
    <>
      <div className="resource-detail-heading">
        <div>
          <span>{title}</span>
          <h2 ref={heading} tabIndex={-1}>
            {selected}
          </h2>
        </div>
        <div className="detail-heading-actions">
          {actions}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={tr("상세 패널 닫기")}
            onClick={close}
          >
            <X size={16} />
          </Button>
        </div>
      </div>
      <div className="resource-detail-body">{children}</div>
    </>
  );
  return wide ? (
    <aside
      id="resource-detail"
      className="panel resource-detail-panel"
      aria-label={tr("상세 패널")}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.stopPropagation();
          close();
        }
      }}
    >
      {body}
    </aside>
  ) : (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent
        showCloseButton={false}
        className="resource-detail-sheet"
        side="right"
      >
        <SheetTitle className="sr-only">{selected}</SheetTitle>
        <SheetDescription className="sr-only">
          {tr("{{value0}} 상세 정보", { value0: title })}
        </SheetDescription>
        {body}
      </SheetContent>
    </Sheet>
  );
}
