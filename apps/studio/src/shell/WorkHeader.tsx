import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";
import { tr, useLocale } from "../i18n";

import { HeaderReturnLinkText, headerReturnText } from "./HeaderReturnLink";
import { WorkHeaderTarget, WorkNotificationTarget } from "./work-context";

export { WorkHeaderTarget } from "./work-context";

export type WorkDestination = {
  label: string;
  ariaLabel: string;
  to: string;
  search?: Record<string, string>;
};

// Render document-owned actions in the shared shell without copying editor state.
export function WorkHeader({
  parents,
  title,
  children,
  notification,
}: {
  parents: WorkDestination[];
  title: string;
  children?: ReactNode;
  notification?: ReactNode;
}) {
  useLocale();
  const target = useContext(WorkHeaderTarget);
  const notificationTarget = useContext(WorkNotificationTarget);
  if (!target) return null;
  return (
    <>
      {createPortal(
        <>
          <nav className="work-breadcrumb" aria-label={tr("작업 경로")}>
            <ol>
              {parents.map((parent) => {
                const text = headerReturnText(parent.to, parent.ariaLabel);
                return (
                  <li key={parent.to}>
                    <Link
                      className="header-return-link"
                      to={parent.to}
                      search={parent.search ?? {}}
                      aria-label={text.ariaLabel}
                      title={text.ariaLabel}
                    >
                      <HeaderReturnLinkText label={text.label} />
                    </Link>
                    <ChevronRight size={13} aria-hidden="true" />
                  </li>
                );
              })}
              <li aria-current="page">
                <h1 title={title}>{title}</h1>
              </li>
            </ol>
          </nav>
          <div className="work-header-actions">{children}</div>
        </>,
        target,
      )}
      {notificationTarget && notification
        ? createPortal(notification, notificationTarget)
        : null}
    </>
  );
}
