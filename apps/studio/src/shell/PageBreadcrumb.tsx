import { ChevronRight } from "lucide-react";
import {
  createContext,
  type Dispatch,
  type SetStateAction,
  useContext,
  useEffect,
} from "react";
import { tr, useLocale } from "../i18n";
import { HeaderReturnLinkText, headerReturnText } from "./HeaderReturnLink";

export type PageBreadcrumbDetail = {
  title: string;
  parent: {
    label: string;
    href: string;
    onNavigate: () => void;
  };
};

export const PageBreadcrumbContext = createContext<Dispatch<
  SetStateAction<PageBreadcrumbDetail | null>
> | null>(null);

export function usePageBreadcrumb(detail: PageBreadcrumbDetail | null) {
  const update = useContext(PageBreadcrumbContext);
  useEffect(() => {
    update?.(detail);
    return () => update?.(null);
  }, [detail, update]);
}

export function PageBreadcrumb({
  workspace,
  page,
  detail,
}: {
  workspace: string;
  page: string;
  detail: PageBreadcrumbDetail | null;
}) {
  useLocale();
  const text = detail
    ? headerReturnText(detail.parent.href, detail.parent.label)
    : null;
  return (
    <nav className="breadcrumb" aria-label={tr("페이지 경로")}>
      {detail ? (
        <a
          className="header-return-link"
          href={detail.parent.href}
          aria-label={text?.ariaLabel}
          title={text?.ariaLabel}
          onClick={(event) => {
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            detail.parent.onNavigate();
          }}
        >
          <HeaderReturnLinkText label={text?.label ?? detail.parent.label} />
        </a>
      ) : (
        <span>{workspace}</span>
      )}
      <ChevronRight size={13} aria-hidden="true" />
      <b aria-current="page" title={detail?.title ?? page}>
        {detail?.title ?? page}
      </b>
    </nav>
  );
}
