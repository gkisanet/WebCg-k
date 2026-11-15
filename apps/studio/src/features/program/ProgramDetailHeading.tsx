import { Building2, Tv, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { tr, useLocale } from "../../i18n";

export function ProgramDetailHeading({
  title,
  workspace,
  assignee,
  actions,
}: {
  title: string;
  workspace: string;
  assignee: string;
  actions: ReactNode;
}) {
  useLocale();
  return (
    <div className="page-heading program-page-heading">
      <div className="program-identity">
        <div className="program-identity-icon" aria-hidden="true">
          <Tv size={22} />
        </div>
        <div>
          <div className="eyebrow">{tr("프로그램")}</div>
          <h1>{title}</h1>
          <div className="program-metadata">
            <span>
              <Building2 size={14} aria-hidden="true" />
              {workspace}
            </span>
            <span>
              <UserRound size={14} aria-hidden="true" />
              {tr("담당자 ")}
              {assignee}
            </span>
          </div>
        </div>
      </div>
      <div className="program-heading-actions">{actions}</div>
    </div>
  );
}
